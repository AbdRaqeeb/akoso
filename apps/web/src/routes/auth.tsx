/** Public auth pages: sign in, first-run setup, invite accept and password reset. */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { Button, Field, Input, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { useSetupStatus } from '@/lib/hooks';
import { safeNext } from '@/lib/permissions';
import { toast } from '@/lib/toast';
import type { InviteInfo, ResetInfo } from '@/lib/types';

function AuthMark() {
    return (
        <svg viewBox='0 0 32 32' className='size-7 shrink-0' aria-hidden>
            <rect width='32' height='32' rx='8' className='fill-ink' />
            <path
                d='M8 22V10M13 22V10M18 22V14M23 22V18'
                className='stroke-bg'
                strokeWidth='2.4'
                strokeLinecap='round'
            />
        </svg>
    );
}

export function LoadingScreen({ label = 'Loading…' }: { label?: string }) {
    return (
        <div className='grid min-h-dvh place-items-center bg-bg px-4 text-sm text-ink-3' role='status'>
            {label}
        </div>
    );
}

function AuthShell({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
    return (
        <div className='flex min-h-dvh flex-col items-center justify-center bg-bg px-4 py-10'>
            <div className='w-full max-w-sm'>
                <div className='mb-5 flex items-center gap-2.5'>
                    <AuthMark />
                    <span className='text-[17px] font-semibold tracking-[-0.01em] text-ink'>Akoso</span>
                </div>
                <div className='rounded-2xl border border-line bg-surface p-5 shadow-pop'>
                    <h1 className='text-[22px] font-semibold tracking-[-0.02em] text-ink'>{title}</h1>
                    {subtitle && <p className='mt-1 mb-5 text-sm text-ink-2'>{subtitle}</p>}
                    {!subtitle && <div className='mb-5' />}
                    {children}
                </div>
            </div>
        </div>
    );
}

function FormError({ message }: { message: string }) {
    if (!message) return null;
    return (
        <p
            role='alert'
            className='rounded-lg border border-line bg-bad-soft px-3 py-2 text-[13px] text-bad [overflow-wrap:anywhere]'
        >
            {message}
        </p>
    );
}

function Provenance({ children }: { children: ReactNode }) {
    return <p className='mt-4 text-center text-[13px] text-ink-3'>{children}</p>;
}

export function LoginPage() {
    const search = useSearch({ strict: false }) as { next?: string; error?: string };
    const navigate = useNavigate();
    const client = useQueryClient();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState(
        search.error === 'old-token' ? 'The old access token no longer works. Sign in with email and password.' : ''
    );
    const [busy, setBusy] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!email.trim() || !password) {
            setError('Email and password are required.');
            return;
        }
        setBusy(true);
        setError('');
        try {
            await api.signIn(email.trim(), password);
            client.clear();
            const next = safeNext(search.next);
            if (next === '/') void navigate({ to: '/', replace: true });
            else window.location.assign(next);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not sign in.');
            setBusy(false);
        }
    };

    return (
        <AuthShell title='Sign in' subtitle='Use your Akoso email and password.'>
            <form className='space-y-4' onSubmit={submit}>
                <FormError message={error} />
                <Field label='Email'>
                    <Input
                        type='email'
                        autoComplete='email'
                        autoFocus
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                </Field>
                <Field label='Password'>
                    <Input
                        type='password'
                        autoComplete='current-password'
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </Field>
                <Button type='submit' variant='primary' busy={busy} className='w-full'>
                    Sign in
                </Button>
            </form>
            <Provenance>
                First time? Open the address printed by <code className='font-mono text-xs'>akoso ui</code>.
            </Provenance>
        </AuthShell>
    );
}

export function SetupPage() {
    const search = useSearch({ strict: false }) as { next?: string };
    const navigate = useNavigate();
    const client = useQueryClient();
    const setup = useSetupStatus();
    const codeRequired = Boolean(setup.data?.codeRequired);
    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [code, setCode] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim() || !email.trim() || password.length < 8) {
            setError('Name, email and a password of at least 8 characters are required.');
            return;
        }
        if (codeRequired && !code.trim()) {
            setError('Enter the one-time setup code printed by akoso ui.');
            return;
        }
        setBusy(true);
        setError('');
        try {
            await api.setup({
                name: name.trim(),
                email: email.trim(),
                password,
                code: codeRequired ? code.trim() : undefined,
            });
            try {
                await api.signIn(email.trim(), password);
            } catch {
                /* setup succeeded; sign in on the login page if the cookie was not set */
            }
            client.clear();
            const next = safeNext(search.next);
            if (next === '/') void navigate({ to: '/', replace: true });
            else window.location.assign(next);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Setup failed.');
            setBusy(false);
        }
    };

    return (
        <AuthShell
            title='Set up Akoso'
            subtitle='Create the first account. It becomes the instance admin and can invite everyone else.'
        >
            <form className='space-y-4' onSubmit={submit}>
                <FormError message={error} />
                <Field label='Name'>
                    <Input
                        autoComplete='name'
                        autoFocus
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                    />
                </Field>
                <Field label='Email'>
                    <Input
                        type='email'
                        autoComplete='email'
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                    />
                </Field>
                <Field label='Password' hint='At least 8 characters.'>
                    <Input
                        type='password'
                        autoComplete='new-password'
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </Field>
                {codeRequired && (
                    <Field label='Setup code' hint='Printed once in the terminal running akoso ui, or in its log.'>
                        <Input
                            value={code}
                            onChange={(e) => setCode(e.target.value)}
                            autoComplete='off'
                            spellCheck={false}
                            required
                        />
                    </Field>
                )}
                <Button type='submit' variant='primary' busy={busy} className='w-full'>
                    Create admin account
                </Button>
            </form>
        </AuthShell>
    );
}

export function InvitePage() {
    const { token } = useParams({ strict: false }) as { token: string };
    const query = useQuery({
        queryKey: ['invite', token],
        queryFn: () => api.inviteInfo(token),
        retry: false,
    });

    if (query.isLoading) {
        return (
            <AuthShell title='Accept invite'>
                <div className='space-y-3'>
                    <Skeleton className='h-9' />
                    <Skeleton className='h-9' />
                    <Skeleton className='h-10' />
                </div>
            </AuthShell>
        );
    }
    if (!query.data) {
        const invalid = query.error instanceof ApiError && query.error.status === 404;
        return (
            <AuthShell title='Invite link'>
                <FormError
                    message={
                        invalid
                            ? 'This invite link is invalid or has expired. Ask an admin for a new one.'
                            : (query.error?.message ?? 'Could not load this invite.')
                    }
                />
                <Provenance>
                    <Link to='/login' className='font-medium text-accent hover:underline'>
                        Go to sign in
                    </Link>
                </Provenance>
            </AuthShell>
        );
    }
    return <InviteForm token={token} info={query.data} />;
}

function InviteForm({ token, info }: { token: string; info: InviteInfo }) {
    const navigate = useNavigate();
    const client = useQueryClient();
    const [name, setName] = useState(info.name ?? '');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (password.length < 8) {
            setError('Password must be at least 8 characters.');
            return;
        }
        setBusy(true);
        setError('');
        try {
            await api.acceptInvite(token, { password, name: name.trim() || undefined });
            try {
                await api.signIn(info.email, password);
            } catch {
                client.clear();
                toast('Account created. Sign in to continue.');
                void navigate({ to: '/login', replace: true });
                return;
            }
            client.clear();
            toast('Welcome to Akoso');
            void navigate({ to: '/', replace: true });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not accept this invite.');
            setBusy(false);
        }
    };

    return (
        <AuthShell title='Join Akoso' subtitle={`You were invited as ${info.email}. Set your name and password.`}>
            <form className='space-y-4' onSubmit={submit}>
                <FormError message={error} />
                <Field label='Email'>
                    <Input value={info.email} readOnly disabled />
                </Field>
                <Field label='Name'>
                    <Input autoComplete='name' autoFocus value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
                <Field label='Password' hint='At least 8 characters.'>
                    <Input
                        type='password'
                        autoComplete='new-password'
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </Field>
                <Button type='submit' variant='primary' busy={busy} className='w-full'>
                    Accept invite
                </Button>
            </form>
        </AuthShell>
    );
}

export function ResetPage() {
    const { token } = useParams({ strict: false }) as { token: string };
    const query = useQuery({
        queryKey: ['reset', token],
        queryFn: () => api.resetInfo(token),
        retry: false,
    });

    if (query.isLoading) {
        return (
            <AuthShell title='Reset password'>
                <div className='space-y-3'>
                    <Skeleton className='h-9' />
                    <Skeleton className='h-10' />
                </div>
            </AuthShell>
        );
    }
    if (!query.data) {
        const invalid = query.error instanceof ApiError && query.error.status === 404;
        return (
            <AuthShell title='Reset password'>
                <FormError
                    message={
                        invalid
                            ? 'This reset link is invalid or has expired. Ask an admin for a new one.'
                            : (query.error?.message ?? 'Could not load this reset link.')
                    }
                />
                <Provenance>
                    <Link to='/login' className='font-medium text-accent hover:underline'>
                        Go to sign in
                    </Link>
                </Provenance>
            </AuthShell>
        );
    }
    return <ResetForm token={token} info={query.data} />;
}

function ResetForm({ token, info }: { token: string; info: ResetInfo }) {
    const navigate = useNavigate();
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (password.length < 8) {
            setError('Password must be at least 8 characters.');
            return;
        }
        setBusy(true);
        setError('');
        try {
            await api.resetPassword(token, password);
            setDone(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not reset your password.');
            setBusy(false);
        }
    };

    if (done) {
        return (
            <AuthShell
                title='Password updated'
                subtitle={`You can now sign in as ${info.email} with your new password.`}
            >
                <Button variant='primary' className='w-full' onClick={() => void navigate({ to: '/login' })}>
                    Go to sign in
                </Button>
            </AuthShell>
        );
    }

    return (
        <AuthShell title='Reset password' subtitle={`Choose a new password for ${info.email}.`}>
            <form className='space-y-4' onSubmit={submit}>
                <FormError message={error} />
                <Field label='New password' hint='At least 8 characters.'>
                    <Input
                        type='password'
                        autoComplete='new-password'
                        autoFocus
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </Field>
                <Button type='submit' variant='primary' busy={busy} className='w-full'>
                    Update password
                </Button>
            </form>
            <Provenance>
                <Link to='/login' className='font-medium text-accent hover:underline'>
                    Back to sign in
                </Link>
            </Provenance>
        </AuthShell>
    );
}
