/** Approvals page (T34): pending and recently decided approvals with decision controls. */

import { ApprovalsSection } from '@/components/approvals';
import { useApprovals } from '@/lib/hooks';

export function ApprovalsPage() {
    const pending = useApprovals('pending');
    const count = pending.data?.length ?? 0;
    return (
        <div className='mx-auto w-full max-w-3xl px-4 py-6 md:px-6 md:py-8'>
            <header className='mb-5'>
                <h1 className='text-[26px] font-semibold tracking-[-0.02em] text-ink'>Approvals</h1>
                <p className='mt-1 text-sm text-ink-2'>
                    {count > 0
                        ? `${count} pending. Plans, new agents, merges and budget overrides wait here.`
                        : 'Plans, new agents, merges and budget overrides land here for a decision.'}
                </p>
            </header>
            <ApprovalsSection />
        </div>
    );
}
