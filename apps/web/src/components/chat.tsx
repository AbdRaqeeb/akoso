/** Project chat: transcript with markdown and collapsed tool calls, plus a phone-friendly composer. */

import { Bot, Loader2, MessageSquare, Plus, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import { clockTime, relativeTime } from '@/lib/format';
import { useChat, useProjectPermissions, useResetChat, useSendChat } from '@/lib/hooks';
import { money } from '@/lib/run-view';
import type { ChatMessage, RunEvent } from '@/lib/types';
import { Markdown } from './markdown';
import { Badge, Button, cx, Empty, IconButton, Skeleton, Textarea } from './ui';

function toolName(event: RunEvent): string {
    const detail = event.detail as { tool?: unknown } | undefined;
    return typeof detail?.tool === 'string' && detail.tool ? detail.tool : 'tool';
}

function ToolCalls({ events }: { events: RunEvent[] }) {
    const tools = events.filter((event) => event.kind === 'tool');
    if (!tools.length) return null;
    const seen = new Map<string, number>();
    const keyed = tools.map((event) => {
        const base = `${event.ts}-${toolName(event)}-${event.text}`;
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        return { event, key: `${base}-${count}` };
    });
    return (
        <details className='mt-3 rounded-xl border border-line bg-bg'>
            <summary className='cursor-pointer list-none px-3 py-2 text-[13px] font-medium text-ink-2 select-none'>
                Tool calls ({tools.length})
            </summary>
            <ol className='space-y-1.5 border-t border-line px-3 py-2 text-[12.5px]'>
                {keyed.map(({ event, key }) => (
                    <li key={key} className='min-w-0'>
                        <span className='font-mono font-medium text-ink-2'>{toolName(event)}</span>
                        <span className='ml-2 text-ink-3 [overflow-wrap:anywhere]'>{event.text}</span>
                    </li>
                ))}
            </ol>
        </details>
    );
}

function UserMessage({ message }: { message: ChatMessage }) {
    return (
        <div className='flex justify-end'>
            <div className='max-w-[88%] rounded-2xl rounded-br-md border border-line bg-accent-soft px-3.5 py-2.5 md:max-w-[75%]'>
                <div className='mb-1 flex items-baseline gap-2 text-[11.5px] text-ink-3'>
                    <span className='font-medium text-ink-2'>{message.author || 'You'}</span>
                    <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>
                        {clockTime(message.createdAt)}
                    </time>
                </div>
                <Markdown text={message.text} />
            </div>
        </div>
    );
}

function AssistantMessage({ message, project }: { message: ChatMessage; project: string }) {
    const running = message.status === 'running';
    const tools = message.events.filter((event) => event.kind === 'tool').length;
    const cost = message.costUsd > 0 ? money(message.costUsd) : '';
    const tokens = message.inputTokens + message.outputTokens;
    const meta = [message.runner || project, message.model || '', cost, tokens > 0 ? `${tokens} tokens` : ''].filter(
        Boolean
    );
    return (
        <div className='flex gap-2.5'>
            <span
                aria-hidden
                className='mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-sunken text-ink-2'
            >
                {running ? <Loader2 className='size-3.5 animate-spin' /> : <Bot className='size-4' />}
            </span>
            <div className='min-w-0 flex-1'>
                <div className='mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11.5px] text-ink-3'>
                    <span className='font-medium text-ink-2'>Assistant</span>
                    <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>
                        {relativeTime(message.createdAt)}
                    </time>
                    {meta.length > 0 && <span>{meta.join(' · ')}</span>}
                </div>
                <div className='rounded-2xl rounded-tl-md border border-line bg-surface px-3.5 py-2.5'>
                    {message.text ? (
                        <Markdown text={message.text} />
                    ) : running ? (
                        <p className='flex items-center gap-2 text-[13px] text-ink-3'>
                            <Loader2 className='size-3.5 animate-spin' /> Thinking…
                            {tools > 0 ? ` · ${tools} tool call${tools === 1 ? '' : 's'}` : ''}
                        </p>
                    ) : null}
                    <ToolCalls events={message.events} />
                    {(message.status === 'failed' || message.status === 'stopped') && message.error && (
                        <p className='mt-2 rounded-lg border border-line bg-bad-soft px-2.5 py-1.5 text-[12.5px] text-bad [overflow-wrap:anywhere]'>
                            {message.error}
                        </p>
                    )}
                </div>
            </div>
        </div>
    );
}

function SystemMessage({ message }: { message: ChatMessage }) {
    return (
        <p className='rounded-xl border border-line bg-sunken px-3 py-2 text-center text-[12.5px] text-ink-3'>
            {message.text}
        </p>
    );
}

export function ChatPage({ project }: { project: string }) {
    const access = useProjectPermissions(project);
    const chat = useChat(project);
    const send = useSendChat(project);
    const reset = useResetChat(project);
    const [draft, setDraft] = useState('');
    const composer = useRef<HTMLTextAreaElement>(null);
    const data = chat.data;
    const running = data?.status === 'running' || Boolean(data?.messages.some((m) => m.status === 'running'));
    const canChat = access.can('comment');
    const canSend = canChat && !running && draft.trim().length > 0 && !send.isPending;

    function submit() {
        const text = draft.trim();
        if (!text || !canChat || running || send.isPending) return;
        send.mutate(text, {
            onSuccess: () => {
                setDraft('');
                composer.current?.focus();
            },
        });
    }

    return (
        <div className='mx-auto flex w-full max-w-3xl flex-col'>
            <div className='flex flex-wrap items-center gap-2 px-4 pt-4 md:px-6'>
                <h2 className='text-[15px] font-semibold text-ink'>Project chat</h2>
                {data && (
                    <Badge tone={running ? 'live' : data.status === 'failed' ? 'bad' : 'idle'}>
                        {running ? 'Thinking' : data.status === 'failed' ? 'Last turn failed' : 'Idle'}
                    </Badge>
                )}
                {data && (
                    <span className='truncate text-xs text-ink-3'>
                        {data.runner}
                        {data.model ? ` · ${data.model}` : ''} · main checkout
                    </span>
                )}
                <Button
                    size='sm'
                    variant='ghost'
                    icon={<Plus className='size-3.5' />}
                    className='ml-auto'
                    disabled={!canChat || running || reset.isPending || !data?.messages.length}
                    busy={reset.isPending}
                    onClick={() => reset.mutate()}
                >
                    New chat
                </Button>
            </div>

            <div className='min-h-[45dvh] space-y-5 px-4 py-4 md:px-6'>
                {chat.isLoading && <Skeleton className='h-48' />}
                {chat.error && !data && (
                    <p className='rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-bad'>
                        {chat.error.message}
                    </p>
                )}
                {data && data.messages.length === 0 && (
                    <Empty icon={<MessageSquare className='size-7' />} title='Ask about this project'>
                        The chat agent runs in the main checkout with read-only instructions unless you tell it
                        otherwise. It can read files, search and run read-only commands.
                    </Empty>
                )}
                {(data?.messages ?? []).map((message) =>
                    message.role === 'user' ? (
                        <UserMessage key={message.id} message={message} />
                    ) : message.role === 'system' ? (
                        <SystemMessage key={message.id} message={message} />
                    ) : (
                        <AssistantMessage key={message.id} message={message} project={project} />
                    )
                )}
            </div>

            {data && !canChat ? (
                <div className='sticky bottom-[calc(60px+env(safe-area-inset-bottom))] z-20 border-t border-line bg-bg/95 px-4 py-3 text-sm text-ink-2 backdrop-blur md:bottom-0 md:px-6'>
                    You can read this chat, but only members and owners can send messages.
                </div>
            ) : (
                <form
                    className='sticky bottom-[calc(60px+env(safe-area-inset-bottom))] z-20 border-t border-line bg-bg/95 px-4 py-3 backdrop-blur md:bottom-0 md:px-6'
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <div className='flex items-end gap-2'>
                        <Textarea
                            ref={composer}
                            rows={2}
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                                    event.preventDefault();
                                    submit();
                                }
                            }}
                            placeholder={running ? 'The agent is thinking…' : 'Ask about this project…'}
                            aria-label='Message'
                            disabled={!canChat}
                            className='max-h-40 min-h-11 flex-1 resize-none'
                        />
                        <IconButton
                            type='submit'
                            label='Send'
                            disabled={!canSend}
                            className={cx(
                                'size-11 shrink-0 bg-accent text-accent-ink hover:bg-accent hover:text-accent-ink',
                                !canSend && 'opacity-50'
                            )}
                        >
                            {send.isPending ? <Loader2 className='size-4 animate-spin' /> : <Send className='size-4' />}
                        </IconButton>
                    </div>
                    <p className='mt-1.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-3'>
                        <span className='hidden sm:inline'>Cmd/Ctrl+Enter to send</span>
                        <span className='sm:hidden'>Runs read-only in the main checkout</span>
                        {running && <span className='text-live'>Waiting for the assistant…</span>}
                    </p>
                </form>
            )}
        </div>
    );
}
