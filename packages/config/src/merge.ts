type Plain = Record<string, unknown>;

export const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep merge: objects merge key by key; arrays and scalars from `override` replace. Inputs are not modified. */
export function deepMerge<T>(base: T, override: unknown): T {
    if (!isPlain(base) || !isPlain(override)) return structuredClone((override ?? base) as T);
    const out: Plain = structuredClone(base as Plain);
    for (const [key, value] of Object.entries(override)) {
        if (value === undefined) continue;
        out[key] = isPlain(value) && isPlain(out[key]) ? deepMerge(out[key], value) : structuredClone(value);
    }
    return out as T;
}

/** Read `a.b.c` from an object. */
export function getPath(obj: unknown, dotted: string): unknown {
    let node: unknown = obj;
    for (const key of dotted.split('.')) {
        if (!isPlain(node)) return undefined;
        node = node[key];
    }
    return node;
}

/** Set `a.b.c` in an object, creating objects on the way. */
export function setPath(obj: Plain, dotted: string, value: unknown): void {
    const keys = dotted.split('.');
    const last = keys.pop();
    if (!last || keys.some((k) => k === '__proto__' || k === 'constructor') || last === '__proto__') {
        throw new Error(`invalid key: ${dotted}`);
    }
    let node = obj;
    for (const key of keys) {
        if (!isPlain(node[key])) node[key] = {};
        node = node[key] as Plain;
    }
    node[last] = value;
}

/** Parse a value typed on the command line: JSON when it parses (true, 3, ["a"]), else the string. */
export function parseCliValue(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}
