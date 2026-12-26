"use client";

import { Eye, EyeOff, Loader2, LockKeyhole, UserRound } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/client";
import { broadcastAuthChange } from "@/lib/clientSession";
import type { AuthStatus } from "@/lib/types";
import { useToast } from "./Toast";

const cardCls =
  "w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900";
const inputCls =
  "w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-950";
const btnCls =
  "flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400";
const labelCls =
  "mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300";

function CardHeader({
  title,
  subtitle,
}: {
  title: string;
  subtitle: string;
}) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950">
        <LockKeyhole size={20} />
      </span>
      <div>
        <h1 className="text-lg font-bold tracking-tight">{title}</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">{subtitle}</p>
      </div>
    </div>
  );
}

function PasswordInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  ariaLabel: string;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        autoComplete={ariaLabel === "Current password" ? "current-password" : "new-password"}
        spellCheck={false}
        className={`${inputCls} pr-11`}
      />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "Hide password" : "Show password"}
        className="absolute right-1 top-1/2 flex min-h-[36px] min-w-[36px] -translate-y-1/2 items-center justify-center rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
      >
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

function ApiKeyForm({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  async function unlock() {
    if (!key.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.authLogin({ key: key.trim() });
      toast.success("Unlocked.");
      onAuthenticated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unlock failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-[80vh] items-center justify-center px-4">
      <form
        className={cardCls}
        onSubmit={(e) => {
          e.preventDefault();
          void unlock();
        }}
      >
        <CardHeader
          title="VoxShelf is locked"
          subtitle="Enter this server's API key to continue."
        />
        <input
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="Server API key"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          aria-label="Server API key"
          className={inputCls}
        />
        {error && (
          <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>
        )}
        <button type="submit" disabled={busy || !key.trim()} className={`mt-3 ${btnCls}`}>
          {busy && <Loader2 size={15} className="animate-spin" />}
          Unlock
        </button>
        <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
          The key is set by whoever runs this server (API_KEY). This device
          stays unlocked for 30 days.
        </p>
      </form>
    </div>
  );
}

function SetupForm({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  async function submit() {
    const name = username.trim();
    if (!name) {
      setError("Choose a username.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.authSetup({
        username: name,
        displayName: displayName.trim() || undefined,
        password,
      });
      broadcastAuthChange(res.user.id);
      toast.success(`Welcome, @${res.user.username}.`);
      onAuthenticated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Setup failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-[80vh] items-center justify-center px-4">
      <form
        className={cardCls}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <CardHeader
          title="Set up VoxShelf"
          subtitle="Create the first admin account."
        />
        <p className="mb-3 rounded-lg bg-zinc-100 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
          Existing library documents will be assigned to this admin account.
        </p>
        <div className="space-y-2.5">
          <div>
            <label htmlFor="setup-username" className={labelCls}>Username</label>
            <input
              id="setup-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              autoFocus
              autoComplete="username"
              spellCheck={false}
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="setup-display" className={labelCls}>
              Display name <span className="font-normal">(optional)</span>
            </label>
            <input
              id="setup-display"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Alex"
              autoComplete="nickname"
              spellCheck={false}
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="setup-password" className={labelCls}>Password (min 8 characters)</label>
            <PasswordInput
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              ariaLabel="Password"
            />
          </div>
          <div>
            <label htmlFor="setup-confirm" className={labelCls}>Confirm password</label>
            <input
              id="setup-confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="••••••••"
              autoComplete="new-password"
              spellCheck={false}
              className={inputCls}
            />
          </div>
        </div>
        {error && (
          <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>
        )}
        <button type="submit" disabled={busy} className={`mt-3 ${btnCls}`}>
          {busy && <Loader2 size={15} className="animate-spin" />}
          Create admin account
        </button>
      </form>
    </div>
  );
}

function ProxyOnlyNotice({ onRetry }: { onRetry: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-[80vh] items-center justify-center px-4">
      <div className={cardCls}>
        <div className="mb-4 flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950">
            <UserRound size={20} />
          </span>
          <div>
            <h1 className="text-lg font-bold tracking-tight">Sign in required</h1>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              This server uses reverse-proxy SSO authentication.
            </p>
          </div>
        </div>
        <p className="text-sm text-zinc-600 dark:text-zinc-300">
          Your identity comes from the reverse proxy in front of VoxShelf. If
          you just signed in there, retry below.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onRetry();
            setTimeout(() => setBusy(false), 2000);
          }}
          className={`mt-3 ${btnCls}`}
        >
          {busy && <Loader2 size={15} className="animate-spin" />}
          Retry
        </button>
      </div>
    </div>
  );
}

function SignInUpForms({
  registrationOpen,
  onAuthenticated,
}: {
  registrationOpen: boolean;
  onAuthenticated: () => void;
}) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteCode, setInviteCode] = useState("");
  const toast = useToast();
  const signup = mode === "signup";

  function switchMode(next: "signin" | "signup") {
    setMode(next);
    setError(null);
    setPassword("");
    setConfirm("");
  }

  async function submit() {
    const name = username.trim();
    if (!name) {
      setError("Enter your username.");
      return;
    }
    if (!password) {
      setError("Enter your password.");
      return;
    }
    if (signup) {
      if (password.length < 8) {
        setError("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirm) {
        setError("Passwords do not match.");
        return;
      }
      if (!registrationOpen && !inviteCode.trim()) {
        setError("An invite code is required to create an account.");
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      if (signup) {
        const res = await api.authRegister({
          username: name,
          displayName: displayName.trim() || undefined,
          password,
          inviteCode: inviteCode.trim() || undefined,
        });
        broadcastAuthChange(res.user.id);
        toast.success(`Welcome, @${res.user.username}.`);
      } else {
        const res = await api.authLogin({ username: name, password });
        broadcastAuthChange(res.user ? res.user.id : null);
        toast.success("Signed in.");
      }
      onAuthenticated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Authentication failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-[80vh] items-center justify-center px-4">
      <form
        className={cardCls}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <CardHeader
          title={signup ? "Create your account" : "Sign in to VoxShelf"}
          subtitle={
            signup
              ? "Pick a username and password."
              : "Enter your username and password."
          }
        />
        <div className="space-y-2.5">
          <div>
            <label htmlFor="auth-username" className={labelCls}>Username</label>
            <input
              id="auth-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="you"
              autoFocus
              autoComplete="username"
              spellCheck={false}
              className={inputCls}
            />
          </div>
          {signup && (
            <div>
              <label htmlFor="auth-display" className={labelCls}>
                Display name <span className="font-normal">(optional)</span>
              </label>
              <input
                id="auth-display"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Alex"
                autoComplete="nickname"
                spellCheck={false}
                className={inputCls}
              />
            </div>
          )}
          <div>
            <label htmlFor="auth-password" className={labelCls}>
              {signup ? "Password (min 8 characters)" : "Password"}
            </label>
            <PasswordInput
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              ariaLabel="Password"
            />
          </div>
          {signup && (
            <div>
              <label htmlFor="auth-invite" className={labelCls}>
                Invite code{" "}
                <span className="font-normal">
                  {registrationOpen ? "(optional)" : "(required)"}
                </span>
              </label>
              <input
                id="auth-invite"
                type="text"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="vxi_..."
                autoComplete="off"
                spellCheck={false}
                className={inputCls}
              />
            </div>
          )}
          {signup && (
            <div>
              <label htmlFor="auth-confirm" className={labelCls}>Confirm password</label>
              <input
                id="auth-confirm"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="••••••••"
                autoComplete="new-password"
                spellCheck={false}
                className={inputCls}
              />
            </div>
          )}
        </div>
        {error && (
          <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>
        )}
        <button type="submit" disabled={busy} className={`mt-3 ${btnCls}`}>
          {busy && <Loader2 size={15} className="animate-spin" />}
          {signup ? "Sign up" : "Sign in"}
        </button>
        <p className="mt-3 text-center text-sm text-zinc-500 dark:text-zinc-400">
          {signup ? (
            <>
              Have an account?{" "}
              <button
                type="button"
                onClick={() => switchMode("signin")}
                className="font-medium text-emerald-600 hover:underline dark:text-emerald-400"
              >
                Sign in
              </button>
            </>
          ) : registrationOpen ? (
            <>
              Don&apos;t have an account?{" "}
              <button
                type="button"
                onClick={() => switchMode("signup")}
                className="font-medium text-emerald-600 hover:underline dark:text-emerald-400"
              >
                Create one
              </button>
            </>
          ) : (
            <>
              Have an invite code?{" "}
              <button
                type="button"
                onClick={() => switchMode("signup")}
                className="font-medium text-emerald-600 hover:underline dark:text-emerald-400"
              >
                Create account
              </button>
            </>
          )}
        </p>
      </form>
    </div>
  );
}

export function AuthScreen({
  status,
  onAuthenticated,
}: {
  status: AuthStatus;
  onAuthenticated: () => void;
}) {
  if (status.mode === "api-key") {
    return <ApiKeyForm onAuthenticated={onAuthenticated} />;
  }
  if (status.mode === "multi-user" && status.state === "setup-required") {
    return <SetupForm onAuthenticated={onAuthenticated} />;
  }
  if (status.mode === "multi-user" && status.state === "unauthenticated") {
    if (status.proxyOnly) {
      return <ProxyOnlyNotice onRetry={onAuthenticated} />;
    }
    return (
      <SignInUpForms
        registrationOpen={status.registrationOpen}
        onAuthenticated={onAuthenticated}
      />
    );
  }
  return null;
}
