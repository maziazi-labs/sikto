import { Tag } from "@sikto/ui";

export interface ScenarioPickerProps {
  busy: "hedra" | "billing" | null;
  onOpenHedra: () => void;
  onOpenBilling: () => void;
}

const primaryButtonClass =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control bg-ink-primary px-4 py-2 text-body font-medium text-ink-on-slab";
const secondaryButtonClass =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-line-control bg-surface-raised px-4 py-2 text-body font-medium text-ink-primary";

export function ScenarioPicker({ busy, onOpenHedra, onOpenBilling }: ScenarioPickerProps) {
  const disabled = busy !== null;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <button
        type="button"
        disabled={disabled}
        onClick={onOpenHedra}
        aria-label="Open the Hedra campaign"
        className="group flex w-full flex-col gap-3 rounded-panel border border-role-agent/60 bg-surface-raised p-5 text-left text-ink-body shadow-lg transition hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="flex items-center justify-between gap-2">
          <span className="text-lg font-semibold text-ink-primary">
            Hedra campaign
          </span>
          <Tag tone="agent">Start here</Tag>
        </span>
        <span className="text-sm leading-relaxed">
          Stage a video, an image and a voice-over. See the estimated cost, edit
          the prompts, then approve.
        </span>
        <span className="flex flex-wrap items-baseline gap-2 font-mono text-xs text-ink-muted">
          <span className="text-base text-ink-primary">$3.32</span>
          <span>3 paid jobs</span>
        </span>
        <span className={`${primaryButtonClass} mt-auto w-full sm:w-auto`}>
          {busy === "hedra" ? "Opening…" : "Open the Hedra campaign"}
        </span>
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={onOpenBilling}
        aria-label="Open the billing incident"
        className="group flex w-full flex-col gap-3 rounded-panel border border-line-hairline bg-surface-canvas p-5 text-left text-ink-body transition hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="text-lg font-semibold text-ink-primary">
          Double-billing incident
        </span>
        <span className="text-sm leading-relaxed">
          Stage a plan change, an issue update, a refund and an email. See what
          happens when production changes.
        </span>
        <span className="flex flex-wrap items-baseline gap-2 font-mono text-xs text-ink-muted">
          <span className="text-base text-ink-primary">$99</span>
          <span>4 steps, 1 refund</span>
        </span>
        <span className={`${secondaryButtonClass} mt-auto w-full sm:w-auto`}>
          {busy === "billing" ? "Opening…" : "Open the billing incident"}
        </span>
      </button>
    </div>
  );
}
