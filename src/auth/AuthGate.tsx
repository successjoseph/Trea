import { forwardRef, useRef, useState } from 'react';
import type { FormEvent, InputHTMLAttributes } from 'react';
import type { useAuthRouter } from './useAuthRouter.js';

type Router = ReturnType<typeof useAuthRouter>;

/**
 * The sign-in / verify / onboard screens. One component, four modes, matching
 * the four panels the old static `index.html` toggled with `hidden`.
 */
export function AuthGate({ router }: { router: Router }) {
    return (
        <div
            id="auth-guard"
            className="auth-scene dark fixed inset-0 z-50 overflow-y-auto flex flex-col items-center justify-center px-4 py-12"
        >
            <h1 className="text-6xl md:text-7xl font-extrabold tracking-tighter mb-3 drop-shadow-[0_4px_24px_rgb(0_0_0/0.6)]">
                <span className="text-blue-500">T</span>
                <span className="text-white">R</span>
                <span className="text-red-500">E</span>
                <span className="text-green-500">A</span>
            </h1>
            <p className="ink-2 text-[15px] mb-8 text-center max-w-md">
                Record what comes in and goes out, and see where the money stands.
            </p>

            {router.gate === 'loading' && (
                <div className="text-lg font-medium ink-2">
                    <span>Checking your access&hellip;</span>
                </div>
            )}
            {router.gate === 'signin' && <SignInPanel router={router} />}
            {router.gate === 'verify' && <VerifyPanel router={router} />}
            {router.gate === 'onboard' && <OnboardPanel router={router} />}

            {router.rejected && (
                <div className="mt-6 text-sm font-medium text-rose-700 dark:text-rose-300 bg-rose-500/10 px-6 py-3 rounded-[10px] max-w-md text-center">
                    {router.rejected}
                </div>
            )}
        </div>
    );
}

const Field = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>((props, ref) => (
    <input
        {...props}
        ref={ref}
        className="control"
    />
));

function SignInPanel({ router }: { router: Router }) {
    const [mode, setMode] = useState<'signin' | 'signup'>('signin');
    const [showPassword, setShowPassword] = useState(false);
    const nameRef = useRef<HTMLInputElement>(null);
    const emailRef = useRef<HTMLInputElement>(null);
    const passwordRef = useRef<HTMLInputElement>(null);

    const submit = (e: FormEvent) => {
        e.preventDefault();
        const email = emailRef.current?.value.trim() ?? '';
        const password = passwordRef.current?.value ?? '';
        if (!email || !password) return;
        if (mode === 'signup') {
            router.signUp(email, password, nameRef.current?.value.trim() ?? '');
        } else {
            router.signIn(email, password);
        }
    };

    return (
        <div className="w-full max-w-sm surface-overlay rounded-[14px] p-6">
            <h2 className="text-lg font-semibold mb-4">{mode === 'signup' ? 'Create an account' : 'Sign in'}</h2>
            <form className="space-y-3" onSubmit={submit} noValidate>
                {mode === 'signup' && (
                    <Field ref={nameRef} type="text" autoComplete="name" maxLength={80} placeholder="Your name" />
                )}
                <Field ref={emailRef} type="email" autoComplete="email" required placeholder="Email address" />
                <div className="relative">
                    <input
                        ref={passwordRef}
                        type={showPassword ? 'text' : 'password'}
                        autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                        required
                        minLength={10}
                        placeholder="Password"
                        className="control pr-12"
                    />
                    <button
                        type="button"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-pressed={showPassword}
                        title={showPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 grid place-items-center rounded-[8px] ink-3 hover:text-[color:var(--ink)]"
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
                            <circle cx="12" cy="12" r="3" />
                            {showPassword && <path d="M4 4l16 16" />}
                        </svg>
                    </button>
                </div>
                <button
                    type="submit"
                    disabled={router.busy}
                    className="w-full min-h-[44px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90 transition-[filter] disabled:opacity-60"
                >
                    {mode === 'signup' ? 'Create account' : 'Sign in'}
                </button>
            </form>
            <div className="flex justify-between text-sm mt-3">
                <button type="button" className="min-h-[32px] text-[color:var(--action-ink)] hover:underline" onClick={() => setMode(mode === 'signup' ? 'signin' : 'signup')}>
                    {mode === 'signup' ? 'I already have an account' : 'Create an account'}
                </button>
                <button type="button" className="min-h-[32px] ink-3 hover:text-[color:var(--ink)]" onClick={() => router.forgotPassword(emailRef.current?.value.trim() ?? '')}>
                    Forgot password?
                </button>
            </div>
            <div className="flex items-center gap-3 my-4 text-xs ink-3">
                <span className="flex-1 hairline-t" />or<span className="flex-1 hairline-t" />
            </div>
            <button
                type="button"
                disabled={router.busy}
                className="w-full min-h-[44px] px-4 rounded-[10px] border border-[color:var(--edge)] font-medium hover:bg-[color:var(--hairline)] transition-colors disabled:opacity-60"
                onClick={() => router.signInGoogle()}
            >
                Continue with Google
            </button>
            <button
                type="button"
                disabled={router.busy}
                className="w-full mt-2 min-h-[44px] px-4 rounded-[10px] border border-[color:var(--edge)] font-medium hover:bg-[color:var(--hairline)] transition-colors disabled:opacity-60"
                onClick={() => router.signInApple()}
            >
                Continue with Apple
            </button>
            <button
                type="button"
                className="w-full mt-2 min-h-[44px] px-4 rounded-[10px] border border-[color:var(--edge)] font-medium hover:bg-[color:var(--hairline)] transition-colors disabled:opacity-60"
                onClick={() => router.startDemo()}
            >
                Try the demo
            </button>
            <p className="text-xs ink-3 mt-4 text-center">
                The demo runs entirely in your browser with sample data. Nothing is sent anywhere.
            </p>
            <p className="text-xs ink-3 mt-3 text-center">
                By signing in you agree to the <a href="/terms.html" target="_blank" rel="noopener" className="underline">terms of use</a> and
                {' '}<a href="/privacy.html" target="_blank" rel="noopener" className="underline">privacy notice</a>.
            </p>
        </div>
    );
}

function VerifyPanel({ router }: { router: Router }) {
    return (
        <div className="w-full max-w-sm surface-overlay rounded-[14px] p-6 text-center">
            <h2 className="text-lg font-semibold mb-2">Verify your email</h2>
            <p className="ink-2 text-sm mb-1">We sent a link to</p>
            <p className="font-semibold text-sm mb-4 break-all">{router.user?.email ?? ''}</p>
            <p className="ink-3 text-sm mb-5">Open the link, then come back here and continue.</p>
            <div className="space-y-2">
                <button
                    type="button"
                    disabled={router.busy}
                    className="w-full min-h-[44px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90 transition-[filter] disabled:opacity-60"
                    onClick={() => router.checkVerified()}
                >
                    I have verified, continue
                </button>
                <button
                    type="button"
                    disabled={router.busy}
                    className="w-full min-h-[44px] px-4 rounded-[10px] border border-[color:var(--edge)] font-medium hover:bg-[color:var(--hairline)] transition-colors disabled:opacity-60"
                    onClick={() => router.resendVerify()}
                >
                    Send the link again
                </button>
                <button type="button" className="text-sm min-h-[32px] ink-3 hover:text-[color:var(--ink)]" onClick={() => router.signOut()}>
                    Sign out
                </button>
            </div>
        </div>
    );
}

function OnboardPanel({ router }: { router: Router }) {
    const codeRef = useRef<HTMLInputElement>(null);
    const nameRef = useRef<HTMLInputElement>(null);
    const typeRef = useRef<HTMLSelectElement>(null);

    const submitJoin = (e: FormEvent) => {
        e.preventDefault();
        const code = codeRef.current?.value ?? '';
        if (!code) return;
        router.joinCode(code).then(() => { if (codeRef.current) codeRef.current.value = ''; });
    };

    const submitCreate = (e: FormEvent) => {
        e.preventDefault();
        router.createOrgSubmit(nameRef.current?.value ?? '', typeRef.current?.value ?? 'company');
    };

    return (
        <div className="w-full max-w-sm surface-overlay rounded-[14px] p-6">
            <h2 className="text-lg font-semibold mb-1">Join or create an organisation</h2>
            <p className="ink-3 text-sm mb-5">
                Enter a passcode from someone in an organisation, or start a new one.
            </p>
            {router.onboardCanGoBack && (
                <button type="button" className="block mb-4 text-xs min-h-[32px] text-[color:var(--action-ink)] hover:underline" onClick={() => router.backToOrg()}>
                    &larr; Back to my organisation
                </button>
            )}

            <form className="space-y-2 mb-6" onSubmit={submitJoin} noValidate>
                <p className="ink-2 text-sm font-medium">I have a passcode</p>
                <input
                    ref={codeRef}
                    type="text"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    placeholder="XXXXX-XXXXX"
                    className="control font-mono tracking-widest uppercase text-center"
                />
                <button type="submit" disabled={router.busy} className="w-full min-h-[44px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90 transition-[filter] disabled:opacity-60">
                    Join
                </button>
            </form>

            <form className="space-y-2" onSubmit={submitCreate} noValidate>
                <p className="ink-2 text-sm font-medium">Create a new one</p>
                <input
                    ref={nameRef}
                    type="text"
                    maxLength={80}
                    placeholder="Name, e.g. Thrivers Trybe"
                    className="control"
                />
                <select ref={typeRef} className="control">
                    <option value="company">Company or group</option>
                    <option value="personal">Personal (just me)</option>
                </select>
                <button type="submit" disabled={router.busy} className="w-full min-h-[44px] px-4 rounded-[10px] border border-[color:var(--edge)] font-medium hover:bg-[color:var(--hairline)] transition-colors disabled:opacity-60">
                    Create
                </button>
            </form>

            {router.onboardError && <p className="mt-4 text-sm text-rose-700 dark:text-rose-300">{router.onboardError}</p>}
            <button type="button" className="block mx-auto mt-5 text-sm min-h-[32px] ink-3 hover:text-[color:var(--ink)]" onClick={() => router.signOut()}>
                Sign out
            </button>
        </div>
    );
}
