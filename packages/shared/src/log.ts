/** Structured logging (pino, JSON lines). No worker-thread transports: the
 * compiled single executable must not read transport modules at runtime. */

import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import pino, { type Logger, type LoggerOptions } from 'pino';
import pretty from 'pino-pretty';

const LOG_FILE_LIMIT = 10 * 1024 * 1024; // 10 MB
const LOG_FILE_KEEP = 3;

const errorSerializer = {
    serialize: (error: unknown) => {
        if (!(error instanceof Error)) return error;
        return { ...error, message: error.message, stack: error.stack, name: error.name };
    },
};

export interface LoggerOptions_ {
    name: string;
    level?: string;
    /** Append JSON lines here too (rotated at startup past 10 MB, keep 3). */
    file?: string;
    /** Force pretty-printed stderr (for a person watching in a terminal). */
    pretty?: boolean;
}

/** Rotate a log file in place, keeping up to 3 old copies. */
export function rotateLogFile(file: string): void {
    try {
        if (!existsSync(file)) return;
        if (statSync(file).size < LOG_FILE_LIMIT) return;
        for (let i = LOG_FILE_KEEP - 1; i >= 0; i--) {
            const from = i === 0 ? file : `${file}.${i - 1}`;
            const to = `${file}.${i}`;
            if (existsSync(from)) renameSync(from, to);
        }
    } catch {
        /* best effort: never fail to start because of a log rotation */
    }
}

export function createLogger(options: LoggerOptions_): Logger {
    const level = options.level ?? process.env.ALAKOSO_LOG_LEVEL ?? 'info';
    const prettyOn = options.pretty ?? process.env.ALAKOSO_LOG_PRETTY === '1';

    const streams: pino.StreamEntry[] = [];
    if (prettyOn) {
        streams.push({
            stream: pretty({ colorize: true, translateTime: 'UTC:yyyy-mm-dd HH:MM:ss', destination: 2, sync: true }),
        });
    } else {
        streams.push({ stream: pino.destination(2) });
    }
    if (options.file) {
        mkdirSync(dirname(options.file), { recursive: true });
        rotateLogFile(options.file);
        streams.push({ stream: pino.destination({ dest: options.file, sync: true }) });
    }

    const config: LoggerOptions = {
        name: options.name,
        level,
        redact: {
            paths: ['token', '*.token', 'authorization', 'cookie', 'password', 'secret', 'secret*'],
            censor: '[Redacted]',
        },
        serializers: { err: errorSerializer.serialize, error: errorSerializer.serialize },
    };

    return pino(config, pino.multistream(streams));
}

export const logger = createLogger({ name: 'alakoso' });
