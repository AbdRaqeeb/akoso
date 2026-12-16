import { describe, expect, test } from 'bun:test';
import processRunner, { parseProcessLine, processScript } from '../src';

describe('process runner', () => {
    test('plain lines become text events; blank lines are ignored', () => {
        expect(parseProcessLine('hello from the script')).toEqual([{ type: 'text', text: 'hello from the script' }]);
        expect(parseProcessLine('with one answer\r')).toEqual([{ type: 'text', text: 'with one answer' }]);
        expect(parseProcessLine('')).toEqual([]);
        expect(parseProcessLine('   ')).toEqual([]);
    });

    test('prompt is appended safely or placed at {{prompt}}, and exported as AKOSO_PROMPT', () => {
        expect(processScript('my-agent --print', 'Do "it" now')).toBe('my-agent --print \'Do "it" now\'');
        expect(processScript('my-agent {{prompt}} | tee out.log', "It's done")).toBe(
            "my-agent 'It'\\''s done' | tee out.log"
        );
        const cmd = processRunner.command({
            role: 'builder',
            prompt: 'Do it',
            cwd: '/w',
            artifactDir: '/r',
            extraDirs: [],
            timeoutMs: 1000,
            env: { AKOSO_PROCESS_COMMAND: 'my-agent --flag' },
            project: 'p',
            task: 'T-1',
            runId: 1,
        });
        expect(cmd.args[0]).toBe('-c');
        expect(cmd.args[1]).toBe("my-agent --flag 'Do it'");
        expect(cmd.env).toEqual({ AKOSO_PROMPT: 'Do it' });
    });

    test('command comes from the environment and is required', () => {
        const base = {
            role: 'researcher' as const,
            prompt: 'Hi',
            cwd: '/w',
            artifactDir: '/r',
            extraDirs: [],
            timeoutMs: 1000,
            env: { AKOSO_PROCESS_COMMAND: 'echo' },
            project: 'p',
            task: '',
            runId: 1,
        };
        expect(processRunner.command(base).args[1]).toBe('echo Hi');
        const saved = process.env.AKOSO_PROCESS_COMMAND;
        delete process.env.AKOSO_PROCESS_COMMAND;
        try {
            expect(() => processRunner.command({ ...base, env: {} })).toThrow('AKOSO_PROCESS_COMMAND is not set');
        } finally {
            if (saved === undefined) delete process.env.AKOSO_PROCESS_COMMAND;
            else process.env.AKOSO_PROCESS_COMMAND = saved;
        }
        expect(processRunner.capabilities).toEqual({ resume: false, usage: false, streaming: true });
    });
});

test('does not declare a skills directory', () => {
    expect(processRunner.skillsDir).toBeUndefined();
});
