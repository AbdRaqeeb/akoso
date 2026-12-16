/** HMAC-SHA256 signatures for routine webhooks (`X-Akoso-Signature: sha256=<hex>`). */

import { createHmac, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_SIGNATURE_HEADER = 'x-akoso-signature';
export const GITHUB_SIGNATURE_HEADER = 'x-hub-signature-256';

export function signWebhookBody(secret: string, body: string | Uint8Array): string {
    const digest = createHmac('sha256', secret).update(body).digest('hex');
    return `sha256=${digest}`;
}

/**
 * Check a webhook signature header against the raw request body. Accepts
 * `sha256=<hex>` or a bare 64-character hex digest, compared in constant time.
 */
export function verifyWebhookSignature(
    secret: string,
    body: string | Uint8Array,
    header: string | undefined | null
): boolean {
    if (!secret || !header) return false;
    let given = header.trim();
    if (given.toLowerCase().startsWith('sha256=')) given = given.slice(7).trim();
    else if (/^[a-z0-9-]+=/i.test(given)) return false;
    if (!/^[0-9a-f]{64}$/i.test(given)) return false;
    const expected = createHmac('sha256', secret).update(body).digest();
    const actual = Buffer.from(given, 'hex');
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(expected, actual);
}
