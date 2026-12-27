import { Button } from "@sikto/ui";

export interface ScenarioPickerProps {
  busy: boolean;
  /** The case that is being opened, if any. */
  opening: string | null;
  onOpenHedra: () => void;
  onOpenBilling: () => void;
}

export function ScenarioPicker({
  busy,
  opening,
  onOpenHedra,
  onOpenBilling,
}: ScenarioPickerProps) {
  const cases = [
    {
      id: "hedra",
      title: "Hedra campaign",
      note: "Start here",
      text: "Stage a video, an image and a voice-over. See the estimated cost, edit the prompts, then approve.",
      amount: "$3.32",
      facts: "3 paid jobs",
      label: "Open the Hedra campaign",
      onOpen: onOpenHedra,
    },
    {
      id: "billing",
      title: "Double-billing incident",
      note: null,
      text: "Stage a plan change, an issue update, a refund and an email. See what happens when production changes.",
      amount: "$99",
      facts: "4 steps, 1 refund",
      label: "Open the billing incident",
      onOpen: onOpenBilling,
    },
  ] as const;

  return (
    <div className="grid border-y border-line-hairline lg:grid-cols-2">
      {cases.map((item, index) => (
        <section
          key={item.id}
          aria-labelledby={`case-${item.id}`}
          className={`flex flex-col gap-3 px-4 pb-5 pt-4 lg:justify-between lg:gap-6 lg:px-12 lg:py-8 ${
            index === 0
              ? "bg-surface-raised"
              : "border-t border-line-hairline lg:border-l lg:border-t-0"
          }`}
        >
          <div className="flex flex-col gap-1 lg:gap-2">
            <div className="flex items-center gap-3">
              <h2
                id={`case-${item.id}`}
                className="text-title font-medium leading-tight tracking-[-0.01em] text-ink-primary"
              >
                {item.title}
              </h2>
              {item.note ? (
                <p className="text-support font-medium text-ink-muted">
                  {item.note}
                </p>
              ) : null}
            </div>
            <p className="text-review text-ink-body lg:text-body">{item.text}</p>
          </div>
          <div className="flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-title font-medium leading-tight tracking-[-0.01em] text-role-agent">
                {item.amount}
              </p>
              <p className="text-support text-ink-muted">{item.facts}</p>
            </div>
            <Button
              variant={index === 0 ? "primary" : "secondary"}
              disabled={busy}
              onClick={item.onOpen}
            >
              {opening === item.id ? "Opening…" : item.label}
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}
