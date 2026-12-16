/**
 * OpenTelemetry export (T39): a small OTLP/HTTP JSON client implemented
 * directly, without the SDK. Spans and usage metrics are buffered in memory,
 * flushed in the background and at operation boundaries, and errors are only
 * logged: telemetry must never fail a run. Attributes are metadata/counters,
 * never prompts, outputs or secret values; strings can be masked before export.
 */

import { randomBytes } from 'node:crypto';
import type { Settings } from '@akoso/config';
import { logger } from '@akoso/shared';
import type {
    Telemetry,
    TelemetryAttributes,
    TelemetryAttributeValue,
    TelemetryLog,
    TelemetryOptions,
    TelemetrySpanHandle,
    TelemetrySpanOptions,
    TelemetrySpanStatus,
    TelemetryUsage,
} from '../types/telemetry';

interface SpanRecord {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    name: string;
    kind: number;
    startMs: number;
    endMs: number;
    attributes: TelemetryAttributes;
    status: TelemetrySpanStatus;
    message?: string;
    ended: boolean;
}

interface MetricPoint {
    attributes: TelemetryAttributes;
    timeMs: number;
    value: number;
}

interface AttributeValue {
    stringValue?: string;
    intValue?: string;
    doubleValue?: number;
    boolValue?: boolean;
}

interface KeyValue {
    key: string;
    value: AttributeValue;
}

const EMPTY = '';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_FLUSH_INTERVAL_MS = 1000;

const TOKENS_INPUT = 'akoso.tokens.input';
const TOKENS_OUTPUT = 'akoso.tokens.output';
const TOKENS_CACHE = 'akoso.tokens.cache';
const COST_USD = 'akoso.cost.usd';

const METRIC_SPECS: Record<string, { description: string; unit: string; kind: 'int' | 'double' }> = {
    [TOKENS_INPUT]: { description: 'Input tokens reported by the runner', unit: '{token}', kind: 'int' },
    [TOKENS_OUTPUT]: { description: 'Output tokens reported by the runner', unit: '{token}', kind: 'int' },
    [TOKENS_CACHE]: { description: 'Cache tokens reported by the runner', unit: '{token}', kind: 'int' },
    [COST_USD]: { description: 'Cost in US dollars reported by the runner', unit: 'USD', kind: 'double' },
};

function randomId(bytes: number): string {
    return randomBytes(bytes).toString('hex');
}

function nanos(ms: number): string {
    return (BigInt(Math.round(ms)) * 1_000_000n).toString();
}

function normalizeEndpoint(endpoint: string): string {
    return endpoint.trim().replace(/\/+$/, '');
}

function cleanString(value: string, mask?: (text: string) => string): string {
    return mask ? mask(value) : value;
}

function sanitizeAttributes(
    attributes: TelemetryAttributes | undefined,
    mask?: (text: string) => string
): TelemetryAttributes {
    const out: TelemetryAttributes = {};
    if (!attributes) return out;
    for (const [key, raw] of Object.entries(attributes)) {
        if (raw === undefined) continue;
        if (typeof raw === 'string') {
            out[key] = cleanString(raw, mask);
        } else if (typeof raw === 'number') {
            if (Number.isFinite(raw)) out[key] = raw;
        } else if (typeof raw === 'boolean') {
            out[key] = raw;
        }
    }
    return out;
}

function attributeValue(raw: TelemetryAttributeValue): AttributeValue | undefined {
    if (raw === undefined) return undefined;
    if (typeof raw === 'string') return { stringValue: raw };
    if (typeof raw === 'boolean') return { boolValue: raw };
    if (Number.isInteger(raw)) return { intValue: String(raw) };
    return { doubleValue: raw };
}

function keyValues(attributes: TelemetryAttributes): KeyValue[] {
    const out: KeyValue[] = [];
    for (const [key, raw] of Object.entries(attributes)) {
        const value = attributeValue(raw);
        if (value) out.push({ key, value });
    }
    return out;
}

function scope(serviceVersion?: string): { name: string; version?: string } {
    return serviceVersion ? { name: 'akoso', version: serviceVersion } : { name: 'akoso' };
}

function newNoopTelemetry(endpoint = ''): Telemetry {
    const noopSpan = (options: TelemetrySpanOptions): TelemetrySpanHandle => ({
        traceId: options.parent?.traceId ?? EMPTY,
        spanId: EMPTY,
        ended: false,
        setAttributes() {
            /* disabled: keep callers branch-free */
        },
        setStatus() {
            /* disabled */
        },
        end() {
            /* disabled */
        },
    });
    return {
        enabled: false,
        endpoint,
        startSpan: noopSpan,
        recordUsage() {
            /* disabled */
        },
        async flush() {
            /* disabled */
        },
        async shutdown() {
            /* disabled */
        },
    };
}

export function newTelemetry(options: TelemetryOptions): Telemetry {
    const endpoint = normalizeEndpoint(options.endpoint ?? '');
    if (!endpoint) return newNoopTelemetry(EMPTY);

    const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const log: TelemetryLog = options.logger ?? (logger as TelemetryLog);
    const clock = options.now ?? (() => Date.now());
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    const mask = options.mask;
    const serviceName = options.serviceName ?? 'akoso';
    const serviceVersion = options.serviceVersion;
    const createdMs = clock();
    const resourceAttributes: TelemetryAttributes = {
        'service.name': serviceName,
        ...(serviceVersion ? { 'service.version': serviceVersion } : {}),
        ...sanitizeAttributes(options.resourceAttributes, mask),
    };
    const resource = { attributes: keyValues(resourceAttributes) };

    const spans: SpanRecord[] = [];
    let metrics = new Map<string, MetricPoint[]>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let flushing: Promise<void> | undefined;

    function scheduleFlush(): void {
        if (timer || flushIntervalMs <= 0) return;
        timer = setTimeout(() => {
            timer = undefined;
            void flush();
        }, flushIntervalMs);
        timer.unref?.();
    }

    function clearTimer(): void {
        if (!timer) return;
        clearTimeout(timer);
        timer = undefined;
    }

    function spanPayload(record: SpanRecord): Record<string, unknown> {
        const attrs = keyValues(record.attributes);
        return {
            traceId: record.traceId,
            spanId: record.spanId,
            ...(record.parentSpanId ? { parentSpanId: record.parentSpanId } : {}),
            name: record.name,
            kind: record.kind,
            startTimeUnixNano: nanos(record.startMs),
            endTimeUnixNano: nanos(record.endMs),
            attributes: attrs,
            status: {
                code: record.status === 'ok' ? 1 : record.status === 'error' ? 2 : 0,
                ...(record.message ? { message: record.message } : {}),
            },
        };
    }

    function tracesPayload(batch: SpanRecord[]): Record<string, unknown> {
        return {
            resourceSpans: [
                {
                    resource,
                    scopeSpans: [
                        {
                            scope: scope(serviceVersion),
                            spans: batch.map(spanPayload),
                        },
                    ],
                },
            ],
        };
    }

    async function post(path: string, body: unknown): Promise<void> {
        try {
            const response = await fetchImpl(`${endpoint}${path}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!response.ok) {
                log.warn({ path, status: response.status }, 'telemetry export rejected');
            }
        } catch (error) {
            log.warn({ path, err: error instanceof Error ? error.message : String(error) }, 'telemetry export failed');
        }
    }

    async function flush(): Promise<void> {
        clearTimer();
        if (flushing) await flushing.catch(() => undefined);
        if (!spans.length && !metrics.size) return;
        const task = (async () => {
            const traceBatch = spans.splice(0);
            const metricBatch = metrics;
            metrics = new Map();
            if (traceBatch.length) await post('/v1/traces', tracesPayload(traceBatch));
            const body = metricsPayloadFrom(metricBatch);
            if (body) await post('/v1/metrics', body);
        })();
        flushing = task;
        try {
            await task;
        } finally {
            if (flushing === task) flushing = undefined;
        }
    }

    /** Build the OTLP metrics request for one drained batch. */
    function metricsPayloadFrom(batch: Map<string, MetricPoint[]>): Record<string, unknown> | undefined {
        const built: Record<string, unknown>[] = [];
        for (const [name, points] of batch) {
            if (!points.length) continue;
            const spec = METRIC_SPECS[name];
            if (!spec) continue;
            built.push({
                name,
                description: spec.description,
                unit: spec.unit,
                sum: {
                    dataPoints: points.map((point) => ({
                        attributes: keyValues(point.attributes),
                        startTimeUnixNano: nanos(createdMs),
                        timeUnixNano: nanos(point.timeMs),
                        ...(spec.kind === 'int'
                            ? { asInt: String(Math.round(point.value)) }
                            : { asDouble: point.value }),
                    })),
                    aggregationTemporality: 1,
                    isMonotonic: true,
                },
            });
        }
        if (!built.length) return undefined;
        return {
            resourceMetrics: [
                {
                    resource,
                    scopeMetrics: [{ scope: scope(serviceVersion), metrics: built }],
                },
            ],
        };
    }

    function pushMetric(name: string, point: MetricPoint): void {
        const points = metrics.get(name) ?? [];
        points.push(point);
        metrics.set(name, points);
    }

    function startSpan(spanOptions: TelemetrySpanOptions): TelemetrySpanHandle {
        const parent = spanOptions.parent?.traceId && spanOptions.parent?.spanId ? spanOptions.parent : undefined;
        const record: SpanRecord = {
            traceId: parent?.traceId ?? randomId(16),
            spanId: randomId(8),
            ...(parent ? { parentSpanId: parent.spanId } : {}),
            name: spanOptions.name,
            kind: spanOptions.kind ?? 1,
            startMs: spanOptions.startTimeMs ?? clock(),
            endMs: 0,
            attributes: sanitizeAttributes(spanOptions.attributes, mask),
            status: 'unset',
            ended: false,
        };
        const handle: TelemetrySpanHandle = {
            traceId: record.traceId,
            spanId: record.spanId,
            get ended() {
                return record.ended;
            },
            setAttributes(attributes) {
                if (record.ended) return;
                Object.assign(record.attributes, sanitizeAttributes(attributes, mask));
            },
            setStatus(status, message) {
                if (record.ended) return;
                record.status = status;
                record.message = message ? cleanString(message, mask).slice(0, 500) : undefined;
            },
            end(endTimeMs) {
                if (record.ended) return;
                record.ended = true;
                record.endMs = Math.max(record.startMs, endTimeMs ?? clock());
                spans.push(record);
                scheduleFlush();
            },
        };
        return handle;
    }

    function recordUsage(usage: TelemetryUsage, attributes?: TelemetryAttributes): void {
        const attrs = sanitizeAttributes(attributes, mask);
        if (usage.model && attrs['akoso.model'] === undefined) attrs['akoso.model'] = cleanString(usage.model, mask);
        const timeMs = clock();
        pushMetric(TOKENS_INPUT, { attributes: attrs, timeMs, value: usage.inputTokens });
        pushMetric(TOKENS_OUTPUT, { attributes: attrs, timeMs, value: usage.outputTokens });
        pushMetric(TOKENS_CACHE, { attributes: attrs, timeMs, value: usage.cacheTokens });
        pushMetric(COST_USD, { attributes: attrs, timeMs, value: usage.costUsd });
        scheduleFlush();
    }

    async function shutdown(): Promise<void> {
        clearTimer();
        await flush();
    }

    return {
        enabled: true,
        endpoint,
        startSpan,
        recordUsage,
        flush,
        shutdown,
    };
}

/** Build telemetry from global settings; an empty endpoint keeps it disabled. */
export function telemetryFromSettings(
    settings: Pick<Settings, 'telemetry'> | undefined,
    options: Omit<TelemetryOptions, 'endpoint'> = {}
): Telemetry {
    return newTelemetry({
        ...options,
        endpoint: settings?.telemetry?.otlp_endpoint ?? '',
    });
}
