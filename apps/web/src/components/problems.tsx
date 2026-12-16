import { ArrowRight } from 'lucide-react';
import { useProjectPermissions, useRunAction } from '@/lib/hooks';
import type { Problem, RunAction } from '@/lib/types';
import { Badge, Button } from './ui';

const ACTION_LABEL: Record<RunAction, string> = {
    run: 'Run',
    resume: 'Resume',
    verify: 'Re-verify',
    merge: 'Merge',
    clean: 'Clean',
};

const KIND_TONE: Record<Problem['kind'], 'bad' | 'wait'> = {
    blocked: 'wait',
    'needs-human': 'wait',
    failed: 'bad',
};

export function ProblemCard({ problem }: { problem: Problem }) {
    const action = useRunAction();
    const access = useProjectPermissions(problem.project);
    const canRun = access.can('run');
    const go = (kind: RunAction) => action.mutate({ project: problem.project, key: problem.task, action: kind });
    return (
        <article className='border-b border-line px-5 py-4 last:border-b-0'>
            <div className='flex flex-wrap items-center gap-2'>
                <Badge tone={KIND_TONE[problem.kind]}>{problem.kind === 'blocked' ? 'Blocked' : problem.kind}</Badge>
                <span className='font-mono text-[12.5px] text-ink-2'>
                    {problem.project} · {problem.task}
                </span>
            </div>
            <p className='mt-1.5 text-[15px] leading-snug font-semibold text-ink'>{problem.headline}</p>
            <p className='mt-1 max-w-[72ch] text-sm text-ink-2'>{problem.summary}</p>
            <div className='mt-2.5 flex flex-wrap items-center gap-2'>
                {canRun &&
                    problem.actions.slice(0, 3).map((a) => (
                        <Button
                            key={a}
                            size='sm'
                            variant={a === 'merge' ? 'primary' : a === 'clean' ? 'danger' : 'secondary'}
                            busy={action.isPending && action.variables?.action === a}
                            onClick={() => go(a)}
                        >
                            {ACTION_LABEL[a]}
                        </Button>
                    ))}
                <a
                    href={`/?project=${encodeURIComponent(problem.project)}&issue=${encodeURIComponent(problem.task)}`}
                    className='inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[13px] text-accent hover:underline'
                >
                    Open <ArrowRight className='size-3.5' />
                </a>
            </div>
        </article>
    );
}
