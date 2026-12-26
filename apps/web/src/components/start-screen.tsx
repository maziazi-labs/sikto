import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useConvex } from "convex/react";

import { runHedraAgent } from "../lib/agent-server";
import { ConvexTransport } from "../lib/convex-transport";
import { useDemoSessionId } from "../lib/use-sandbox";
import { readHedraKey } from "../lib/hedra-key";
import { ScenarioPicker } from "./scenario-picker";

const SLABS = [
  {
    label: "When the agent looked",
    value: "$0",
    className: "bg-ink-primary text-ink-on-slab",
  },
  {
    label: "Production now",
    value: "$99",
    className: "bg-role-production text-ink-on-slab",
  },
  {
    label: "The agent wants",
    value: "$99",
    className: "bg-surface-raised text-ink-primary border border-line-hairline",
  },
] as const;

export function StartScreen() {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  return convexUrl ? <ConvexStartScreen /> : <StartScreenContent convex={null} />;
}

function ConvexStartScreen() {
  const convex = useConvex();
  return <StartScreenContent convex={convex} />;
}

function StartScreenContent({
  convex,
}: {
  convex: ReturnType<typeof useConvex> | null;
}) {
  const navigate = useNavigate();
  const { demoSessionId } = useDemoSessionId();
  const [busy, setBusy] = useState<"hedra" | "billing" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function openHedra() {
    setBusy("hedra");
    setError(null);
    try {
      const apiKey = readHedraKey() ?? undefined;
      const result = await runHedraAgent({
        data: {
          demoSessionId: demoSessionId || "anonymous",
          brief: "Hedra campaign",
          ...(apiKey ? { apiKey } : {}),
        },
      });
      await navigate({
        to: "/review",
        search: result.changeSetId
          ? { changeSetId: result.changeSetId }
          : {},
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(null);
    }
  }

  async function openBilling() {
    setBusy("billing");
    setError(null);
    try {
      let changeSetId: string | undefined;
      if (convex && demoSessionId) {
        const transport = new ConvexTransport(
          {
            list: undefined,
            bundle: undefined,
            invokeMutation: (ref, args) =>
              convex.mutation(ref as Parameters<typeof convex.mutation>[0], args as never),
          },
          { sessionId: demoSessionId, demoSessionId },
        );
        changeSetId = await transport.seedScenario(
          demoSessionId,
          "double-billing",
        );
      }
      await navigate({
        to: "/review",
        search: changeSetId ? { changeSetId } : {},
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(null);
    }
  }

  return (
    <div className="-mx-4 -my-8 bg-surface-canvas px-4 py-8 text-ink-body sm:px-6">
      <div className="mx-auto w-full max-w-6xl space-y-8">
        <header className="space-y-4">
          <h1 className="max-w-4xl text-[32px] font-semibold leading-[1.1] tracking-tight text-ink-primary md:text-[64px]">
            Review AI agent writes before they spend money or mutate production.
          </h1>
        </header>

        <ScenarioPicker busy={busy} onOpenHedra={openHedra} onOpenBilling={openBilling} />

        {error ? (
          <p
            role="alert"
            className="rounded-panel border border-role-permanent/50 bg-surface-raised px-4 py-3 text-sm text-role-permanent"
          >
            {error}
          </p>
        ) : null}

        <p className="text-sm text-ink-muted">
          No sign-up and no API key. Costs are simulated and nothing here touches
          a real account.
        </p>

        <section className="space-y-4 pt-2" aria-labelledby="start-slabs-heading">
          <h2
            id="start-slabs-heading"
            className="text-[26px] font-semibold text-ink-primary"
          >
            Production can change while an agent plans
          </h2>
          <p className="max-w-3xl text-sm text-ink-body">
            In the billing case, a teammate refunds the customer first. The
            agent does not know.
          </p>

          <div className="grid gap-3 md:grid-cols-3">
            {SLABS.map((slab) => (
              <div
                key={slab.label}
                className={`flex min-h-[120px] flex-col justify-between gap-6 rounded-panel p-5 md:min-h-[160px] ${slab.className}`}
              >
                <span className="text-sm font-medium">{slab.label}</span>
                <span className="text-[40px] font-semibold leading-none md:text-[48px]">
                  {slab.value}
                </span>
              </div>
            ))}
          </div>

          <p className="text-sm font-medium text-role-permanent">
            Without Sikto: the plan changes, then the refund fails.
          </p>
          <p className="text-sm text-ink-primary">
            With Sikto: the merge stops before anything is sent.
          </p>
        </section>

        <section className="space-y-2 border-t border-line-hairline pt-6">
          <h2 className="text-[26px] font-semibold text-ink-primary">
            You decide before it runs
          </h2>
          <p className="max-w-3xl text-sm text-ink-body">
            Every agent write is staged as a pull request. Review the semantic
            diff, leave a step out, and cross the irreversible barrier
            deliberately.
          </p>
        </section>
      </div>
    </div>
  );
}
