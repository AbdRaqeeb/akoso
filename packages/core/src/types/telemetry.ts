/**
 * Telemetry contracts (T39): spans and usage metrics exported as OTLP/HTTP
 * JSON. Disabled telemetry is a cheap no-op so callers never branch on it.
 */

export type TelemetryAttributeValue = string | number | boolean | undefined;

export type TelemetryAttributes = Record<string, TelemetryAttributeValue>;

export type TelemetrySpanStatus = 'unset' | 'ok' | 'error';

export interface TelemetrySpanContext {
    traceId: string;
    spanId: string;
}

export interface TelemetrySpanOptions {
    name: string;
    attributes?: TelemetryAttributes;
    /** Continue an existing trace under this parent span. */
    parent?: TelemetrySpanContext;
    /** Start time in milliseconds since the epoch. Defaults to now. */
    startTimeMs?: number;
    /** OTLP span kind; defaults to INTERNAL (1). */
    kind?: number;
}

export interface TelemetrySpanHandle extends TelemetrySpanContext {
    readonly ended: boolean;
    setAttributes(attributes: TelemetryAttributes): void;
    setStatus(status: TelemetrySpanStatus, message?: string): void;
    end(endTimeMs?: number): void;
}

export interface TelemetryUsage {
    inputTokens: number;
    outputTokens: number;
    cacheTokens: number;
    costUsd: number;
    model?: string;
}

export interface TelemetryLog {
    debug(context: Record<string, unknown>, message: string): void;
    warn(context: Record<string, unknown>, message: string): void;
}

export interface TelemetryOptions {
    /** Base OTLP/HTTP endpoint, e.g. `http://127.0.0.1:4318`. Empty disables export. */
    endpoint: string;
    serviceName?: string;
    serviceVersion?: string;
    resourceAttributes?: TelemetryAttributes;
    /** Redact secret values from exported attribute strings. */
    mask?: (text: string) => string;
    fetchImpl?: typeof fetch;
    logger?: TelemetryLog;
    /** Per-request HTTP timeout. Default 5000 ms. */
    timeoutMs?: number;
    /** Automatic background flush interval. Default 1000 ms. */
    flushIntervalMs?: number;
    now?: () => number;
}

export interface Telemetry {
    readonly enabled: boolean;
    readonly endpoint: string;
    startSpan(options: TelemetrySpanOptions): TelemetrySpanHandle;
    /** Record token and cost metrics attributed to the given metadata. */
    recordUsage(usage: TelemetryUsage, attributes?: TelemetryAttributes): void;
    /** Send queued spans and metrics. Never throws. */
    flush(): Promise<void>;
    /** Stop background flushing and flush what is queued. */
    shutdown(): Promise<void>;
}
