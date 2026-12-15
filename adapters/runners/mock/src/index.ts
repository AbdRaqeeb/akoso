/**
 * Deterministic fake runner for tests and `alakoso run --mock`. Costs nothing
 * and needs no agent CLI.
 *
 * - builder: appends to alakoso-mock/<task>.md in the worktree and commits it
 * - verifier: writes verify.md (PASS, or FAIL on the first round when
 *   ALAKOSO_MOCK_FAIL_FIRST=1)
 * - researcher: writes ALAKOSO_RESEARCH_OUTPUT, or docs/research/mock-research.md
 * - ALAKOSO_MOCK_DELAY (seconds) slows every step, to watch the board move
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
    defineRunner,
    EventChannel,
    emptyUsage,
    type RunnerEvent,
    type RunRequest,
    type RunResult,
} from '@alakoso/adapter-sdk';

const slug = (s: string) =>
    s
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase() || 'task';

async function git(cwd: string, ...args: string[]): Promise<number> {
    return Bun.spawn(['git', '-C', cwd, ...args], { stdout: 'ignore', stderr: 'ignore' }).exited;
}

async function work(req: RunRequest, emit: (e: RunnerEvent) => void, stopped: () => boolean): Promise<RunResult> {
    const delay = Number(process.env.ALAKOSO_MOCK_DELAY ?? 0) * 1000;
    if (delay) await Bun.sleep(delay);
    if (stopped())
        return {
            ok: false,
            exitCode: -1,
            finalText: '',
            usage: emptyUsage(),
            error: { kind: 'stopped', message: 'stopped' },
        };
    const round = Number(req.env.ALAKOSO_ROUND ?? 1);
    let finalText = `mock ${req.role} finished`;

    if (req.role === 'builder') {
        const rel = join('alakoso-mock', `${slug(req.task)}.md`);
        mkdirSync(join(req.cwd, 'alakoso-mock'), { recursive: true });
        appendFileSync(
            join(req.cwd, rel),
            `# mock output for ${req.task} (round ${round})\n\n${req.prompt.slice(0, 400)}\n`
        );
        emit({ type: 'tool_call', name: 'Write', summary: `Write ${rel}` });
        await git(req.cwd, 'add', '.');
        if ((await git(req.cwd, 'commit', '-m', `feat(mock): ${req.task} (round ${round})`)) === 0) {
            emit({ type: 'tool_call', name: 'Bash', summary: `Commit feat(mock): ${req.task}` });
        }
    } else if (req.role === 'verifier') {
        const verdict = process.env.ALAKOSO_MOCK_FAIL_FIRST === '1' && round <= 1 ? 'FAIL' : 'PASS';
        let body = `# Verify ${req.task}\n\nVerdict: ${verdict}\n\n- [x] mock criterion one — evidence: mock file\n\nChecks: mock ok\n`;
        if (verdict === 'FAIL')
            body += '\n## Issues\n\n- [blocker] alakoso-mock/mock.md:1 — mock failure for the fix loop\n';
        mkdirSync(req.artifactDir, { recursive: true });
        writeFileSync(join(req.artifactDir, 'verify.md'), body);
        finalText = `verdict ${verdict}`;
    } else if (req.role === 'researcher') {
        // The pipeline names the note it wants; ad-hoc runs get a default.
        const target = req.env.ALAKOSO_RESEARCH_OUTPUT || join(req.cwd, 'docs', 'research', 'mock-research.md');
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, `# Mock research\n\nPrompt: ${req.prompt.slice(0, 200)}\n`);
        emit({ type: 'tool_call', name: 'Write', summary: `Write ${relative(req.cwd, target)}` });
    }
    emit({ type: 'text', text: finalText });
    return { ok: true, exitCode: 0, finalText, usage: emptyUsage() };
}

export default defineRunner({
    id: 'mock',
    displayName: 'Mock (no model)',
    capabilities: { resume: false, usage: true, streaming: true },
    checkEnv: async () => ({ ok: true, location: 'built in', problems: [] }),
    listModels: async () => [{ id: 'mock', label: 'Mock' }],
    start(req) {
        const events = new EventChannel<RunnerEvent>();
        let stopped = false;
        const result = work(
            req,
            (e) => events.push(e),
            () => stopped
        )
            .catch((error: unknown): RunResult => {
                const message = error instanceof Error ? error.message : String(error);
                events.push({ type: 'error', kind: 'other', message });
                return {
                    ok: false,
                    exitCode: 1,
                    finalText: '',
                    usage: emptyUsage(),
                    error: { kind: 'other', message },
                };
            })
            .finally(() => events.close());
        return {
            events,
            result,
            stop: () => {
                stopped = true;
            },
        };
    },
});
