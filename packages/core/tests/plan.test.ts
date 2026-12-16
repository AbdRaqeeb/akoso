import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineRunner, emptyUsage, newEventChannel, type RunnerEvent, type RunRequest } from '@akoso/adapter-sdk';
import { formatAgentFile, initProject, loadProject, saveProject } from '@akoso/config';
import { type Database, openDb } from '@akoso/db';
import mockRunner from '@akoso/runner-mock';
import { isAppError, nowIso, runSync } from '@akoso/shared';
import {
    createRepositories,
    newApprovalDecisionService,
    newGoalServiceFromDb,
    newIssueServiceFromDb,
    newPlanService,
    newRegistry,
    newSecretServiceFromDb,
    parseLeadPlan,
} from '../src';

let root: string;
let saved: NodeJS.ProcessEnv;
let db: Database;
let repo: string;

function sh(cwd: string, ...args: string[]) {
    const result = runSync(['git', '-C', cwd, ...args]);
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function textRunner(id: string, text: string) {
    return defineRunner({
        id,
        displayName: id,
        capabilities: { resume: false, usage: false, streaming: false },
        checkEnv: async () => ({ ok: true, location: 'test', problems: [] }),
        start(req) {
            const events = newEventChannel<RunnerEvent>();
            const sessionId = `test-${id}`;
            events.push({ type: 'session', sessionId });
            events.push({ type: 'text', text });
            events.end();
            return {
                events,
                result: Promise.resolve({
                    ok: true,
                    exitCode: 0,
                    finalText: text,
                    sessionId,
                    usage: emptyUsage(),
                }),
                stop() {
                    void req;
                },
            };
        },
    });
}

function makeRepo(name: string, leadRunner = 'mock'): string {
    const path = join(root, name);
    mkdirSync(join(path, 'docs'), { recursive: true });
    sh(root, 'init', '-q', '-b', 'main', path);
    sh(path, 'config', 'user.email', 't@example.com');
    sh(path, 'config', 'user.name', 't');
    writeFileSync(join(path, 'README.md'), '# app\n');
    writeFileSync(join(path, 'docs', 'PLAN.md'), '- [ ] **T1.1 First** — go\n');
    initProject(db, path, name);
    // Config lead is the fallback when there is no lead.md file.
    rmSync(join(path, '.akoso', 'agents', 'lead.md'));
    const cfg = loadProject(path);
    cfg.agents.lead = { runner: leadRunner, model: '', timeout_min: 5 };
    saveProject(path, cfg);
    sh(path, 'add', '-A');
    sh(path, 'commit', '-q', '-m', 'init');
    return path;
}

function planService(registry = newRegistry()) {
    if (!registry.runners.has('mock')) registry.registerRunner(mockRunner);
    return newPlanService({
        db,
        repo: createRepositories(db),
        registry,
        runsRoot: join(root, 'runs'),
    });
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'akoso-plan-'));
    saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    delete process.env.AKOSO_MOCK;
    delete process.env.AKOSO_MOCK_PLAN;
    db = openDb(join(root, 'test.db'));
    repo = makeRepo('app');
});

afterEach(() => {
    db.close(true);
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
});

describe('lead plan service', () => {
    test('lead file mcp servers are resolved from project secrets for the plan run', async () => {
        await newSecretServiceFromDb({ DB: db }).set({ project: 'app', name: 'PLAN_TOKEN', value: 'plan-secret-123' });
        writeFileSync(
            join(repo, '.akoso', 'agents', 'lead.md'),
            formatAgentFile({
                role: 'lead',
                runner: 'planning-mcp',
                model: '',
                skills: [],
                manager: null,
                timeout_min: 5,
                mcp: { docs: { command: 'docs-mcp', args: ['--token', `\${secret:PLAN_TOKEN}`] } },
                instructions: 'Plan carefully.',
            })
        );
        let seenMcp: RunRequest['mcp'];
        const registry = newRegistry();
        registry.registerRunner({
            ...mockRunner,
            id: 'planning-mcp',
            start: (req) => {
                seenMcp = req.mcp;
                return mockRunner.start(req);
            },
        } as typeof mockRunner);
        const goal = newGoalServiceFromDb({ DB: db }).create({
            project: 'app',
            title: 'Ship auth',
            body: 'Users can sign in',
        });
        const result = await planService(registry).planGoal({
            goalId: goal.id,
            actor: 'user-1',
            requestedBy: 'user-1',
        });
        expect(result.project).toBe('app');
        expect(seenMcp).toEqual({ docs: { command: 'docs-mcp', args: ['--token', 'plan-secret-123'] } });
    });

    test('runs the mock lead read-only, creates draft issues with blockers and a pending plan approval, then approves', async () => {
        const goals = newGoalServiceFromDb({ DB: db });
        const goal = goals.create({ project: 'app', title: 'Ship auth', body: 'Users can sign in' });
        const service = planService();
        const result = await service.planGoal({ goalId: goal.id, actor: 'user-1', requestedBy: 'user-1' });
        expect(result.goalId).toBe(goal.id);
        expect(result.project).toBe('app');
        expect(result.summary).toBe('Mock plan: survey, build, verify');
        expect(result.issues).toHaveLength(3);
        const [survey, build, verify] = result.issues;
        expect(survey).toMatchObject({
            key: 'T-1',
            status: 'backlog',
            goalId: goal.id,
            assignee: 'researcher',
            priority: 1,
            createdBy: 'lead',
            source: 'plan',
            blockedBy: [],
        });
        expect(survey?.labels.sort()).toEqual(['draft', 'research']);
        expect(survey?.acceptance).toEqual(['Constraints and risks are written down']);
        expect(build).toMatchObject({
            key: 'T-2',
            status: 'backlog',
            goalId: goal.id,
            assignee: 'builder',
            blockedBy: ['T-1'],
        });
        expect(build?.labels.sort()).toEqual(['draft', 'feature']);
        expect(verify).toMatchObject({
            key: 'T-3',
            status: 'backlog',
            goalId: goal.id,
            assignee: 'verifier',
            blockedBy: ['T-2'],
        });
        expect(verify?.labels.sort()).toEqual(['docs', 'draft']);
        // Main checkout stays clean: no edits, commits or worktree.
        expect(sh(repo, 'status', '--porcelain')).toBe('');
        expect(sh(repo, 'worktree', 'list').split('\n')).toHaveLength(1);

        const approval = result.approval;
        expect(approval).toMatchObject({
            id: result.approvalId,
            project: 'app',
            kind: 'plan',
            status: 'pending',
            subject: `goal:${goal.id}`,
            requestedBy: 'user-1',
            decidedBy: null,
        });
        expect(approval.payload).toMatchObject({
            goalId: goal.id,
            project: 'app',
            runId: result.runId,
            agent: 'lead',
            issueKeys: ['T-1', 'T-2', 'T-3'],
        });

        const repos = createRepositories(db);
        const run = repos.run.get(result.runId);
        expect(run).toMatchObject({ state: 'done', task: `goal-${goal.id}`, step: 'planning' });
        expect(run?.artifactDir).toContain(join('runs', 'app', `goal-${goal.id}`, String(result.runId)));
        expect(repos.activity.list({ project: 'app' }).some((a) => a.kind === 'goal.planned')).toBe(true);

        const approved = service.approvePlan({ goalId: goal.id, actor: 'user-2' });
        expect(approved.approvalId).toBe(approval.id);
        expect(approved.approval).toMatchObject({ status: 'approved', decidedBy: 'user-2' });
        expect(approved.approval?.decidedAt).toBeTruthy();
        expect(approved.issues.map((i) => i.key)).toEqual(['T-1', 'T-2', 'T-3']);
        for (const issue of approved.issues) {
            expect(issue.status).toBe('todo');
            expect(issue.labels).not.toContain('draft');
            expect(issue.goalId).toBe(goal.id);
        }
        expect(approved.issues[1]?.blockedBy).toEqual(['T-1']);
        expect(repos.activity.list({ project: 'app' }).some((a) => a.kind === 'goal.approved')).toBe(true);
        expect(() => service.approvePlan({ goalId: goal.id, actor: 'user-2' })).toThrow('no draft plan');
    });

    test('parses fenced plans and resolves existing keys and #index blockers', async () => {
        const registry = newRegistry();
        registry.registerRunner(
            textRunner(
                'plan-fenced',
                `Here is the plan:\n\n\`\`\`json\n${JSON.stringify({
                    summary: 'Follow the existing setup',
                    tasks: [
                        { title: 'New one', labels: ['setup'], assignee: 'builder', blockedBy: ['T-1'] },
                        { title: 'New two', labels: ['draft'], blockedBy: ['#1'] },
                    ],
                })}\n\`\`\`\n`
            )
        );
        const cfg = loadProject(repo);
        cfg.agents.lead = { runner: 'plan-fenced', model: '', timeout_min: 5 };
        saveProject(repo, cfg);
        sh(repo, 'add', '-A');
        sh(repo, 'commit', '-q', '-m', 'use plan runner');
        const issues = newIssueServiceFromDb({ DB: db });
        issues.create({ project: 'app', title: 'Existing setup' });
        const goal = newGoalServiceFromDb({ DB: db }).create({ project: 'app', title: 'Follow up' });
        const result = await planService(registry).planGoal({ goalId: goal.id, actor: 'u' });
        expect(result.issues.map((i) => i.key)).toEqual(['T-2', 'T-3']);
        expect(result.issues[0]).toMatchObject({ key: 'T-2', blockedBy: ['T-1'], assignee: 'builder' });
        expect(result.issues[0]?.labels.sort()).toEqual(['draft', 'setup']);
        expect(result.issues[1]).toMatchObject({ key: 'T-3', blockedBy: ['T-2'] });
        expect(result.issues[1]?.labels).toEqual(['draft']);
    });

    test('rejects invalid replies, unresolvable blockers, cycles and ambiguous mission projects clearly', async () => {
        expect(parseLeadPlan('```json\n{"tasks":[{"title":"A"}]}\n```').tasks[0]?.title).toBe('A');
        expect(() => parseLeadPlan('no json here')).toThrow('valid JSON plan');
        expect(() => parseLeadPlan('{"tasks":[]}')).toThrow('non-empty');
        expect(() => parseLeadPlan('{"tasks":[{"title":"A"},{"title":"A"}]}')).toThrow('duplicate');
        expect(() => parseLeadPlan('{"tasks":[{"title":"A","priority":9}]}')).toThrow('priority');

        const registry = newRegistry();
        registry.registerRunner(textRunner('plan-bad', 'sorry, no plan'));
        const cfg = loadProject(repo);
        cfg.agents.lead = { runner: 'plan-bad', model: '', timeout_min: 5 };
        saveProject(repo, cfg);
        const goal = newGoalServiceFromDb({ DB: db }).create({ project: 'app', title: 'Bad plan' });
        try {
            await planService(registry).planGoal({ goalId: goal.id });
            throw new Error('expected plan/invalid');
        } catch (error) {
            expect(isAppError(error, 'plan/invalid')).toBe(true);
        }
        expect(newIssueServiceFromDb({ DB: db }).list({ project: 'app' })).toHaveLength(0);

        registry.registerRunner(
            textRunner(
                'plan-cycle',
                JSON.stringify({
                    tasks: [
                        { title: 'A', blockedBy: ['B'] },
                        { title: 'B', blockedBy: ['#1'] },
                    ],
                })
            )
        );
        cfg.agents.lead = { runner: 'plan-cycle', model: '', timeout_min: 5 };
        saveProject(repo, cfg);
        try {
            await planService(registry).planGoal({ goalId: goal.id });
            throw new Error('expected plan/invalid');
        } catch (error) {
            expect(isAppError(error, 'plan/invalid')).toBe(true);
            expect((error as Error).message).toContain('cycle');
        }

        const mission = newGoalServiceFromDb({ DB: db }).create({ title: 'Mission' });
        const now = nowIso();
        db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
            'other',
            join(root, 'other'),
            now,
            now,
        ]);
        try {
            await planService().planGoal({ goalId: mission.id });
            throw new Error('expected ambiguous mission error');
        } catch (error) {
            expect(isAppError(error, 'plan/invalid')).toBe(true);
            expect((error as Error).message).toContain('mission across');
        }
        cfg.agents.lead = { runner: 'mock', model: '', timeout_min: 5 };
        saveProject(repo, cfg);
        const missionPlan = await planService(registry).planGoal({ goalId: mission.id, project: 'app' });
        expect(missionPlan.project).toBe('app');
        expect(missionPlan.issues.every((issue) => issue.goalId === mission.id)).toBe(true);
    });

    test('mock lead can propose a new named agent as a pending agent approval', async () => {
        process.env.AKOSO_MOCK_AGENTS = '1';
        const goals = newGoalServiceFromDb({ DB: db });
        const goal = goals.create({ project: 'app', title: 'Harden auth' });
        const service = planService();
        const result = await service.planGoal({ goalId: goal.id, actor: 'alice', requestedBy: 'alice' });
        expect(result.agentApprovalIds).toHaveLength(1);
        const repos = createRepositories(db);
        const agentApproval = repos.approvals.list({ project: 'app', kind: 'agent', status: 'pending' })[0];
        expect(agentApproval).toMatchObject({
            subject: 'agent:security-reviewer',
            kind: 'agent',
            status: 'pending',
            payload: {
                project: 'app',
                name: 'security-reviewer',
                role: 'verifier',
                runner: 'mock',
                skills: ['security'],
                requesterAgent: 'lead',
            },
        });
        expect(existsSync(join(repo, '.akoso', 'agents', 'security-reviewer.md'))).toBe(false);
        if (!agentApproval) throw new Error('expected pending agent approval');
        const decided = await newApprovalDecisionService({
            db,
            repo: repos,
            registry: newRegistry(),
            runsRoot: join(root, 'runs'),
        }).decide(agentApproval.id, { decision: 'approve', decidedBy: 'ada' });
        expect(decided.approval.status).toBe('approved');
        expect(decided.effects.file).toBe('.akoso/agents/security-reviewer.md');
        expect(existsSync(join(repo, '.akoso', 'agents', 'security-reviewer.md'))).toBe(true);
    });
});
