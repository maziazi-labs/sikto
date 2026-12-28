import { Button } from "@sikto/ui";

import type { DemoCase } from "../lib/teammate-change";

const COPY = {
  "double-billing": {
    ready:
      "While this waits for you, someone in support refunds the same $99 in Stripe. The agent does not know.",
    action: "Refund it as the teammate",
    changed:
      "A teammate already refunded the $99. The agent still wants to refund it. Approve the pull request and see what Sikto does.",
  },
  hedra: {
    ready:
      "While this waits for you, someone else spends the wallet, from $20.00 down to $1.50. The agent does not know.",
    action: "Spend it as the teammate",
    changed:
      "A teammate spent the wallet and $1.50 is left. Approve the pull request and see what Sikto does.",
  },
} as const;

/** One click that changes production behind the agent's back. */
export function TeammateCard({
  demoCase,
  state,
  busy,
  onChange,
}: {
  demoCase: DemoCase;
  state: "ready" | "changed";
  busy: boolean;
  onChange: () => void;
}) {
  const copy = COPY[demoCase];
  if (state === "changed") {
    return (
      <div role="status" className="border-l border-role-production px-4 py-2">
        <p className="text-review font-medium text-role-production">
          Production changed
        </p>
        <p className="text-review text-ink-body">{copy.changed}</p>
      </div>
    );
  }
  return (
    <section
      aria-labelledby="teammate-heading"
      className="flex flex-col gap-3 border-l border-line-control px-4 py-2 lg:flex-row lg:items-center lg:gap-6"
    >
      <div className="min-w-0 flex-1">
        <h2
          id="teammate-heading"
          className="text-review font-medium text-ink-primary"
        >
          Now play the teammate
        </h2>
        <p className="text-review text-ink-body">{copy.ready}</p>
      </div>
      <Button variant="secondary" disabled={busy} onClick={onChange}>
        {busy ? "Changing…" : copy.action}
      </Button>
    </section>
  );
}
