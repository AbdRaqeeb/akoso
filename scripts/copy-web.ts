/** Copy the built dashboard next to the compiled binary (dist/web), where `alakoso ui` looks for it. */
import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const from = join(root, 'apps/web/dist');
const to = join(root, 'dist/web');
if (!existsSync(join(from, 'index.html'))) {
    console.error('apps/web/dist is missing: run `bun run build:web` first');
    process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
console.log(`dashboard copied to ${to}`);
