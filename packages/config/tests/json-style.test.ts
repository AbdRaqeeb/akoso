import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultProject } from '../src/defaults';
import { formatJson, jsonStyleFor } from '../src/json-style';

const temp = () => mkdtempSync(join(tmpdir(), 'alakoso-json-'));
const biomeBin = resolve(import.meta.dir, '../../../node_modules/.bin/biome');

describe('jsonStyleFor', () => {
    test('reads biome, preferring its json section; biome defaults to tabs', () => {
        const repo = temp();
        writeFileSync(
            join(repo, 'biome.json'),
            '{ "formatter": { "indentStyle": "space", "indentWidth": 2, "lineWidth": 120 }, "json": { "formatter": { "indentWidth": 4 } } }'
        );
        expect(jsonStyleFor(repo)).toEqual({ indent: '    ', lineWidth: 120 });
        writeFileSync(join(repo, 'biome.json'), '{ // comment\n "formatter": {}, }');
        expect(jsonStyleFor(repo)).toEqual({ indent: '\t', lineWidth: 80 });
        rmSync(repo, { recursive: true, force: true });
    });

    test('falls back to prettier, then editorconfig, then 2 spaces', () => {
        const repo = temp();
        expect(jsonStyleFor(repo)).toEqual({ indent: '  ', lineWidth: 80 });
        writeFileSync(join(repo, '.editorconfig'), 'root = true\n[*]\nindent_style = space\nindent_size = 4\n');
        expect(jsonStyleFor(repo).indent).toBe('    ');
        writeFileSync(join(repo, '.prettierrc'), '{ "useTabs": true, "printWidth": 100 }');
        expect(jsonStyleFor(repo)).toEqual({ indent: '\t', lineWidth: 100 });
        rmSync(repo, { recursive: true, force: true });
    });
});

describe('formatJson', () => {
    test('expands objects, keeps short arrays of plain values on one line', () => {
        const out = formatJson({ a: ['x', 'y'], b: {}, c: [], d: [{ e: 1 }] }, { indent: '  ', lineWidth: 80 });
        expect(out).toBe(
            '{\n  "a": ["x", "y"],\n  "b": {},\n  "c": [],\n  "d": [\n    {\n      "e": 1\n    }\n  ]\n}\n'
        );
    });

    test('a long array breaks one item per line', () => {
        const long = Array.from({ length: 6 }, (_, i) => `a-fairly-long-value-${i}`);
        const out = formatJson({ list: long }, { indent: '  ', lineWidth: 80 });
        expect(out.split('\n')[1]).toBe('  "list": [');
    });

    test("the default config, written in a 4-space repo's style, passes that repo's biome", () => {
        const repo = temp();
        writeFileSync(
            join(repo, 'biome.json'),
            JSON.stringify({ formatter: { indentStyle: 'space', indentWidth: 4, lineWidth: 120 } })
        );
        const file = join(repo, 'config.json');
        writeFileSync(file, formatJson(defaultProject(), jsonStyleFor(repo)));
        const proc = Bun.spawnSync([biomeBin, 'format', file], { cwd: repo });
        const output = proc.stdout.toString() + proc.stderr.toString();
        expect(output).not.toContain('Formatter would have printed');
        expect(proc.exitCode).toBe(0);
        rmSync(repo, { recursive: true, force: true });
    });
});
