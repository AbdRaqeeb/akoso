/** Live preview card on the project overview: status, Open link, controls and log tail. */

import { ExternalLink, Play, RotateCw, Square } from 'lucide-react';
import { usePreview, usePreviewAction, useProjectPermissions } from '@/lib/hooks';
import { previewOpenUrl } from '@/lib/preview';
import { Badge, Button, Skeleton } from './ui';

export function PreviewCard({ project }: { project: string }) {
    const query = usePreview(project);
    const access = useProjectPermissions(project);
    const mutate = usePreviewAction();
    const data = query.data;
    const canRun = !access.loading && access.can('run');

    if (query.isLoading) {
        return <Skeleton className='h-28' />;
    }
    if (!data) {
        return (
            <section aria-label='Live preview' className='rounded-2xl border border-line bg-surface p-5'>
                <h2 className='text-[15px] font-semibold text-ink'>Preview</h2>
                <p className='mt-2 text-sm text-bad'>
                    {query.error instanceof Error ? query.error.message : 'Could not load the preview status.'}
                </p>
            </section>
        );
    }

    const busyAction = mutate.isPending ? mutate.variables?.action : undefined;
    const openUrl = data.running && data.port ? previewOpenUrl(data, window.location.hostname) : '';
    const stopped = !data.running;
    const statusLabel = data.running ? 'Running' : data.status === 'error' ? 'Error' : 'Stopped';
    const tone = data.running ? 'done' : data.status === 'error' ? 'bad' : 'idle';

    return (
        <section aria-label='Live preview' className='rounded-2xl border border-line bg-surface p-5'>
            <div className='flex flex-wrap items-center gap-2'>
                <h2 className='text-[15px] font-semibold text-ink'>Preview</h2>
                <Badge tone={tone}>{statusLabel}</Badge>
                {data.port > 0 && <span className='tnum font-mono text-xs text-ink-3'>:{data.port}</span>}
                <div className='ml-auto flex flex-wrap items-center gap-2'>
                    {openUrl && (
                        <a
                            href={openUrl}
                            target='_blank'
                            rel='noreferrer'
                            className='inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-transparent bg-accent px-3 text-[13px] font-medium whitespace-nowrap text-accent-ink hover:brightness-110'
                        >
                            <ExternalLink className='size-3.5' />
                            Open
                        </a>
                    )}
                    {canRun && data.configured && (
                        <>
                            <Button
                                size='sm'
                                variant='primary'
                                icon={<Play className='size-3.5' />}
                                busy={busyAction === 'start'}
                                disabled={!stopped || data.external}
                                onClick={() => mutate.mutate({ project, action: 'start' })}
                            >
                                Start
                            </Button>
                            <Button
                                size='sm'
                                variant='danger'
                                icon={<Square className='size-3.5' />}
                                busy={busyAction === 'stop'}
                                disabled={!data.running || data.external}
                                onClick={() => mutate.mutate({ project, action: 'stop' })}
                            >
                                Stop
                            </Button>
                            <Button
                                size='sm'
                                variant='secondary'
                                icon={<RotateCw className='size-3.5' />}
                                busy={busyAction === 'restart'}
                                disabled={data.external}
                                onClick={() => mutate.mutate({ project, action: 'restart' })}
                            >
                                Restart
                            </Button>
                        </>
                    )}
                </div>
            </div>

            {!data.configured ? (
                <p className='mt-3 text-sm text-ink-2'>
                    Set <code className='font-mono text-[12px]'>preview.command</code> and{' '}
                    <code className='font-mono text-[12px]'>preview.port</code> in{' '}
                    <code className='font-mono text-[12px]'>.akoso/config.json</code> to run the app here.
                </p>
            ) : (
                <>
                    {data.note && <p className='mt-2 text-sm text-warn-ink'>{data.note}</p>}
                    {data.error && !data.running && <p className='mt-2 text-sm text-bad'>{data.error}</p>}
                    <div className='mt-3'>
                        <div className='mb-1.5 flex items-center gap-2'>
                            <span className='text-xs font-medium text-ink-3'>Log</span>
                            {data.command && (
                                <code className='truncate font-mono text-[11px] text-ink-3'>{data.command}</code>
                            )}
                        </div>
                        {data.log ? (
                            <pre className='max-h-64 overflow-auto rounded-xl bg-sunken p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-ink-2'>
                                {data.log}
                            </pre>
                        ) : (
                            <p className='rounded-xl bg-sunken px-3 py-2 text-xs text-ink-3'>No output yet.</p>
                        )}
                    </div>
                </>
            )}
        </section>
    );
}
