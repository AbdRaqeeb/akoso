/** Copy-to-clipboard helpers for one-time links and API keys. */

import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from '@/lib/toast';
import { Button, Input } from './ui';

export async function copyText(value: string): Promise<boolean> {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(value);
            return true;
        }
    } catch {
        /* fall back to execCommand (for example plain http on the LAN) */
    }
    try {
        const el = document.createElement('textarea');
        el.value = value;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        const ok = document.execCommand('copy');
        el.remove();
        return ok;
    } catch {
        return false;
    }
}

export function CopyField({ value, label = 'Copy' }: { value: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <div className='flex min-w-0 items-center gap-2'>
            <Input
                readOnly
                value={value}
                aria-label={label}
                className='min-w-0 flex-1 font-mono text-xs'
                onFocus={(e) => e.currentTarget.select()}
            />
            <Button
                size='sm'
                icon={copied ? <Check className='size-3.5' /> : <Copy className='size-3.5' />}
                onClick={async () => {
                    const ok = await copyText(value);
                    if (!ok) {
                        toast('Could not copy. Select the text and copy it manually.', true);
                        return;
                    }
                    setCopied(true);
                    toast('Copied');
                    setTimeout(() => setCopied(false), 1600);
                }}
            >
                {copied ? 'Copied' : 'Copy'}
            </Button>
        </div>
    );
}
