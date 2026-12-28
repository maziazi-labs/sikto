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
      id: "billing",
      title: "The $99 refund",
      note: "Start here",
      text: "An agent fixes a double charge in four steps, and one of them is a refund. Play the teammate who refunds it first, then approve.",
      amount: "$99",
      facts: "4 steps, 1 refund",
      label: "Open the $99 refund",
      onOpen: onOpenBilling,
    },
    {
      id: "hedra",
      title: "The Hedra ad campaign",
      note: null,
      text: "An agent plans a video, an image and a voice-over on Hedra. See the price and edit the prompts before any paid job starts.",
      amount: "$1.67",
      facts: "3 paid jobs, simulated",
      label: "Open the Hedra campaign",
      onOpen: onOpenHedra,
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
              {opening === item.id ? "The agent is planning…" : item.label}
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}
