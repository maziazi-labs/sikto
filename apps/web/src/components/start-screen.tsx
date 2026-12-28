import { useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";

import { Button, Slabs } from "@sikto/ui";

import { useOpenCase } from "../lib/use-open-case";
import { Hatch } from "./hatch";
import { ReviewPreview } from "./review-preview";
import { ScenarioPicker } from "./scenario-picker";

/** How long the slabs stay in line before production slips. */
const IN_LINE_MS = 900;

export function StartScreen() {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  return convexUrl ? <ConvexStartScreen /> : <StartScreenContent convex={null} />;
}

function ConvexStartScreen() {
  const convex = useConvex();
  return <StartScreenContent convex={convex} />;
}

/** Slips once the slabs are on screen; at once when motion is reduced. */
function useSlip() {
  const ref = useRef<HTMLDivElement>(null);
  const [slipped, setSlipped] = useState(false);
  const [run, setRun] = useState(0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setSlipped(true);
      return;
    }
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        timer = window.setTimeout(() => setSlipped(true), IN_LINE_MS);
      },
      { threshold: 0.6 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [run]);

  const playAgain = () => {
    setSlipped(false);
    setRun((count) => count + 1);
  };
  return { ref, slipped, playAgain };
}

function StartScreenContent({
  convex,
}: {
  convex: ReturnType<typeof useConvex> | null;
}) {
  const { busy, error, openHedra, openBilling, startFresh } =
    useOpenCase(convex);
  const { ref, slipped, playAgain } = useSlip();

  return (
    <>
      <div className="px-4 pb-5 pt-4 lg:px-12 lg:py-10">
        <h1 className="max-w-[1200px] text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] text-ink-primary lg:text-headline lg:leading-[1.06]">
          Your AI agent is about to refund $99. Someone already did.
        </h1>
        <p className="max-w-[760px] pt-3 text-review text-ink-body lg:pt-4 lg:text-body">
          Sikto puts everything an agent wants to do into one pull request. It
          checks production again when you approve, and stops if something
          changed.
        </p>
      </div>

      <ScenarioPicker
        busy={busy !== null}
        opening={busy}
        onOpenHedra={() => void openHedra()}
        onOpenBilling={() => void openBilling()}
      />

      <div className="px-4 pt-4 lg:px-12">
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-4 pb-2 text-review text-role-permanent"
          >
            <span>The pull request did not open. {error}</span>
            <Button variant="secondary" onClick={startFresh}>
              Start a fresh demo
            </Button>
          </div>
        ) : null}
        <p className="text-support text-ink-muted lg:text-review">
          No sign-up and no API key. Accounts and charges are simulated; Hedra
          prices follow its public list.
        </p>
      </div>

      <section aria-labelledby="start-slabs-heading">
        <div className="flex flex-col gap-2 px-4 pb-5 pt-10 lg:px-12 lg:pb-8 lg:pt-14">
          <h2
            id="start-slabs-heading"
            className="text-title font-medium leading-tight tracking-[-0.01em] text-ink-primary"
          >
            Production can change while an agent plans
          </h2>
          <p className="text-body text-ink-body">
            In the billing case, a teammate refunds the customer first. The agent
            does not know.
          </p>
        </div>

        <div ref={ref}>
          <Slabs
            slipped={slipped}
            seen={{ label: "When the agent looked", value: "$0" }}
            production={{ label: "Production now", value: slipped ? "$99" : "$0" }}
            agent={{ label: "The agent wants", value: "$99" }}
          />
        </div>

        <div className="flex flex-col gap-5 px-4 pb-10 pt-5 lg:flex-row lg:items-center lg:gap-6 lg:px-12 lg:pb-14 lg:pt-6">
          <div
            className={`flex flex-1 gap-3 transition-opacity duration-[var(--ds-duration-base)] motion-reduce:transition-none ${
              slipped ? "" : "opacity-0"
            }`}
          >
            <Hatch className="mt-1 w-6 shrink-0" />
            <div className="text-body">
              <p className="font-medium text-role-permanent">
                Without Sikto: the plan changes, then the refund fails.
              </p>
              <p className="text-ink-body">
                With Sikto: the merge stops before anything is sent.
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-3 lg:flex-row-reverse">
            <Button
              variant="secondary"
              disabled={busy !== null}
              onClick={() => void openBilling()}
            >
              {busy === "billing" ? "Opening…" : "Review this pull request"}
            </Button>
            <button
              type="button"
              onClick={playAgain}
              className="min-h-11 self-start text-review font-medium text-ink-primary hover:underline lg:self-center"
            >
              Play again
            </button>
          </div>
        </div>
      </section>

      <section
        aria-labelledby="start-decide-heading"
        className="flex flex-col gap-6 border-t border-line-hairline pb-6 pt-8 lg:flex-row lg:gap-0 lg:py-14"
      >
        <div className="flex flex-col gap-3 px-4 text-body text-ink-body lg:w-1/3 lg:px-12">
          <h2
            id="start-decide-heading"
            className="text-title font-medium leading-tight tracking-[-0.01em] text-ink-primary"
          >
            You decide before it runs
          </h2>
          <p>
            The agent opens a pull request. Stripe, Linear and the customer see
            nothing until you approve it.
          </p>
          <p>
            Steps under the red line cannot be undone, so you hold the button to
            approve them.
          </p>
        </div>
        <ReviewPreview />
      </section>
    </>
  );
}
