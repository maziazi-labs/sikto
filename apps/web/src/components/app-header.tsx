import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";

import { useSiktoAuth } from "../lib/auth-client";
import { HEDRA_KEY_STORAGE_KEY, readHedraKey } from "../lib/hedra-key";

function useHedraModeBadge(): "live" | "simulated" {
  const [live, setLive] = useState(false);
  useEffect(() => {
    const refresh = () => setLive(readHedraKey() !== null);
    refresh();
    const onStorage = (e: StorageEvent) => {
      if (e.key === HEDRA_KEY_STORAGE_KEY) refresh();
    };
    const onCustom = () => refresh();
    window.addEventListener("storage", onStorage);
    window.addEventListener("sikto-hedra-mode", onCustom);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("sikto-hedra-mode", onCustom);
    };
  }, []);
  return live ? "live" : "simulated";
}

export function AppHeader() {
  const { workosConfigured, loading, user, role, signIn, signOut } =
    useSiktoAuth();
  const hedraMode = useHedraModeBadge();

  return (
    <header className="border-b border-line-hairline bg-surface-canvas">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3">
        <div className="flex items-center gap-4">
          <Link to="/" className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tracking-tight text-ink-primary">
              Sikto
            </span>
            <span className="text-xs text-ink-muted">Business PR Inbox</span>
          </Link>
          <nav aria-label="Primary" className="flex items-center gap-3 text-xs">
            <Link to="/" activeProps={{ className: "text-ink-primary font-semibold" }} className="text-ink-body hover:text-ink-primary">
              Start
            </Link>
            <Link to="/review" activeProps={{ className: "text-ink-primary font-semibold" }} className="text-ink-body hover:text-ink-primary">
              Review
            </Link>
            <Link to="/audit" activeProps={{ className: "text-ink-primary font-semibold" }} className="text-ink-body hover:text-ink-primary">
              Audit
            </Link>
            <Link to="/docs" activeProps={{ className: "text-ink-primary font-semibold" }} className="text-ink-body hover:text-ink-primary">
              Docs
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <span
            data-hedra-mode={hedraMode}
            className={
              hedraMode === "live"
                ? "rounded-full border border-role-agent/50 px-2.5 py-1 font-medium text-role-agent"
                : "rounded-full border border-dashed border-line-control px-2.5 py-1 font-medium text-ink-muted"
            }
          >
            {hedraMode === "live" ? "Live (your key)" : "Simulated"}
          </span>

          {!workosConfigured ? null : loading ? (
            <span className="text-ink-muted">Checking session…</span>
          ) : user ? (
            <>
              <span className="text-ink-body">
                {user.email}
                {role ? (
                  <span className="ml-1 rounded bg-surface-raised px-1.5 py-0.5 font-mono text-[10px] uppercase text-ink-muted">
                    {role}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => void signOut()}
                className="rounded-control border border-line-control px-2.5 py-1 font-medium text-ink-primary hover:bg-surface-hover"
              >
                Sign Out
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => signIn("/")}
              className="rounded-control bg-ink-primary px-2.5 py-1 font-medium text-ink-on-slab hover:bg-ink-body"
            >
              Sign In
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
