/**
 * Write JSON into someone else's repo the way that repo's formatter would,
 * so files Alákòóso writes (like .alakoso/config.json) never fail its lint.
 *
 * The style comes from biome.json(c), then .prettierrc(.json), then .editorconfig,
 * and otherwise uses the defaults both Biome and Prettier share (2 spaces, 80 columns).
 * The layout matches theirs: non-empty objects are always expanded, and an array of
 * plain values stays on one line when it fits.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface JsonStyle {
    indent: string;
    lineWidth: number;
}

export const DEFAULT_JSON_STYLE: JsonStyle = { indent: '  ', lineWidth: 80 };

interface StyleParts {
    useTabs?: boolean;
    width?: number;
    lineWidth?: number;
}

/** Read a JSON or JSONC file (comments and trailing commas allowed), or undefined. */
function readLoose(path: string): Record<string, unknown> | undefined {
    if (!existsSync(path)) return undefined;
    try {
        const text = readFileSync(path, 'utf8')
            .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? '')
            .replace(/,(\s*[}\]])/g, '$1');
        const value = JSON.parse(text);
        return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
    } catch {
        return undefined;
    }
}

function obj(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function num(value: unknown): number | undefined {
    const n = typeof value === 'string' ? Number(value) : value;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

function fromBiome(repo: string): StyleParts | undefined {
    const cfg = readLoose(join(repo, 'biome.json')) ?? readLoose(join(repo, 'biome.jsonc'));
    if (!cfg) return undefined;
    const general = obj(cfg.formatter);
    const json = obj(obj(cfg.json).formatter);
    const style = (json.indentStyle ?? general.indentStyle) as string | undefined;
    return {
        useTabs: style === undefined ? true : style === 'tab', // Biome's default is tabs
        width: num(json.indentWidth) ?? num(general.indentWidth) ?? 2,
        lineWidth: num(json.lineWidth) ?? num(general.lineWidth) ?? 80,
    };
}

function fromPrettier(repo: string): StyleParts | undefined {
    const cfg =
        readLoose(join(repo, '.prettierrc')) ??
        readLoose(join(repo, '.prettierrc.json')) ??
        obj(readLoose(join(repo, 'package.json'))?.prettier);
    if (!cfg || Object.keys(cfg).length === 0) return undefined;
    const overrides = Array.isArray(cfg.overrides) ? cfg.overrides : [];
    const forJson = overrides
        .map(obj)
        .filter((o) => [o.files].flat().some((f) => typeof f === 'string' && f.includes('json')))
        .map((o) => obj(o.options));
    const merged = Object.assign({}, cfg, ...forJson);
    return {
        useTabs: merged.useTabs === true,
        width: num(merged.tabWidth) ?? 2,
        lineWidth: num(merged.printWidth) ?? 80,
    };
}

function fromEditorconfig(repo: string): StyleParts | undefined {
    const path = join(repo, '.editorconfig');
    if (!existsSync(path)) return undefined;
    const parts: StyleParts = {};
    let applies = false;
    for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        const section = line.match(/^\[(.*)\]$/);
        if (section) {
            const glob = section[1] ?? '';
            applies = glob === '*' || /json/.test(glob);
            continue;
        }
        if (!applies) continue;
        const [key, value] = line.split('=').map((s) => s.trim().toLowerCase());
        if (key === 'indent_style') parts.useTabs = value === 'tab';
        if (key === 'indent_size') parts.width = num(value);
        if (key === 'max_line_length') parts.lineWidth = num(value);
    }
    return Object.keys(parts).length ? parts : undefined;
}

/** The JSON style a repo's own formatter expects. */
export function jsonStyleFor(repo: string): JsonStyle {
    const parts = fromBiome(repo) ?? fromPrettier(repo) ?? fromEditorconfig(repo);
    if (!parts) return DEFAULT_JSON_STYLE;
    const width = parts.width ?? 2;
    return {
        indent: parts.useTabs ? '\t' : ' '.repeat(width),
        lineWidth: parts.lineWidth ?? DEFAULT_JSON_STYLE.lineWidth,
    };
}

function isScalar(value: unknown): boolean {
    return value === null || typeof value !== 'object';
}

/** Format a value in the given style, ending with a newline. */
export function formatJson(value: unknown, style: JsonStyle = DEFAULT_JSON_STYLE): string {
    const tabWidth = style.indent === '\t' ? 4 : style.indent.length;

    function render(v: unknown, depth: number, prefixLength: number): string {
        if (v === undefined) return 'null';
        if (isScalar(v)) return JSON.stringify(v);
        const pad = style.indent.repeat(depth + 1);
        const close = style.indent.repeat(depth);
        if (Array.isArray(v)) {
            if (v.length === 0) return '[]';
            if (v.every(isScalar)) {
                const inline = `[${v.map((x) => JSON.stringify(x ?? null)).join(', ')}]`;
                // prefixLength covers the indent and the `"key": ` before the array, plus a trailing comma.
                if (prefixLength + inline.length + 1 <= style.lineWidth) return inline;
            }
            const items = v.map((x) => `${pad}${render(x, depth + 1, (depth + 1) * tabWidth)}`);
            return `[\n${items.join(',\n')}\n${close}]`;
        }
        const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
        if (entries.length === 0) return '{}';
        const lines = entries.map(([k, x]) => {
            const key = `${JSON.stringify(k)}: `;
            return `${pad}${key}${render(x, depth + 1, (depth + 1) * tabWidth + key.length)}`;
        });
        return `{\n${lines.join(',\n')}\n${close}}`;
    }

    return `${render(value, 0, 0)}\n`;
}
