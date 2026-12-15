/**
 * One-line summaries of agent tool calls, shared by runner adapters so every
 * agent's activity reads the same on the board ("Edit src/app.ts",
 * "Bash bun test"). Ported from Agent Room.
 */

const CANONICAL: Record<string, string> = {
    read: 'Read',
    write: 'Write',
    edit: 'Edit',
    multiedit: 'MultiEdit',
    bash: 'Bash',
    shell: 'Bash',
    grep: 'Grep',
    glob: 'Glob',
    webfetch: 'WebFetch',
    websearch: 'WebSearch',
    task: 'Task',
    todowrite: 'TodoWrite',
    notebookedit: 'NotebookEdit',
};

export function canonicalTool(name: string): string {
    return CANONICAL[name.toLowerCase()] ?? name;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function toolSummary(rawName: string, input: unknown): string {
    const data = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const name = canonicalTool(rawName || '');
    const path = str(data.file_path) || str(data.path) || str(data.notebook_path) || str(data.filePath);
    switch (name) {
        case 'Edit':
        case 'MultiEdit':
        case 'Write':
        case 'Read':
        case 'NotebookEdit':
            return `${name} ${path}`.trim();
        case 'Bash':
            return `Bash ${str(data.command) || str(data.cmd) || str(data.script)}`.slice(0, 220).trim();
        case 'Glob':
        case 'Grep':
            return `${name} ${str(data.pattern)}`.trim();
        case 'WebFetch':
        case 'WebSearch':
            return `${name} ${str(data.url) || str(data.query)}`.trim();
        case 'Task':
            return `Task ${str(data.description)}`.trim();
        case 'TodoWrite':
            return 'Plan updated';
        default:
            return name || 'tool';
    }
}
