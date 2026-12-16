import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { newTelemetry, type TelemetryLog, telemetryFromSettings } from '../src';

interface Captured {
    path: string;
    contentType: string | null;
    body: Record<string, unknown>;
}

let server: ReturnType<typeof Bun.serve>;
let captured: Captured[];
let base: string;

function quietLogger(): { log: TelemetryLog; warnings: { context: Record<string, unknown>; message: string }[] } {
    const warnings: { context: Record<string, unknown>; message: string }[] = [];
    return {
        warnings,
        log: {
            debug() {},
            warn(context, message) {
                warnings.push({ context, message });
            },
        },
    };
}

function attrsOf(attributes: { key: string; value: Record<string, unknown> }[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const { key, value } of attributes) {
        out[key] =
            value.stringValue ??
            value.boolValue ??
            value.doubleValue ??
            (value.intValue !== undefined ? Number(value.intValue) : undefined);
    }
    return out;
}

function spansFrom(requests: Captured[]): Record<string, unknown>[] {
    return requests
        .filter((r) => r.path === '/v1/traces')
        .flatMap((r) => (r.body.resourceSpans as { scopeSpans: { spans: Record<string, unknown>[] }[] }[]) ?? [])
        .flatMap((rs) => rs.scopeSpans ?? [])
        .flatMap((ss) => ss.spans ?? []);
}

function metricsFrom(requests: Captured[]): Record<string, unknown>[] {
    return requests
        .filter((r) => r.path === '/v1/metrics')
        .flatMap((r) => (r.body.resourceMetrics as { scopeMetrics: { metrics: Record<string, unknown>[] }[] }[]) ?? [])
        .flatMap((rm) => rm.scopeMetrics ?? [])
        .flatMap((sm) => sm.metrics ?? []);
}

beforeEach(() => {
    captured = [];
    server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(request) {
            const url = new URL(request.url);
            return request
                .json()
                .then((body) => {
                    captured.push({
                        path: url.pathname,
                        contentType: request.headers.get('content-type'),
                        body: body as Record<string, unknown>,
                    });
                    return Response.json({});
                })
                .catch(() => new Response('bad', { status: 400 }));
        },
    });
    base = `http://127.0.0.1:${server.port}`;
});

afterEach(() => {
    server.stop(true);
});

describe('OTLP HTTP JSON exporter', () => {
    test('an empty endpoint is disabled: spans and metrics stay local and no request is made', async () => {
        let calls = 0;
        const telemetry = newTelemetry({
            endpoint: '   ',
            fetchImpl: (async () => {
                calls++;
                return Response.json({});
            }) as unknown as typeof fetch,
        });
        expect(telemetry.enabled).toBe(false);
        expect(telemetryFromSettings({ telemetry: { otlp_endpoint: '' } }).enabled).toBe(false);
        const span = telemetry.startSpan({ name: 'akoso.run', attributes: { 'akoso.project': 'p' } });
        span.setAttributes({ 'akoso.run.state': 'passed' });
        span.setStatus('ok');
        span.end();
        telemetry.recordUsage({ inputTokens: 10, outputTokens: 2, cacheTokens: 0, costUsd: 0.01 });
        await telemetry.flush();
        await telemetry.shutdown();
        expect(calls).toBe(0);
        expect(telemetryFromSettings({ telemetry: { otlp_endpoint: base } }).enabled).toBe(true);
    });

    test('exports OTLP JSON traces with resource, parent-child lineage, attributes, timestamps and status', async () => {
        let now = 1_700_000_000_000;
        const { log } = quietLogger();
        const telemetry = newTelemetry({
            endpoint: `${base}/`,
            serviceVersion: '1.2.3',
            resourceAttributes: { 'deployment.environment': 'test' },
            logger: log,
            now: () => now,
        });
        const rootSpan = telemetry.startSpan({
            name: 'akoso.run',
            attributes: {
                'akoso.project': 'app',
                'akoso.task': 'T-1',
                'akoso.run.id': 7,
                'akoso.resume': true,
            },
        });
        now += 5;
        const child = telemetry.startSpan({
            name: 'akoso.session',
            parent: rootSpan,
            attributes: { 'akoso.agent.role': 'builder', 'akoso.round': 1 },
        });
        now += 20;
        child.setAttributes({ 'akoso.outcome': 'error', 'akoso.exit_code': 2 });
        child.setStatus('error', 'boom');
        child.end(now);
        now += 30;
        rootSpan.setAttributes({ 'akoso.run.state': 'failed' });
        rootSpan.setStatus('ok');
        rootSpan.end(now);
        await telemetry.flush();

        const traceRequests = captured.filter((r) => r.path === '/v1/traces');
        expect(traceRequests).toHaveLength(1);
        expect(traceRequests[0]?.contentType).toContain('application/json');
        const body = traceRequests[0]?.body as {
            resourceSpans: {
                resource: { attributes: { key: string; value: Record<string, unknown> }[] };
                scopeSpans: { scope: { name: string; version?: string }; spans: Record<string, unknown>[] }[];
            }[];
        };
        const resourceSpans = body.resourceSpans[0];
        expect(attrsOf(resourceSpans?.resource.attributes ?? [])).toEqual({
            'service.name': 'akoso',
            'service.version': '1.2.3',
            'deployment.environment': 'test',
        });
        expect(resourceSpans?.scopeSpans[0]?.scope).toEqual({ name: 'akoso', version: '1.2.3' });
        const spans = resourceSpans?.scopeSpans[0]?.spans ?? [];
        expect(spans).toHaveLength(2);
        const allSpans = spans as {
            traceId: string;
            spanId: string;
            parentSpanId?: string;
            name: string;
            kind: number;
            startTimeUnixNano: string;
            endTimeUnixNano: string;
            attributes: { key: string; value: Record<string, unknown> }[];
            status: { code: number; message?: string };
        }[];
        const rootOut = allSpans.find((span) => span.name === 'akoso.run');
        const childOut = allSpans.find((span) => span.name === 'akoso.session');
        expect(rootOut?.traceId).toMatch(/^[0-9a-f]{32}$/);
        expect(rootOut?.spanId).toMatch(/^[0-9a-f]{16}$/);
        expect(rootOut?.name).toBe('akoso.run');
        expect(rootOut?.kind).toBe(1);
        expect(rootOut?.parentSpanId).toBeUndefined();
        expect(childOut?.traceId).toBe(rootOut?.traceId);
        expect(childOut?.spanId).not.toBe(rootOut?.spanId);
        expect(childOut?.parentSpanId).toBe(rootOut?.spanId);
        expect(childOut?.name).toBe('akoso.session');
        expect(attrsOf(rootOut?.attributes ?? [])).toEqual({
            'akoso.project': 'app',
            'akoso.task': 'T-1',
            'akoso.run.id': 7,
            'akoso.resume': true,
            'akoso.run.state': 'failed',
        });
        expect(attrsOf(childOut?.attributes ?? [])).toEqual({
            'akoso.agent.role': 'builder',
            'akoso.round': 1,
            'akoso.outcome': 'error',
            'akoso.exit_code': 2,
        });
        expect(rootOut?.status).toEqual({ code: 1 });
        expect(childOut?.status).toEqual({ code: 2, message: 'boom' });
        expect(BigInt(childOut?.startTimeUnixNano ?? '0')).toBeGreaterThan(BigInt(rootOut?.startTimeUnixNano ?? '0'));
        expect(BigInt(childOut?.endTimeUnixNano ?? '0')).toBeGreaterThan(BigInt(childOut?.startTimeUnixNano ?? '0'));
        expect(BigInt(rootOut?.endTimeUnixNano ?? '0')).toBeGreaterThan(BigInt(childOut?.endTimeUnixNano ?? '0'));
    });

    test('exports token and cost metrics with metadata attributes', async () => {
        const telemetry = newTelemetry({ endpoint: base, serviceVersion: '1.0.0', logger: quietLogger().log });
        telemetry.recordUsage(
            { inputTokens: 120, outputTokens: 45, cacheTokens: 9, costUsd: 0.031, model: 'm-1' },
            {
                'akoso.project': 'app',
                'akoso.task': 'M1.1',
                'akoso.run.id': 3,
                'akoso.agent.role': 'builder',
                'akoso.agent.name': 'builder',
                'akoso.runner': 'fake',
            }
        );
        await telemetry.flush();
        const requests = captured.filter((r) => r.path === '/v1/metrics');
        expect(requests).toHaveLength(1);
        const body = requests[0]?.body as {
            resourceMetrics: {
                resource: { attributes: { key: string; value: Record<string, unknown> }[] };
                scopeMetrics: {
                    scope: { name: string; version?: string };
                    metrics: {
                        name: string;
                        unit: string;
                        sum: {
                            dataPoints: {
                                attributes: { key: string; value: Record<string, unknown> }[];
                                startTimeUnixNano: string;
                                timeUnixNano: string;
                                asInt?: string;
                                asDouble?: number;
                            }[];
                            aggregationTemporality: number;
                            isMonotonic: boolean;
                        };
                    }[];
                }[];
            }[];
        };
        expect(attrsOf(body.resourceMetrics[0]?.resource.attributes ?? [])).toEqual({
            'service.name': 'akoso',
            'service.version': '1.0.0',
        });
        expect(body.resourceMetrics[0]?.scopeMetrics[0]?.scope).toEqual({ name: 'akoso', version: '1.0.0' });
        const metrics = metricsFrom(captured) as {
            name: string;
            unit: string;
            sum: {
                dataPoints: {
                    attributes: { key: string; value: Record<string, unknown> }[];
                    asInt?: string;
                    asDouble?: number;
                    startTimeUnixNano: string;
                    timeUnixNano: string;
                }[];
                aggregationTemporality: number;
                isMonotonic: boolean;
            };
        }[];
        const byName = Object.fromEntries(metrics.map((m) => [m.name, m]));
        expect(Object.keys(byName).sort()).toEqual([
            'akoso.cost.usd',
            'akoso.tokens.cache',
            'akoso.tokens.input',
            'akoso.tokens.output',
        ]);
        expect(byName['akoso.tokens.input']?.sum.dataPoints[0]?.asInt).toBe('120');
        expect(byName['akoso.tokens.output']?.sum.dataPoints[0]?.asInt).toBe('45');
        expect(byName['akoso.tokens.cache']?.sum.dataPoints[0]?.asInt).toBe('9');
        expect(byName['akoso.cost.usd']?.sum.dataPoints[0]?.asDouble).toBeCloseTo(0.031);
        expect(byName['akoso.tokens.input']?.unit).toBe('{token}');
        expect(byName['akoso.cost.usd']?.unit).toBe('USD');
        for (const metric of metrics) {
            expect(metric.sum.aggregationTemporality).toBe(1);
            expect(metric.sum.isMonotonic).toBe(true);
            const point = metric.sum.dataPoints[0];
            expect(attrsOf(point?.attributes ?? [])).toEqual({
                'akoso.project': 'app',
                'akoso.task': 'M1.1',
                'akoso.run.id': 3,
                'akoso.agent.role': 'builder',
                'akoso.agent.name': 'builder',
                'akoso.runner': 'fake',
                'akoso.model': 'm-1',
            });
            expect(point?.startTimeUnixNano).toMatch(/^\d+$/);
            expect(point?.timeUnixNano).toMatch(/^\d+$/);
        }
        // A second flush with nothing queued does not post again.
        await telemetry.flush();
        expect(captured.filter((r) => r.path === '/v1/metrics')).toHaveLength(1);
    });

    test('masks secret values in attributes and status messages before export', async () => {
        const SECRET = 's3cr3t-value-xyz';
        const telemetry = newTelemetry({
            endpoint: `${base}/`,
            mask: (text) => text.replaceAll(SECRET, '***'),
            logger: quietLogger().log,
        });
        const span = telemetry.startSpan({
            name: 'akoso.run',
            attributes: { 'akoso.project': 'app', 'akoso.debug': `token ${SECRET}`, 'akoso.ok': true },
        });
        span.setAttributes({ 'akoso.session': `header ${SECRET}` });
        span.setStatus('error', `failed with ${SECRET}`);
        span.end();
        telemetry.recordUsage(
            { inputTokens: 1, outputTokens: 1, cacheTokens: 0, costUsd: 0, model: `model-${SECRET}` },
            { 'akoso.project': `proj-${SECRET}` }
        );
        await telemetry.flush();
        expect(captured).toHaveLength(2);
        const payload = JSON.stringify(captured);
        expect(payload).not.toContain(SECRET);
        expect(payload).toContain('***');
        expect(payload).toContain('header ***');
    });

    test('collector errors and timeouts are logged and never thrown; queued data is cleared', async () => {
        const { log, warnings } = quietLogger();
        const failing = newTelemetry({
            endpoint: base,
            logger: log,
            fetchImpl: (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch,
        });
        failing.startSpan({ name: 'akoso.run' }).end();
        failing.recordUsage({ inputTokens: 1, outputTokens: 0, cacheTokens: 0, costUsd: 0 });
        await failing.flush();
        expect(warnings.length).toBe(2);
        expect(warnings.every((w) => w.message.includes('telemetry export'))).toBe(true);

        let attempts = 0;
        const timingOut = newTelemetry({
            endpoint: base,
            logger: log,
            timeoutMs: 10,
            fetchImpl: ((_url: string, init?: RequestInit) => {
                attempts++;
                return new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new Error('timed out')));
                });
            }) as unknown as typeof fetch,
        });
        timingOut.startSpan({ name: 'akoso.run' }).end();
        await timingOut.flush();
        expect(attempts).toBe(1);
        expect(warnings.length).toBe(3);
        expect(warnings.at(-1)?.message).toBe('telemetry export failed');
        await timingOut.flush();
        expect(attempts).toBe(1);

        // shutdown flushes pending data without throwing
        const ok = newTelemetry({ endpoint: base, logger: log });
        ok.startSpan({ name: 'akoso.run' }).end();
        await ok.shutdown();
        expect(spansFrom(captured)).toHaveLength(1);
    });
});
