import { describe, expect, test } from 'bun:test';
import { COST_BY_OPTIONS, formatTokens, formatUsd, monthBars } from '../src/lib/costs';

describe('web cost helpers', () => {
    test('formats money and token counts compactly', () => {
        expect(formatUsd(0)).toBe('$0.00');
        expect(formatUsd(0.004)).toBe('<$0.01');
        expect(formatUsd(1.234)).toBe('$1.23');
        expect(formatTokens(0)).toBe('0');
        expect(formatTokens(999)).toBe('999');
        expect(formatTokens(1200)).toBe('1.2k');
        expect(formatTokens(12_000)).toBe('12k');
        expect(formatTokens(1_250_000)).toBe('1.3m');
        expect(COST_BY_OPTIONS.map((option) => option.value)).toEqual(['agent', 'issue', 'project', 'model', 'month']);
    });

    test('lays out monthly bars in a plain SVG viewBox', () => {
        const chart = monthBars([
            { month: '2026-01', costUsd: 1 },
            { month: '2026-02', costUsd: 2 },
        ]);
        expect(chart.width).toBe(640);
        expect(chart.height).toBe(220);
        expect(chart.baselineY).toBe(188);
        expect(chart.bars).toHaveLength(2);
        expect(chart.bars[0]).toMatchObject({ month: '2026-01', label: '26-01', height: 84, y: 104 });
        expect(chart.bars[1]).toMatchObject({ month: '2026-02', label: '26-02', height: 168, y: 20 });
        expect(chart.bars.every((bar) => bar.showLabel)).toBe(true);
        expect(chart.bars[1]?.width).toBeLessThanOrEqual(40);

        const empty = monthBars([]);
        expect(empty.bars).toEqual([]);
        const flat = monthBars([{ month: '2026-01', costUsd: 0 }]);
        expect(flat.bars[0]).toMatchObject({ height: 0, y: flat.baselineY });
    });
});
