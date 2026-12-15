import { builtins } from '../context';
import { output } from '../output';

export function adapters(): number {
    const registry = builtins();
    output.log('Runners');
    for (const r of registry.runners.values()) output.log(`  ${r.id.padEnd(12)} ${r.displayName}`);
    output.log('Task sources');
    if (registry.sources.size === 0) output.log('  (none yet)');
    for (const s of registry.sources.values()) output.log(`  ${s.id.padEnd(12)} ${s.displayName}`);
    return 0;
}
