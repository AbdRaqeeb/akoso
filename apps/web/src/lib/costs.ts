/** Pure helpers for the costs page: money/token labels and SVG bar geometry. */

import type { CostGroupBy, CostMonth } from './types';

export const COST_BY_OPTIONS: { value: CostGroupBy; label: string }[] = [
    { value: 'agent', label: 'Agent' },
    { value: 'issue', label: 'Issue' },
    { value: 'project', label: 'Project' },
    { value: 'model', label: 'Runner / model' },
    { value: 'month', label: 'Month' },
];

export function formatUsd(value: number): string {
    if (!value) return '$0.00';
    if (value < 0.01) return '<$0.01';
    return `$${value.toFixed(2)}`;
}

export function formatTokens(value: number): string {
    if (!value) return '0';
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
    if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`;
    return String(Math.round(value));
}

export interface CostBar {
    month: string;
    label: string;
    costUsd: number;
    x: number;
    y: number;
    width: number;
    height: number;
    cx: number;
    showLabel: boolean;
}

export interface CostChart {
    width: number;
    height: number;
    paddingLeft: number;
    paddingRight: number;
    paddingTop: number;
    paddingBottom: number;
    baselineY: number;
    bars: CostBar[];
}

/** Lay out one bar per month in a plain SVG viewBox. */
export function monthBars(
    monthly: Pick<CostMonth, 'month' | 'costUsd'>[],
    size: { width?: number; height?: number } = {}
): CostChart {
    const width = size.width ?? 640;
    const height = size.height ?? 220;
    const paddingLeft = 16;
    const paddingRight = 16;
    const paddingTop = 20;
    const paddingBottom = 32;
    const plotWidth = width - paddingLeft - paddingRight;
    const plotHeight = height - paddingTop - paddingBottom;
    const baselineY = paddingTop + plotHeight;
    const max = monthly.reduce((m, point) => Math.max(m, point.costUsd), 0);
    const count = monthly.length;
    const slot = count ? plotWidth / count : plotWidth;
    const barWidth = Math.min(40, slot * 0.64);
    const labelStep = count > 10 ? Math.ceil(count / 10) : 1;
    const bars = monthly.map((point, index) => {
        const barHeight = max > 0 ? (Math.max(point.costUsd, 0) / max) * plotHeight : 0;
        const x = paddingLeft + index * slot + (slot - barWidth) / 2;
        return {
            month: point.month,
            label: point.month.length === 7 ? point.month.slice(2) : point.month,
            costUsd: point.costUsd,
            x,
            y: baselineY - barHeight,
            width: barWidth,
            height: barHeight,
            cx: x + barWidth / 2,
            showLabel: index === 0 || index === count - 1 || index % labelStep === 0,
        };
    });
    return { width, height, paddingLeft, paddingRight, paddingTop, paddingBottom, baselineY, bars };
}
