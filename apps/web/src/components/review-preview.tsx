import { Hatch } from "./hatch";

const STEPS = [
  { title: "Change the plan", system: "Stripe", value: "$29" },
  { title: "Close the support issue", system: "Linear", value: "Done" },
  { title: "Refund the duplicate charge", system: "Stripe", value: "$99" },
  { title: "Email the customer", system: "Resend", value: "1 email" },
] as const;

/** Steps from here on cannot be undone. */
const FIRST_PERMANENT = 2;

/** A picture of the billing pull request, drawn in HTML. Nothing in it is a control. */
export function ReviewPreview() {
  return (
    <figure
      aria-label="Example of a pull request in Sikto"
      className="min-w-0 flex-1 overflow-hidden border-y border-line-hairline lg:mr-12 lg:rounded-panel lg:border"
    >
      <div className="flex items-center gap-3 bg-surface-raised px-4 py-3">
        <span className="flex min-h-8 items-center gap-2 rounded-control bg-role-agent px-3 text-review font-medium text-ink-on-slab">
          <svg
            aria-hidden="true"
            viewBox="0 0 14 14"
            className="size-3.5 overflow-visible fill-none stroke-current stroke-[1.5]"
          >
            <path d="M2 4L2 10M12 10L12 5C12 3.343 10.657 2 9 2L7 2M9 0L7 2L9 4M4 2C4 3.105 3.105 4 2 4C0.895 4 0 3.105 0 2C0 0.895 0.895 0 2 0C3.105 0 4 0.895 4 2ZM4 12C4 13.105 3.105 14 2 14C0.895 14 0 13.105 0 12C0 10.895 0.895 10 2 10C3.105 10 4 10.895 4 12ZM14 12C14 13.105 13.105 14 12 14C10.895 14 10 13.105 10 12C10 10.895 10.895 10 12 10C13.105 10 14 10.895 14 12Z" />
          </svg>
          Open
        </span>
        <p className="min-w-0 flex-1 text-review font-medium text-ink-primary">
          Downgrade Pro → Starter after double billing
        </p>
      </div>
      <ol className="py-2">
        {STEPS.map((step, index) => (
          <li key={step.title}>
            {index === FIRST_PERMANENT ? (
              <p className="flex items-center gap-3 px-4 py-2 text-support font-medium text-role-permanent">
                <Hatch className="w-6 shrink-0" />
                Cannot be undone after this line
                <Hatch className="flex-1" />
              </p>
            ) : null}
            <div className="flex gap-3 px-4 py-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line-control text-support font-medium text-ink-primary">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-review font-medium text-ink-primary">
                  {step.title}
                </p>
                <p className="text-support text-ink-muted">{step.system}</p>
              </div>
              <span className="text-review font-medium text-role-agent">
                {step.value}
              </span>
            </div>
          </li>
        ))}
      </ol>
      <figcaption className="bg-surface-raised px-4 py-3 text-support text-ink-body">
        Production is checked again before anything runs.
      </figcaption>
    </figure>
  );
}
