import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "@tanstack/react-router";

import { Tag } from "@sikto/ui";

import { displayName, useSiktoAuth } from "../lib/auth-client";
import { HEDRA_KEY_STORAGE_KEY, readHedraKey } from "../lib/hedra-key";

const PAGES = [
  { to: "/", label: "Start" },
  { to: "/review", label: "Review" },
  { to: "/audit", label: "Audit" },
  { to: "/docs", label: "Docs" },
] as const;

const NAV_LINK = "flex min-h-11 items-center text-review hover:text-ink-primary";
const MENU_ROW =
  "flex w-full border-b border-line-hairline py-4 text-left text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] text-ink-primary";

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

function ModeTag() {
  const mode = useHedraModeBadge();
  return (
    <span data-hedra-mode={mode} className="flex">
      {mode === "live" ? (
        <Tag tone="agent">Live (your key)</Tag>
      ) : (
        <Tag tone="simulated" />
      )}
    </span>
  );
}

function Wordmark({ onClick }: { onClick?: () => void }) {
  return (
    <Link
      to="/"
      onClick={onClick}
      className="mr-auto flex min-h-11 items-center text-body font-semibold text-ink-primary"
    >
      Sikto
    </Link>
  );
}

export function AppHeader() {
  const { workosConfigured, loading, user, signOut } = useSiktoAuth();
  const location = useLocation();
  const menuRef = useRef<HTMLDialogElement>(null);
  const closeMenu = () => menuRef.current?.close();

  const personName = displayName(user);
  const showSignIn = workosConfigured && !loading && !user;
  const returnPathname =
    location.pathname === "/sign-in"
      ? (new URLSearchParams(location.searchStr).get("returnPathname") ?? "/")
      : location.href;

  return (
    <header className="bg-surface-canvas">
      <div className="flex min-h-16 items-center gap-6 px-4 lg:px-12">
        <Wordmark />
        <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
          {PAGES.map((page) => (
            <Link
              key={page.to}
              to={page.to}
              className={NAV_LINK}
              activeProps={{ className: "font-medium text-ink-primary" }}
              inactiveProps={{ className: "text-ink-muted" }}
            >
              {page.label}
            </Link>
          ))}
        </nav>
        <ModeTag />
        {personName ? (
          <div className="hidden items-center gap-6 text-review md:flex">
            <Link
              to="/account"
              search={{ returnPathname }}
              className="max-w-48 truncate text-ink-primary hover:underline"
            >
              {personName}
            </Link>
            <button
              type="button"
              onClick={() => void signOut()}
              className="min-h-11 text-ink-muted hover:text-ink-primary"
            >
              Sign out
            </button>
          </div>
        ) : showSignIn ? (
          <Link
            to="/sign-in"
            search={{ returnPathname }}
            className="hidden min-h-11 items-center text-review text-ink-primary hover:underline md:flex"
          >
            Sign in
          </Link>
        ) : null}
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => menuRef.current?.showModal()}
          className="min-h-11 text-review font-medium text-ink-primary md:hidden"
        >
          Menu
        </button>
      </div>

      <dialog
        ref={menuRef}
        aria-label="Menu"
        className="m-0 h-dvh max-h-none w-full max-w-none bg-surface-canvas text-ink-body md:hidden"
      >
        <div className="flex min-h-16 items-center gap-6 px-4">
          <Wordmark onClick={closeMenu} />
          <ModeTag />
          <button
            type="button"
            onClick={closeMenu}
            className="min-h-11 text-review font-medium text-ink-primary"
          >
            Close
          </button>
        </div>
        <nav aria-label="Menu" className="flex flex-col px-4 pt-2">
          {PAGES.map((page) => (
            <Link
              key={page.to}
              to={page.to}
              onClick={closeMenu}
              className={MENU_ROW}
            >
              {page.label}
            </Link>
          ))}
          {personName ? (
            <>
              <Link
                to="/account"
                search={{ returnPathname }}
                onClick={closeMenu}
                className={MENU_ROW}
              >
                {personName}
              </Link>
              <button
                type="button"
                onClick={() => void signOut()}
                className={MENU_ROW}
              >
                Sign out
              </button>
            </>
          ) : showSignIn ? (
            <Link
              to="/sign-in"
              search={{ returnPathname }}
              onClick={closeMenu}
              className={MENU_ROW}
            >
              Sign in
            </Link>
          ) : null}
        </nav>
      </dialog>
    </header>
  );
}
