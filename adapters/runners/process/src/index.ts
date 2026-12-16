/**
 * Generic process runner: run any command and turn each plain output line
 * into a text event.
 *
 * Configure the command with `AKOSO_PROCESS_COMMAND` (in the run environment
 * or the process environment), for example `my-agent --print`. The prompt is
 * passed as the final shell-quoted argument and exported as `AKOSO_PROMPT`.
 * Put `{{prompt}}` in the command to choose the position yourself (for
 * example before a pipe). The command runs through bash, like every CLI
 * runner; resume and usage are not available.
 */

import { defineCliRunner, type RunnerEvent, type RunRequest } from '@akoso/adapter-sdk';
import { findBash, shellQuote } from '@akoso/shared';

/** One plain text line becomes one text event; blank lines are ignored. */
export function parseProcessLine(line: string): RunnerEvent[] {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!text.trim()) return [];
    return [{ type: 'text', text }];
}

function configuredCommand(req: RunRequest): string {
    const fromReq = req.env.AKOSO_PROCESS_COMMAND;
    const raw =
        (typeof fromReq === 'string' && fromReq.trim() ? fromReq : undefined) ?? process.env.AKOSO_PROCESS_COMMAND;
    const command = raw?.trim();
    if (!command) {
        throw new Error(
            'AKOSO_PROCESS_COMMAND is not set: set it to the command to run (for example "my-agent --print")'
        );
    }
    return command;
}

/** Build the bash script that runs the configured command with the prompt. */
export function processScript(command: string, prompt: string): string {
    const quoted = shellQuote(prompt);
    if (command.includes('{{prompt}}')) return command.split('{{prompt}}').join(quoted);
    return `${command} ${quoted}`;
}

export default defineCliRunner({
    id: 'process',
    displayName: 'Process (AKOSO_PROCESS_COMMAND)',
    capabilities: { resume: false, usage: false, streaming: true },
    command(req) {
        const command = configuredCommand(req);
        return {
            bin: findBash(),
            args: ['-c', processScript(command, req.prompt)],
            env: { AKOSO_PROMPT: req.prompt },
        };
    },
    parseLine: (line) => parseProcessLine(line),
    async checkEnv() {
        const command = process.env.AKOSO_PROCESS_COMMAND?.trim();
        if (!command) {
            return {
                ok: false,
                problems: [
                    'AKOSO_PROCESS_COMMAND is not set: set it to the command to run (its output lines become events)',
                ],
            };
        }
        return { ok: true, location: command, problems: [] };
    },
});
