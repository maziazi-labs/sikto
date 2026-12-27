import { useState, type FormEvent } from "react";

import { Button, Field, formatUsd } from "@sikto/ui";

import type { HedraEstimateSummary, UseHedraKeyResult } from "../lib/hedra-key";

const TEXT_BUTTON =
  "min-h-11 text-review font-medium text-ink-primary hover:underline disabled:text-ink-muted";

/** Connect and disconnect a Hedra API key. The key stays in sessionStorage. */
export function HedraKeyForm({
  hedra,
  simulatedEstimate,
}: {
  hedra: UseHedraKeyResult;
  simulatedEstimate: HedraEstimateSummary;
}) {
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = apiKey.trim();
    if (!/^[^:\s]+:[^:\s]+$/.test(candidate)) {
      setError("Use the whole key from Hedra: key_id:secret");
      return;
    }
    setChecking(true);
    setError(null);
    try {
      await hedra.connect(candidate);
      setApiKey("");
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setChecking(false);
    }
  }

  if (hedra.mode === "live") {
    return (
      <div className="flex flex-col gap-3 py-4">
        <p className="text-review font-medium text-ink-primary">
          Hedra is connected
        </p>
        <p className="text-support text-ink-body">
          Hedra jobs are real now and use the credit in your own Hedra wallet, so
          the simulated wallet is off. The key stays in this tab and is gone when
          you close it.
          {hedra.estimate
            ? ` One test image costs ${formatUsd(hedra.estimate.cost)}.`
            : ""}
        </p>
        <button
          type="button"
          onClick={hedra.disconnect}
          className={`${TEXT_BUTTON} self-start`}
        >
          Disconnect
        </button>
      </div>
    );
  }

  if (!open) {
    return (
      <div className="flex items-center gap-4 py-4">
        <div className="min-w-0 flex-1">
          <p className="text-review font-medium text-ink-primary">Hedra API key</p>
          <p className="text-support text-ink-muted">
            {hedra.error ?? "Not connected, so Hedra is simulated"}
          </p>
        </div>
        <button type="button" onClick={() => setOpen(true)} className={TEXT_BUTTON}>
          Connect
        </button>
      </div>
    );
  }

  const busy = checking || hedra.busy;
  const shownError = error ?? hedra.error;
  return (
    <form
      noValidate
      onSubmit={(event) => void connect(event)}
      className="flex flex-col gap-3 py-4"
    >
      <Field
        label="Hedra API key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder="key_id:secret"
        value={apiKey}
        disabled={busy}
        onChange={(event) => setApiKey(event.currentTarget.value)}
        hint="The key stays in this tab and is gone when you close it."
        {...(shownError ? { error: shownError } : {})}
      />
      <p className="text-support text-ink-body">
        With a key, Hedra jobs are real and use the credit in your Hedra wallet.
        Without one, a test image is priced at{" "}
        {formatUsd(simulatedEstimate.cost)}, which is not Hedra&apos;s real price.
      </p>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? "Checking the key…" : "Connect"}
        </Button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setApiKey("");
            setError(null);
          }}
          className={`${TEXT_BUTTON} px-1`}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
