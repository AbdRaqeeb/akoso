import { getPath, parseCliValue, setConfigKey } from '@alakoso/config';
import { resolveProject, UsageError, withDatabase } from '../context';

/** alakoso config <project> [key] [value] */
export function config(argv: string[]): number {
    const [name, key, raw] = argv;
    if (!name) throw new UsageError('usage: alakoso config <project> [key] [value]');
    const project = withDatabase((db) => resolveProject(db, name));
    if (!key) {
        const { repo: _repo, ...shown } = project;
        console.log(JSON.stringify(shown, null, 2));
        return 0;
    }
    if (raw === undefined) {
        const value = getPath(project, key);
        if (value === undefined) throw new UsageError(`no such key: ${key}`, 1);
        console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
        return 0;
    }
    const updated = setConfigKey(project.repo, key, parseCliValue(raw));
    console.log(`${key} = ${JSON.stringify(getPath(updated, key))}`);
    return 0;
}
