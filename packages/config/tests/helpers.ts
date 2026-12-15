import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runSync } from '@alakoso/shared';

/** A temp home with its own config/data dirs, so tests never touch the real ones. */
export function sandbox() {
    const root = mkdtempSync(join(tmpdir(), 'alakoso-cfg-'));
    const saved = { ...process.env };
    process.env.XDG_CONFIG_HOME = join(root, 'config');
    process.env.XDG_DATA_HOME = join(root, 'data');
    process.env.LOCALAPPDATA = join(root, 'local');
    process.env.ALAKOSO_DB = join(root, 'test.db');
    return {
        root,
        cleanup() {
            process.env = saved;
            rmSync(root, { recursive: true, force: true });
        },
    };
}

/** A git repo with the given files committed on `branch`. */
export function makeRepo(root: string, name: string, files: Record<string, string> = {}, branch = 'main'): string {
    const repo = join(root, name);
    mkdirSync(repo, { recursive: true });
    runSync(['git', 'init', '-q', '-b', branch, repo]);
    runSync(['git', '-C', repo, 'config', 'user.email', 't@example.com']);
    runSync(['git', '-C', repo, 'config', 'user.name', 't']);
    for (const [rel, text] of Object.entries({ 'README.md': '# test\n', ...files })) {
        mkdirSync(dirname(join(repo, rel)), { recursive: true });
        writeFileSync(join(repo, rel), text);
    }
    runSync(['git', '-C', repo, 'add', '.']);
    runSync(['git', '-C', repo, 'commit', '-q', '-m', 'init']);
    return repo;
}
