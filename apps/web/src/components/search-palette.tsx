/**
 * Cmd-K palette (T34): debounced full-text search across issues, runs,
 * comments and agents. Global Cmd/Ctrl+K toggles it; arrows move, Enter
 * navigates, Escape closes. Full-screen sheet on phones.
 */

import { useNavigate } from '@tanstack/react-router';
import { Bot, FileSearch, History, Loader2, MessageSquare, Search, SquareKanban, X } from 'lucide-react';
import { Dialog as RDialog } from 'radix-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, cx } from '@/components/ui';
import { relativeTime } from '@/lib/format';
import { useSearch } from '@/lib/hooks';
import { flattenSearchHits, searchGroups, searchHitDestination, searchResultCount } from '@/lib/search';
import type { SearchHit, SearchKind } from '@/lib/types';

const GROUP_ICON: Record<SearchKind, typeof Search> = {
    issues: SquareKanban,
    runs: History,
    comments: MessageSquare,
    agents: Bot,
};

function useDebounced(value: string, delay = 160): string {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), delay);
        return () => clearTimeout(timer);
    }, [value, delay]);
    return debounced;
}

export function SearchPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const navigate = useNavigate();
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const debounced = useDebounced(query.trim(), 160);
    const enabled = open && debounced.length > 0;
    const search = useSearch(debounced, enabled);
    const groups = useMemo(() => searchGroups(search.data), [search.data]);
    const hits = useMemo(() => flattenSearchHits(groups), [groups]);
    const total = searchResultCount(search.data);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
                event.preventDefault();
                onOpenChange(!open);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, onOpenChange]);

    useEffect(() => {
        if (!open) return;
        setQuery('');
        setSelected(0);
        const timer = setTimeout(() => inputRef.current?.focus(), 30);
        return () => clearTimeout(timer);
    }, [open]);

    useEffect(() => {
        if (!open || total === 0) return;
        const item = listRef.current?.querySelector<HTMLElement>(`[data-hit-index="${selected}"]`);
        item?.scrollIntoView({ block: 'nearest' });
    }, [selected, open, total]);

    const go = (hit: SearchHit) => {
        const destination = searchHitDestination(hit);
        onOpenChange(false);
        if (destination.kind === 'board') {
            void navigate({
                to: '/',
                search: {
                    project: destination.project,
                    ...(destination.issue ? { issue: destination.issue } : {}),
                },
            });
            return;
        }
        void navigate({
            to: '/projects/$name',
            params: { name: destination.project },
            search: { tab: destination.tab },
        });
    };

    const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            onOpenChange(false);
            return;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (total > 0) setSelected((index) => (index + 1) % total);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            if (total > 0) setSelected((index) => (index - 1 + total) % total);
            return;
        }
        if (event.key === 'Enter') {
            const hit = hits[selected];
            if (hit) {
                event.preventDefault();
                go(hit);
            }
        }
    };

    let flatIndex = 0;

    return (
        <RDialog.Root open={open} onOpenChange={onOpenChange}>
            <RDialog.Portal>
                <RDialog.Overlay className='fixed inset-0 z-50 bg-[oklch(0.15_0.01_260/0.45)] backdrop-blur-[2px] [animation:fade-in_.18s_ease-out]' />
                <RDialog.Content
                    aria-describedby={undefined}
                    data-testid='search-palette'
                    className='fixed inset-0 z-50 flex h-dvh flex-col overflow-hidden bg-surface outline-none [animation:fade-in_.15s_ease-out] md:inset-0 md:m-auto md:h-[min(580px,78dvh)] md:w-[min(660px,calc(100vw-48px))] md:rounded-2xl md:border md:border-line md:shadow-pop'
                >
                    <RDialog.Title className='sr-only'>Search Akoso</RDialog.Title>
                    <div className='flex shrink-0 items-center gap-2 border-b border-line px-3 py-3 md:px-4'>
                        <Search className='size-4 shrink-0 text-ink-3' aria-hidden />
                        <input
                            ref={inputRef}
                            value={query}
                            onChange={(event) => {
                                setQuery(event.target.value);
                                setSelected(0);
                            }}
                            onKeyDown={onInputKeyDown}
                            placeholder='Search issues, runs, comments and agents…'
                            aria-label='Search'
                            role='combobox'
                            aria-expanded={open}
                            aria-controls='search-results'
                            aria-activedescendant={hits[selected] ? `search-hit-${selected}` : undefined}
                            autoComplete='off'
                            spellCheck={false}
                            className='h-9 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-3'
                        />
                        {search.isFetching && enabled && <Loader2 className='size-4 animate-spin text-ink-3' />}
                        <button
                            type='button'
                            onClick={() => onOpenChange(false)}
                            aria-label='Close search'
                            className='inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink md:hidden'
                        >
                            <X className='size-5' />
                        </button>
                        <kbd className='hidden rounded-md border border-line bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-ink-3 md:inline'>
                            esc
                        </kbd>
                    </div>

                    <div ref={listRef} className='min-h-0 flex-1 overflow-y-auto px-2 py-2'>
                        {!debounced && (
                            <div className='flex flex-col items-center px-4 py-10 text-center text-ink-3'>
                                <FileSearch className='mb-3 size-7' />
                                <p className='text-sm text-ink-2'>Search across your visible projects.</p>
                                <p className='mt-1 text-xs'>
                                    Issues, runs, comments and agents. Use ↑ ↓ to pick, Enter to open.
                                </p>
                            </div>
                        )}
                        {debounced && search.error && (
                            <p className='px-3 py-4 text-sm text-bad'>Search failed: {search.error.message}</p>
                        )}
                        {debounced && search.isLoading && !search.data && (
                            <p className='px-3 py-4 text-sm text-ink-3'>Searching…</p>
                        )}
                        {debounced && !search.isLoading && !search.error && total === 0 && (
                            <p className='px-3 py-6 text-center text-sm text-ink-3'>No results for “{debounced}”.</p>
                        )}
                        {enabled && total > 0 && (
                            <div id='search-results' role='listbox' aria-label='Search results'>
                                {groups.map((group) => {
                                    const Icon = GROUP_ICON[group.kind];
                                    return (
                                        <div key={group.kind} role='presentation' className='mb-2 last:mb-0'>
                                            <div
                                                role='presentation'
                                                className='flex items-center gap-2 px-2 py-1.5 text-[11px] font-semibold tracking-wide text-ink-3 uppercase'
                                            >
                                                <Icon className='size-3.5' aria-hidden />
                                                {group.label}
                                                <span className='tnum font-normal normal-case'>
                                                    {group.hits.length}
                                                </span>
                                            </div>
                                            <div role='presentation' className='space-y-0.5'>
                                                {group.hits.map((hit) => {
                                                    const index = flatIndex++;
                                                    const active = index === selected;
                                                    return (
                                                        <button
                                                            key={`${hit.kind}-${hit.id}`}
                                                            id={`search-hit-${index}`}
                                                            data-hit-index={index}
                                                            type='button'
                                                            role='option'
                                                            aria-selected={active}
                                                            onMouseEnter={() => setSelected(index)}
                                                            onClick={() => go(hit)}
                                                            className={cx(
                                                                'block w-full rounded-lg px-2.5 py-2 text-left',
                                                                active ? 'bg-accent-soft' : 'hover:bg-sunken'
                                                            )}
                                                        >
                                                            <div className='flex min-w-0 flex-wrap items-center gap-1.5'>
                                                                <span className='min-w-0 flex-1 truncate text-sm font-medium text-ink'>
                                                                    {hit.kind === 'issues'
                                                                        ? `${hit.issueKey ? `${hit.issueKey} · ` : ''}${hit.title}`
                                                                        : hit.kind === 'comments'
                                                                          ? `${hit.issueKey ? `${hit.issueKey} · ` : ''}${hit.title}`
                                                                          : hit.kind === 'agents'
                                                                            ? hit.agentName || hit.title
                                                                            : hit.title}
                                                                </span>
                                                                <Badge tone='idle' className='h-5 px-1.5 text-[11px]'>
                                                                    {hit.project}
                                                                </Badge>
                                                                {hit.kind === 'issues' && hit.status && (
                                                                    <Badge
                                                                        tone='idle'
                                                                        className='h-5 px-1.5 text-[11px]'
                                                                    >
                                                                        {hit.status}
                                                                    </Badge>
                                                                )}
                                                                {hit.kind === 'runs' && hit.status && (
                                                                    <Badge
                                                                        tone='idle'
                                                                        className='h-5 px-1.5 text-[11px]'
                                                                    >
                                                                        {hit.status}
                                                                    </Badge>
                                                                )}
                                                                {hit.kind === 'agents' && hit.role && (
                                                                    <Badge
                                                                        tone='idle'
                                                                        className='h-5 px-1.5 text-[11px]'
                                                                    >
                                                                        {hit.role}
                                                                    </Badge>
                                                                )}
                                                                {hit.timestamp && (
                                                                    <span className='shrink-0 text-[11px] text-ink-3'>
                                                                        {relativeTime(hit.timestamp)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <p className='mt-0.5 line-clamp-2 text-[12.5px] text-ink-2 [overflow-wrap:anywhere]'>
                                                                {hit.snippet}
                                                            </p>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                    <div className='hidden shrink-0 items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-ink-3 md:flex'>
                        <span>↑↓ move</span>
                        <span>↵ open</span>
                        <span>esc close</span>
                        <span className='ml-auto'>Cmd/Ctrl K toggles search</span>
                    </div>
                </RDialog.Content>
            </RDialog.Portal>
        </RDialog.Root>
    );
}

/** Keyboard shortcut label used in buttons (Mac vs other platforms). */
export function paletteShortcutLabel(): string {
    if (typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
        return '⌘K';
    }
    return 'Ctrl K';
}
