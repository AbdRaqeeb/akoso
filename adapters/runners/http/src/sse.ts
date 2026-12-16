/**
 * Incremental server-sent events parser. `push()` accepts decoded text chunks
 * in any size; events fire on a blank line (or on `flush()` for a trailing
 * event). Supports comments, `event:` names and multi-line `data:` fields.
 */

export interface SseEvent {
    event?: string;
    data: string;
}

export interface SseParser {
    push(chunk: string): void;
    flush(): void;
}

export function newSseParser(onEvent: (event: SseEvent) => void): SseParser {
    let buffer = '';
    let eventName = '';
    let dataLines: string[] = [];
    let hasData = false;

    function dispatch(): void {
        if (hasData) {
            const event: SseEvent = { data: dataLines.join('\n') };
            if (eventName) event.event = eventName;
            onEvent(event);
        }
        eventName = '';
        dataLines = [];
        hasData = false;
    }

    function processLine(raw: string): void {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (line === '') {
            dispatch();
            return;
        }
        if (line.startsWith(':')) return;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') {
            eventName = value;
        } else if (field === 'data') {
            dataLines.push(value);
            hasData = true;
        }
    }

    return {
        push(chunk: string): void {
            buffer += chunk;
            let index = buffer.indexOf('\n');
            while (index !== -1) {
                const line = buffer.slice(0, index);
                buffer = buffer.slice(index + 1);
                processLine(line);
                index = buffer.indexOf('\n');
            }
        },
        flush(): void {
            if (buffer) {
                processLine(buffer);
                buffer = '';
            }
            dispatch();
        },
    };
}

/** Parse a complete SSE text (tests and non-streaming bodies). */
export function parseSseText(text: string): SseEvent[] {
    const events: SseEvent[] = [];
    const parser = newSseParser((event) => events.push(event));
    parser.push(text);
    parser.flush();
    return events;
}
