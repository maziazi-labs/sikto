import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Button } from "@sikto/ui";

import { qrSvg } from "../lib/qr";
import type { UseHedraKeyResult } from "../lib/hedra-key";
import type { HedraEstimateSummary } from "../lib/hedra-key";
import { useOpenCase } from "../lib/use-open-case";
import { HedraKeyForm } from "./hedra-key-form";

export interface DemoControlsProps {
  hedra: UseHedraKeyResult;
  simulatedHedraEstimate: HedraEstimateSummary;
  productionUrl: string | null;
  demoSessionId: string;
  simulatedFailureStepKey: string | null;
  /** Label suffix naming the open PR's step_3, e.g. "stripe.createRefund". */
  failureStepLabel: string;
  driftEnabled: boolean;
  busy: boolean;
  onToggleFailure: (enabled: boolean) => Promise<void> | void;
  onToggleDrift: (enabled: boolean) => Promise<void> | void;
  onResetSandbox: () => void;
}

const productionForSessionRef = makeFunctionReference<
  "query",
  { demoSessionId: string },
  Array<{ fields: Record<string, unknown>; baseline: Record<string, unknown> }>
>("sandboxProduction:getForSession");

/** Says that production no longer matches what the agent saw. */
export function ProductionChangedNotice({
  demoSessionId,
}: {
  demoSessionId: string;
}) {
  const records = useQuery(productionForSessionRef, { demoSessionId });
  const changed = (records ?? []).some((record) =>
    Object.entries(record.baseline).some(
      ([field, value]) =>
        JSON.stringify(value) !== JSON.stringify(record.fields[field]),
    ),
  );
  if (!changed) return null;
  return (
    <div role="status" className="border-l border-role-production px-4 py-2">
      <p className="text-review font-medium text-role-production">
        Production changed
      </p>
      <p className="text-support text-ink-body">
        Approve the pull request and see what Sikto does.
      </p>
    </div>
  );
}

export function ProductionQr({ url }: { url: string }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const absoluteUrl = origin ? `${origin}${url}` : url;
  const qr = useMemo(() => qrSvg(absoluteUrl), [absoluteUrl]);
  if (!qr) return null;
  return (
    <div
      role="img"
      aria-label="QR code that opens production on your phone"
      className="size-24 shrink-0 bg-white p-1"
      // The SVG is generated locally from a plain URL, never from external HTML.
      dangerouslySetInnerHTML={{ __html: qr.svg }}
    />
  );
}

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex w-full gap-3 py-3 text-left disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-review font-medium text-ink-primary">{label}</span>
        <span className="text-support text-ink-muted">{hint}</span>
      </span>
      <span
        aria-hidden="true"
        className={`flex h-6 w-11 shrink-0 items-center rounded-full border p-[3px] ${
          checked ? "border-ink-primary bg-ink-primary" : "border-line-control"
        }`}
      >
        <span
          className={`size-4 rounded-full transition-[translate] duration-[var(--ds-duration-press)] motion-reduce:transition-none ${
            checked ? "translate-x-5 bg-ink-on-slab" : "bg-ink-muted"
          }`}
        />
      </span>
    </button>
  );
}

export function DemoControls(props: DemoControlsProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  return (
    <div className="relative flex flex-col items-end gap-3">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 items-center gap-2 text-review font-medium text-ink-primary hover:underline"
      >
        Demo controls
        <svg
          aria-hidden="true"
          viewBox="0 0 8 4"
          className={`h-1 w-2 overflow-visible fill-none stroke-current stroke-[1.5] ${open ? "rotate-180" : ""}`}
        >
          <path d="m0 0 4 4 4-4" />
        </svg>
      </button>

      {convexUrl && props.demoSessionId ? (
        <div className="w-full empty:hidden">
          <ProductionChangedNotice demoSessionId={props.demoSessionId} />
        </div>
      ) : null}

      {open ? (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={close}
            className="fixed inset-0 z-50 bg-surface-scrim lg:bg-transparent"
          />
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Demo controls"
            tabIndex={-1}
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto border-t border-line-control bg-surface-raised p-4 outline-none lg:absolute lg:inset-x-auto lg:bottom-auto lg:right-0 lg:top-12 lg:max-h-none lg:w-[480px] lg:rounded-panel lg:border lg:p-6"
          >
            <DemoControlsPanel {...props} onClose={close} />
          </div>
        </>
      ) : null}
    </div>
  );
}

function DemoControlsPanel({
  onClose,
  ...props
}: DemoControlsProps & { onClose: () => void }) {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  const { busy, error, rerunBillingAgent } = useOpenCase(null);
  const isHedra = props.failureStepLabel.startsWith("hedra");
  const disabled = props.busy || busy !== null;

  return (
    <>
      <div className="flex items-center gap-4">
        <p className="flex-1 text-body font-medium text-ink-primary">
          Demo controls
        </p>
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 text-review font-medium text-ink-primary hover:underline"
        >
          Close
        </button>
      </div>
      <p className="pb-3 text-support text-ink-body">
        These only change this demo.
      </p>

      {props.productionUrl && convexUrl ? (
        <div className="flex items-center gap-4 py-4">
          <ProductionQr url={props.productionUrl} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-review font-medium text-ink-primary">
              Change production as another person
            </p>
            <p className="text-support text-ink-body">
              Scan with your phone, or open it in a new tab.
            </p>
            <a
              href={props.productionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 items-center self-start text-review font-medium text-ink-primary hover:underline"
            >
              Open production
            </a>
          </div>
        </div>
      ) : null}

      <div className="border-y border-line-hairline py-2">
        <Toggle
          label="Change production for me"
          hint="The same change, without opening the other page"
          checked={props.driftEnabled}
          disabled={disabled}
          onChange={(checked) => void props.onToggleDrift(checked)}
        />
        <Toggle
          label={isHedra ? "Make the voice-over fail" : "Make the refund fail"}
          hint={
            isHedra
              ? "The video and the image are still made"
              : "The email after it is not sent"
          }
          checked={props.simulatedFailureStepKey === "step_3"}
          disabled={disabled}
          onChange={(checked) => void props.onToggleFailure(checked)}
        />
      </div>

      <HedraKeyForm
        hedra={props.hedra}
        simulatedEstimate={props.simulatedHedraEstimate}
      />

      {error ? (
        <p role="alert" className="pb-2 text-review text-role-permanent">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2 pt-2">
        {convexUrl ? (
          <Button
            variant="secondary"
            className="flex-1"
            disabled={disabled}
            onClick={() => void rerunBillingAgent(props.simulatedFailureStepKey)}
          >
            {busy === "rerun" ? "Running…" : "Run agent again"}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          className="flex-1"
          disabled={disabled}
          onClick={() => {
            props.onResetSandbox();
            onClose();
          }}
        >
          Reset demo
        </Button>
      </div>
    </>
  );
}
