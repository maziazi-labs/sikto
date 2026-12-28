import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { cx } from "../lib/cx";
import type { SiktoRealtimeEvent, SiktoTransport } from "../transport";
import type { ChangeSetKind, ChangeSetStatus } from "../types";

/** Steps of the 60-second guide, in the order a visitor follows them. */
export const GUIDE_STEPS = [
  "The agent opened a pull request",
  "Check the steps",
  "Change production",
  "Approve and watch",
] as const;

/** `sessionStorage` key that keeps the strip hidden for the browser session. */
export const GUIDE_HIDDEN_STORAGE_KEY = "sikto.guide-hidden";

export type GuideScenario = "hedra" | "double-billing";

const PRODUCTION_TARGET: Record<GuideScenario, string> = {
  hedra: "the wallet balance",
  "double-billing": "the refund",
};

export interface GuideStripProps {
  /** Id of the open pull request; events for other PRs are ignored. */
  changeSetId?: string;
  /** Transport to follow; matching realtime events advance the strip. */
  transport?: Pick<SiktoTransport, "subscribe">;
  /** `hedra` changes the wallet balance, `double-billing` changes the refund. */
  scenario?: GuideScenario;
  /** Pull request kind; Recovery and Revert PRs never show the guide. */
  kind?: ChangeSetKind;
  /** Pull request status; the guide hides once the merge ended or stopped. */
  status?: ChangeSetStatus;
  /** Plan revision; an edit or leave-out (above 1) completes step 2. */
  revision?: number;
  /** Production changed for this PR, completing step 3. */
  productionChanged?: boolean;
  /** Production page opened by the QR code; step 3 links to it. */
  productionUrl?: string | null;
  className?: string;
}

const HIDDEN_EVENT = "sikto:guide-hidden";

function readHidden(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(GUIDE_HIDDEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribeHidden(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(HIDDEN_EVENT, listener);
  return () => window.removeEventListener(HIDDEN_EVENT, listener);
}

function getServerHiddenSnapshot(): boolean {
  return false;
}

function hideForSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(GUIDE_HIDDEN_STORAGE_KEY, "1");
  } catch {
    // Private mode or a full quota: the in-memory state still hides it.
  }
  window.dispatchEvent(new Event(HIDDEN_EVENT));
}

function settledStep(
  revision: number | undefined,
  productionChanged: boolean | undefined,
  status: ChangeSetStatus | undefined,
): number {
  if (status === "COMMITTING" || productionChanged) return 4;
  if (revision !== undefined && revision > 1) return 3;
  return 2;
}

function stepForEvent(event: SiktoRealtimeEvent): number | null {
  switch (event.type) {
    case "STEP_STATUS":
    case "AUDIT_APPENDED":
      return 3;
    case "CONFLICT":
    case "HANDLE_RESOLVED":
      return 4;
    default:
      return null;
  }
}

function CheckIcon() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="11"
      viewBox="0 0 14 11"
      fill="none"
      className="block shrink-0"
    >
      <path
        transform="matrix(1 0 0 1 1 1)"
        d="M0 5L4 9L12 0"
        fill="none"
        stroke="var(--ds-ink-muted)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function controlHint(index: number, scenario: GuideScenario): string | null {
  if (index === 1) {
    return "Read them. You can leave a step out, or edit an email or a prompt.";
  }
  if (index === 2) {
    return `Play the teammate, or open production and change ${PRODUCTION_TARGET[scenario]}.`;
  }
  if (index === 3) return "Use the Approve button at the bottom of the page.";
  return null;
}

/**
 * Four-step guide strip above the `/review` title.
 *
 * Step 1 is done when a pull request is open, so the strip starts at step 2.
 * A matching transport event advances it: an edit or leave-out completes step
 * 2 (`STEP_STATUS` or `AUDIT_APPENDED`), and an approve or merge completes
 * step 3 (`CONFLICT` or `HANDLE_RESOLVED`). A reactive `productionChanged`
 * signal completes step 3 as soon as production changes. The visitor can hide
 * it for the rest of the browser session. On a 390 px phone it collapses to
 * the current step and its count; step 3 links to the production page opened
 * through the QR code and names the record to change in each case.
 */
export function GuideStrip(props: GuideStripProps) {
  const {
    changeSetId,
    transport,
    scenario = "double-billing",
    kind = "NORMAL",
    status,
    revision,
    productionChanged,
    productionUrl,
    className,
  } = props;

  const storedHidden = useSyncExternalStore(
    subscribeHidden,
    readHidden,
    getServerHiddenSnapshot,
  );
  const [hiddenInMemory, setHiddenInMemory] = useState(false);
  const [step, setStep] = useState(() =>
    settledStep(revision, productionChanged, status),
  );
  const hidden = hiddenInMemory || storedHidden;

  const changeSetRef = useRef(changeSetId);
  useEffect(() => {
    const settled = settledStep(revision, productionChanged, status);
    if (changeSetRef.current !== changeSetId) {
      changeSetRef.current = changeSetId;
      setStep(settled);
      return;
    }
    setStep((current) => Math.max(current, settled));
  }, [changeSetId, productionChanged, revision, status]);

  useEffect(() => {
    if (!changeSetId || !transport?.subscribe) return;
    return transport.subscribe((event) => {
      if (event.changeSetId !== changeSetId) return;
      const next = stepForEvent(event);
      if (next === null) return;
      setStep((current) => Math.max(current, next));
    });
  }, [changeSetId, transport]);

  if (hidden) return null;
  if (kind !== "NORMAL") return null;
  if (status !== undefined && status !== "OPEN" && status !== "COMMITTING") {
    return null;
  }

  const total = GUIDE_STEPS.length;
  const currentIndex = Math.min(Math.max(step, 1), total) - 1;

  function hide() {
    setHiddenInMemory(true);
    hideForSession();
  }

  function stepLabel(index: number): ReactNode {
    const text = GUIDE_STEPS[index];
    if (!text) return null;
    const hint = controlHint(index, scenario);
    if (index === 2 && productionUrl) {
      return (
        <a
          href={productionUrl}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={hint ? `${text}: ${hint}` : text}
          className="text-inherit underline-offset-2 hover:underline"
        >
          {text}
        </a>
      );
    }
    if (!hint) return text;
    return (
      <>
        {text}
        <span className="sr-only"> {hint}</span>
      </>
    );
  }

  return (
    <section
      aria-label="Guide"
      data-testid="guide-strip"
      data-guide-current={step}
      data-production-target={scenario === "hedra" ? "wallet" : "refund"}
      className={cx(
        "flex min-h-12 w-full flex-row items-center gap-3 bg-surface-raised px-4 py-1 lg:gap-8 lg:px-6",
        className,
      )}
    >
      <p className="text-support text-ink-muted lg:hidden">
        {step} of {total}
      </p>
      <p className="min-w-0 flex-1 text-support font-medium leading-[1.5] text-ink-primary lg:hidden">
        {stepLabel(currentIndex)}
      </p>

      <ol
        aria-label="Guide steps"
        className="hidden flex-1 flex-row items-center gap-8 lg:flex"
      >
        {GUIDE_STEPS.map((label, index) => {
          const position = index + 1;
          const state =
            position < step
              ? "done"
              : position === step
                ? "current"
                : "upcoming";
          return (
            <li
              key={label}
              data-guide-step={position}
              data-guide-state={state}
              aria-current={state === "current" ? "step" : undefined}
              className="flex min-w-0 flex-row items-center gap-2"
            >
              {state === "done" ? (
                <CheckIcon />
              ) : (
                <span
                  aria-hidden="true"
                  className={cx(
                    "text-support font-medium leading-[1.5]",
                    state === "current"
                      ? "text-ink-primary"
                      : "text-ink-muted",
                  )}
                >
                  {position}
                </span>
              )}
              <span
                className={cx(
                  "text-support leading-[1.5]",
                  state === "current"
                    ? "font-medium text-ink-primary"
                    : "text-ink-muted",
                )}
              >
                {stepLabel(index)}
              </span>
            </li>
          );
        })}
      </ol>

      <button
        type="button"
        onClick={hide}
        aria-label="Hide guide"
        className="inline-flex min-h-11 shrink-0 items-center text-review font-medium text-ink-primary hover:underline"
      >
        <span aria-hidden="true" className="hidden lg:inline">
          Hide guide
        </span>
        <span aria-hidden="true" className="lg:hidden">
          Hide
        </span>
      </button>
    </section>
  );
}
