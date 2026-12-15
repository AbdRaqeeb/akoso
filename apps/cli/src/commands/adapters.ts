import { builtins } from '../context';

export function adapters(): number {
    const registry = builtins();
    console.log('Runners');
    for (const r of registry.runners.values()) console.log(`  ${r.id.padEnd(12)} ${r.displayName}`);
    console.log('Task sources');
    if (registry.sources.size === 0) console.log('  (none yet)');
    for (const s of registry.sources.values()) console.log(`  ${s.id.padEnd(12)} ${s.displayName}`);
    return 0;
}
