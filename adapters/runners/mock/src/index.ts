/**
 * Deterministic fake runner for tests and `akoso run --mock`. Costs nothing
 * and needs no agent CLI.
 *
 * - builder: appends to akoso-mock/<task>.md in the worktree and commits it
 * - verifier: writes verify.md (PASS, or FAIL on the first round when
 *   AKOSO_MOCK_FAIL_FIRST=1)
 * - policy review stage (AKOSO_STAGE set): writes AKOSO_VERIFY_FILE (or
 *   verify.md); AKOSO_MOCK_FAIL_STAGE=name[,name] fails those stages on round 1
 * - researcher: writes AKOSO_RESEARCH_OUTPUT, or docs/research/mock-research.md
 * - lead (or AKOSO_MOCK_PLAN=1): replies with a deterministic JSON plan
 * - heartbeat (T23): writes the wake prompt to `<artifactDir>/akoso-mock/<agent>.md`
 *   (never touching the project checkout, since heartbeat runs have no task)
 * - AKOSO_MOCK_DELAY (seconds) slows every step, to watch the board move
 * - AKOSO_MOCK_ASK=1 makes the first builder turn ask a question and wait;
 *   the resumed turn (with resumeSession) finishes normally with the same session id
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
    defineRunner,
    emptyUsage,
    newEventChannel,
    type RunnerEvent,
    type RunRequest,
    type RunResult,
} from '@akoso/adapter-sdk';

const slug = (s: string) =>
    s
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase() || 'task';

async function git(cwd: string, ...args: string[]): Promise<number> {
    return Bun.spawn(['git', '-C', cwd, ...args], { stdout: 'ignore', stderr: 'ignore' }).exited;
}

async function work(
    req: RunRequest,
    emit: (e: RunnerEvent) => void,
    stopped: () => boolean,
    sessionId: string
): Promise<RunResult> {
    const delay = Number(process.env.AKOSO_MOCK_DELAY ?? 0) * 1000;
    if (delay) await Bun.sleep(delay);
    if (stopped())
        return {
            ok: false,
            exitCode: -1,
            finalText: '',
            sessionId,
            usage: emptyUsage(),
            error: { kind: 'stopped', message: 'stopped' },
        };
    const round = Number(req.env.AKOSO_ROUND ?? 1);
    let finalText = `mock ${req.role} finished`;
    let usage = emptyUsage();

    if (process.env.AKOSO_MOCK_ASK === '1' && req.role === 'builder' && !req.resumeSession) {
        const question = `Mock question for ${req.task}: how should I proceed?`;
        emit({ type: 'ask', question });
        const deadline = Date.now() + 1000;
        while (!stopped() && Date.now() < deadline) await Bun.sleep(5);
        return {
            ok: !stopped(),
            exitCode: stopped() ? -9 : 0,
            finalText: stopped() ? 'waiting for a reply' : 'asked a question',
            sessionId,
            usage,
            ...(stopped() ? { error: { kind: 'stopped' as const, message: 'stopped' } } : {}),
        };
    }

    const wantsPlan = req.role === 'lead' || process.env.AKOSO_MOCK_PLAN === '1';
    if (wantsPlan) {
        const proposedAgents =
            process.env.AKOSO_MOCK_AGENTS === '1'
                ? [
                      {
                          name: 'security-reviewer',
                          role: 'verifier',
                          runner: 'mock',
                          model: '',
                          skills: ['security'],
                          manager: 'lead',
                          timeout_min: 20,
                          heartbeat_min: 0,
                          wake_on: ['approved'],
                          instructions: 'Review changes for security issues.',
                      },
                  ]
                : undefined;
        finalText = JSON.stringify(
            {
                summary: 'Mock plan: survey, build, verify',
                tasks: [
                    {
                        title: 'Survey the existing code',
                        body: 'Read the repository, docs and existing issues. Record constraints and risks.',
                        acceptance: ['Constraints and risks are written down'],
                        labels: ['research'],
                        assignee: 'researcher',
                        priority: 1,
                        blockedBy: [],
                    },
                    {
                        title: 'Implement the change',
                        body: 'Make the smallest change that satisfies the goal and add tests.',
                        acceptance: ['The goal behaviour works', 'Tests cover the new behaviour'],
                        labels: ['feature'],
                        assignee: 'builder',
                        priority: 2,
                        blockedBy: ['Survey the existing code'],
                    },
                    {
                        title: 'Verify and document',
                        body: 'Verify the change against the acceptance criteria and document how to use it.',
                        acceptance: ['Checks pass', 'Docs mention the change'],
                        labels: ['docs'],
                        assignee: 'verifier',
                        priority: 2,
                        blockedBy: ['Implement the change'],
                    },
                ],
                ...(proposedAgents ? { agents: proposedAgents } : {}),
            },
            null,
            2
        );
    } else if (req.role === 'heartbeat') {
        const agent = req.env.AKOSO_AGENT?.trim() || 'heartbeat';
        const rel = join('akoso-mock', `${slug(agent)}.md`);
        const target = join(req.artifactDir, rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, `# mock heartbeat for ${agent}\n\n${req.prompt}\n`);
        emit({ type: 'tool_call', name: 'Write', summary: `Write ${rel}` });
        finalText = `mock heartbeat finished (${agent})`;
    } else if (req.role === 'verifier' || req.env.AKOSO_STAGE) {
        const stage = req.env.AKOSO_STAGE?.trim() ?? '';
        const failingStages = new Set(
            (process.env.AKOSO_MOCK_FAIL_STAGE ?? '')
                .split(',')
                .map((name) => name.trim())
                .filter(Boolean)
        );
        const failFirst = process.env.AKOSO_MOCK_FAIL_FIRST === '1' || (stage !== '' && failingStages.has(stage));
        const verdict = failFirst && round <= 1 ? 'FAIL' : 'PASS';
        const title = stage ? `Verify ${req.task} — ${stage}` : `Verify ${req.task}`;
        let body = `# ${title}\n\nVerdict: ${verdict}\n\n- [x] mock criterion one — evidence: mock file\n\nChecks: mock ok\n`;
        if (verdict === 'FAIL')
            body += `\n## Issues\n\n- [blocker] akoso-mock/mock.md:1 — mock failure for the fix loop${stage ? ` (${stage})` : ''}\n`;
        const target = req.env.AKOSO_VERIFY_FILE || join(req.artifactDir, 'verify.md');
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, body);
        finalText = `verdict ${verdict}`;
    } else if (req.role === 'builder') {
        const rel = join('akoso-mock', `${slug(req.task)}.md`);
        mkdirSync(join(req.cwd, 'akoso-mock'), { recursive: true });
        appendFileSync(
            join(req.cwd, rel),
            `# mock output for ${req.task} (round ${round})\n\n${req.prompt.slice(0, 400)}\n`
        );
        emit({ type: 'tool_call', name: 'Write', summary: `Write ${rel}` });
        await git(req.cwd, 'add', '.');
        if ((await git(req.cwd, 'commit', '-m', `feat(mock): ${req.task} (round ${round})`)) === 0) {
            emit({ type: 'tool_call', name: 'Bash', summary: `Commit feat(mock): ${req.task}` });
        }
    } else if (req.role === 'researcher') {
        // The pipeline names the note it wants; ad-hoc runs get a default.
        const target = req.env.AKOSO_RESEARCH_OUTPUT || join(req.cwd, 'docs', 'research', 'mock-research.md');
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, `# Mock research\n\nPrompt: ${req.prompt.slice(0, 200)}\n`);
        emit({ type: 'tool_call', name: 'Write', summary: `Write ${relative(req.cwd, target)}` });
    } else if (req.role === 'chat') {
        emit({ type: 'tool_call', name: 'Read', summary: 'Read README.md' });
        usage = { inputTokens: 10, outputTokens: 5, cacheTokens: 0, costUsd: 0.01, model: req.model || 'mock' };
        emit({ type: 'usage', usage });
        finalText = req.resumeSession
            ? `mock chat reply (resumed ${req.resumeSession})`
            : `mock chat reply (session ${sessionId})`;
    }
    emit({ type: 'text', text: finalText });
    return { ok: true, exitCode: 0, finalText, sessionId, usage };
}

export default defineRunner({
    id: 'mock',
    displayName: 'Mock (no model)',
    capabilities: { resume: true, usage: true, streaming: true },
    skillsDir: '.claude/skills',
    checkEnv: async () => ({ ok: true, location: 'built in', problems: [] }),
    listModels: async () => [{ id: 'mock', label: 'Mock' }],
    start(req) {
        const events = newEventChannel<RunnerEvent>();
        let stopped = false;
        const sessionId = req.resumeSession || `mock-${randomUUID()}`;
        const result = (async () => {
            events.push({ type: 'session', sessionId });
            return await work(
                req,
                (e) => events.push(e),
                () => stopped,
                sessionId
            );
        })()
            .catch((error: unknown): RunResult => {
                const message = error instanceof Error ? error.message : String(error);
                events.push({ type: 'error', kind: 'other', message });
                return {
                    ok: false,
                    exitCode: 1,
                    finalText: '',
                    sessionId,
                    usage: emptyUsage(),
                    error: { kind: 'other', message },
                };
            })
            .finally(() => events.end());
        return {
            events,
            result,
            stop: () => {
                stopped = true;
            },
        };
    },
});
