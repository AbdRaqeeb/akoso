/** Local EmailService: write the email (and links) to the logger and optionally the CLI. */

import { logger } from '@akoso/shared';
import type { EmailMessage, EmailService, LogEmailOptions } from './types';

export function newLogEmailService(options: LogEmailOptions = {}): EmailService {
    const log = options.log ?? logger;
    const print = options.print;

    async function send(message: EmailMessage): Promise<void> {
        log.info(
            {
                to: message.to,
                subject: message.subject,
                html: message.html,
                text: message.text,
            },
            `email to ${message.to}: ${message.subject}`
        );
        if (print) print(formatMessage(message));
    }

    return { send };
}

/** Readable form for the CLI: subject, recipient, then text (or stripped html). */
export function formatMessage(message: EmailMessage): string {
    const body =
        message.text.trim() ||
        message.html
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    return `${message.subject}\nTo: ${message.to}\n\n${body}`;
}
