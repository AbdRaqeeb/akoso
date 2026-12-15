/**
 * What the CLI prints for the person. The only place `console.*` is allowed
 * outside the web app (see the noConsole rule in biome.json).
 */

export const output = {
    log: (...args: unknown[]) => console.log(...args),
    error: (...args: unknown[]) => console.error(...args),
    warn: (...args: unknown[]) => console.warn(...args),
};
