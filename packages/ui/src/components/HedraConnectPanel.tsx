import { useState, type FormEvent } from "react";

import { cx } from "../lib/cx";
import { formatUsd } from "../lib/format";

export type HedraConnectMode = "simulated" | "live";

export interface HedraConnectEstimate {
  model: string;
  cost: number;
  currency: string;
}

export interface HedraConnectPanelProps {
  /** `simulated` uses the fixture price table; `live` uses the visitor's key. */
  mode: HedraConnectMode;
  /** Validate the pasted key (the web app calls `hedra:estimate`), then store it. */
  onConnect: (apiKey: string) => Promise<void> | void;
  /** Clear the key from browser storage and return to Simulated mode. */
  onDisconnect: () => Promise<void> | void;
  /** Live estimate returned by `hedra:estimate`, shown in Live mode. */
  estimate?: HedraConnectEstimate | null;
  /** Fixture estimate shown in Simulated mode. */
  simulatedEstimate?: HedraConnectEstimate | null;
  busy?: boolean;
  error?: string | null;
  className?: string;
}

const BADGE_BASE =
  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4 ring-1 ring-inset";

/**
 * "Connect Hedra" panel.
 *
 * Pure UI: all key handling (sessionStorage, `hedra:estimate` validation) is
 * supplied through `onConnect` / `onDisconnect`, keeping `@sikto/ui` free of
 * backend imports.
 */
export function HedraConnectPanel(props: HedraConnectPanelProps) {
  const {
    mode,
    onConnect,
    onDisconnect,
    estimate = null,
    simulatedEstimate = null,
    busy = false,
    error = null,
    className,
  } = props;
  const isLive = mode === "live";
  const [apiKey, setApiKey] = useState("");
  const [pending, setPending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const working = busy || pending;
  const shownError = error ?? localError;
  const shownEstimate = isLive ? estimate : simulatedEstimate;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = apiKey.trim();
    if (candidate.length === 0) {
      setLocalError("Paste your Hedra API key first.");
      return;
    }
    setPending(true);
    setLocalError(null);
    try {
      await onConnect(candidate);
      setApiKey("");
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  async function handleDisconnect() {
    setPending(true);
    setLocalError(null);
    try {
      await onDisconnect();
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      className={cx(
        "rounded-xl border border-zinc-200 bg-white p-4 shadow-sm",
        className,
      )}
      aria-label="Connect Hedra"
      data-hedra-mode={mode}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight text-zinc-900">
          Connect Hedra
        </h2>
        <span
          className={cx(
            BADGE_BASE,
            isLive
              ? "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25"
              : "bg-amber-500/10 text-amber-700 ring-amber-500/25",
          )}
          data-hedra-mode-badge={mode}
        >
          {isLive ? "Live (your key)" : "Simulated"}
        </span>
      </header>

      {isLive ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-zinc-600">
            Connected for this browser session. Disconnect clears the key from
            sessionStorage.
          </p>
          <button
            type="button"
            disabled={working}
            onClick={() => void handleDisconnect()}
            className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Disconnect
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-3 space-y-2">
          <label
            htmlFor="hedra-api-key"
            className="block text-xs font-medium text-zinc-700"
          >
            Hedra API key
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="hedra-api-key"
              name="hedraApiKey"
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.currentTarget.value)}
              placeholder="<key_id>:<secret>"
              autoComplete="off"
              spellCheck={false}
              disabled={working}
              aria-describedby="hedra-key-help"
              className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 shadow-sm placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={working}
              className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pending ? "Checking…" : "Connect Hedra"}
            </button>
          </div>
        </form>
      )}

      <div id="hedra-key-help" className="mt-3 space-y-1 text-xs text-zinc-600">
        <p>
          Your key is used only to request Hedra estimates for this page. It
          stays in this browser tab&apos;s sessionStorage and is sent per
          request to Hedra through Sikto — it never leaves the browser except
          for that request, and it is never stored on a server, logged, or sent
          to Sentry.
        </p>
        <p>
          Live jobs submitted with your key charge your Hedra API wallet.
        </p>
      </div>

      <p
        className={cx(
          "mt-3 text-xs font-medium",
          isLive ? "text-emerald-700" : "text-amber-700",
        )}
        data-hedra-estimate-source={isLive ? "live" : "simulated"}
      >
        {isLive
          ? estimate
            ? `Live estimate: ${formatUsd(estimate.cost)} ${estimate.currency} (${estimate.model})`
            : "Live estimate from your Hedra key."
          : shownEstimate
            ? `simulated price: ${formatUsd(shownEstimate.cost)} ${shownEstimate.currency} (${shownEstimate.model})`
            : "simulated price: fixture estimate (not Hedra's real price)"}
      </p>

      {shownError ? (
        <p
          role="alert"
          className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {shownError}
        </p>
      ) : null}
    </section>
  );
}
