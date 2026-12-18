import { Link } from "@tanstack/react-router";

import { useSiktoAuth } from "../lib/auth-client";
import { useUiMode } from "../lib/mode-context";
import type { UiMode } from "../lib/mode";

const MODES: Array<{
  id: UiMode;
  label: string;
  hint: string;
}> = [
  { id: "sandbox", label: "Sandbox Mode", hint: "No Login Required" },
  { id: "workspace", label: "Workspace Mode", hint: "WorkOS AuthKit RBAC" },
];

export function AppHeader() {
  const { mode, setMode } = useUiMode();
  const { workosConfigured, loading, user, role, signIn, signOut } =
    useSiktoAuth();

  return (
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3">
        <div className="flex items-center gap-4">
          <Link to="/" className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tracking-tight text-zinc-900">
              Sikto
            </span>
            <span className="text-xs text-zinc-500">Business PR Inbox</span>
          </Link>
          <nav aria-label="Primary" className="flex items-center gap-3 text-xs">
            <Link to="/" className="text-zinc-600 hover:text-zinc-900">
              Inbox
            </Link>
            <Link to="/audit" className="text-zinc-600 hover:text-zinc-900">
              Audit
            </Link>
            <Link to="/docs" className="text-zinc-600 hover:text-zinc-900">
              Docs
            </Link>
          </nav>
        </div>

        <nav
          aria-label="Workspace mode switcher"
          className="flex items-center gap-1 rounded-lg bg-zinc-100 p-1"
        >
          {MODES.map((item) => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(item.id)}
                className={`rounded-md px-3 py-1.5 text-left text-xs transition ${
                  active
                    ? "bg-white font-semibold text-zinc-900 shadow-sm"
                    : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                <span className="block">{item.label}</span>
                <span className="block text-[10px] font-normal text-zinc-500">
                  {item.hint}
                </span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-3 text-xs">
          {!workosConfigured ? (
            <span
              title="Set WORKOS_CLIENT_ID, WORKOS_REDIRECT_URI, and WORKOS_COOKIE_PASSWORD to enable Workspace Mode."
              className="rounded-full bg-amber-100 px-2.5 py-1 font-medium text-amber-800"
            >
              Auth fallback · Sandbox only
            </span>
          ) : loading ? (
            <span className="text-zinc-500">Checking session…</span>
          ) : user ? (
            <>
              <span className="text-zinc-700">
                {user.email}
                {role ? (
                  <span className="ml-1 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-600">
                    {role}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => void signOut()}
                className="rounded-md border border-zinc-300 px-2.5 py-1 font-medium text-zinc-700 hover:bg-zinc-50"
              >
                Sign Out
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => signIn("/")}
              className="rounded-md bg-zinc-900 px-2.5 py-1 font-medium text-white hover:bg-zinc-800"
            >
              Sign In
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
