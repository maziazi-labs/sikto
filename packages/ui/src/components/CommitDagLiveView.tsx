import { useMemo } from "react";

import { cx } from "../lib/cx";
import { isSimulatedOutput } from "../lib/step-copy";
import type { DagStep, HandleResolution } from "../models";
import { StepStatusBadge, TierBadge } from "./Badges";

export interface CommitDagLiveViewProps {
  /** Steps of the commit DAG; rendered in `orderIndex` order. */
  steps: DagStep[];
  /** Symbolic handle resolutions observed while the DAG executed. */
  resolutions?: HandleResolution[];
  className?: string;
}

type OutputPreviewKind = "image" | "video" | "audio" | "link" | "simulated";

function outputPreviewKind(step: DagStep): OutputPreviewKind {
  // A simulated job made no file, so there is nothing to load.
  if (isSimulatedOutput(step.outputUrl)) return "simulated";
  const contentType = (step.outputContentType ?? "").toLowerCase();
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  const path = (step.outputUrl ?? "").toLowerCase().split(/[?#]/)[0] ?? "";
  if (/\.(png|jpe?g|gif|webp|avif|svg)$/.test(path)) return "image";
  if (/\.(mp4|webm|mov|m4v)$/.test(path)) return "video";
  if (/\.(mp3|wav|ogg|m4a)$/.test(path)) return "audio";
  return "link";
}

/**
 * Live view of the commit DAG.
 *
 * Shows the execution status of every step, the symbolic-to-production
 * resolution (`staged://stripe/refund/01J…` → `re_live_9918`), and the
 * generated output preview for media steps (Hedra video/image/audio).
 */
export function CommitDagLiveView(props: CommitDagLiveViewProps) {
  const { steps, resolutions = [], className } = props;

  const ordered = useMemo(
    () => [...steps].sort((a, b) => a.orderIndex - b.orderIndex),
    [steps],
  );

  const resolutionByStep = useMemo(() => {
    const map = new Map<string, HandleResolution>();
    for (const resolution of resolutions) {
      map.set(resolution.stepKey, resolution);
    }
    return map;
  }, [resolutions]);

  return (
    <section
      className={cx(
        "overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950",
        className,
      )}
      aria-label="Commit DAG live view"
    >
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <h3 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Commit DAG
        </h3>
        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
          {ordered.length} steps
        </span>
      </header>

      <ol className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {ordered.map((step) => {
          const resolution = resolutionByStep.get(step.stepKey);
          const previewKind = step.outputUrl ? outputPreviewKind(step) : undefined;
          return (
            <li key={step.stepKey} className="flex flex-col gap-1.5 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-step-key={step.stepKey}
                  className="font-mono text-[11px] font-semibold text-zinc-500 dark:text-zinc-400"
                >
                  {step.stepKey}
                </span>
                <StepStatusBadge status={step.status} />
                <TierBadge tier={step.reversibilityTier} short />
                <span className="truncate text-[12px] text-zinc-700 dark:text-zinc-300">
                  {step.connector}.{step.action}
                </span>
              </div>

              {step.dependsOnStepKeys.length > 0 ? (
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  depends on {step.dependsOnStepKeys.join(", ")}
                </p>
              ) : null}

              {step.symbolicHandle || resolution ? (
                <p className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {resolution?.from ?? step.symbolicHandle}
                  </span>
                  <span aria-hidden="true" className="text-zinc-400">
                    →
                  </span>
                  <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 ring-1 ring-inset ring-emerald-500/25 dark:text-emerald-300">
                    {resolution?.to ?? step.productionResourceId ?? "pending"}
                  </span>
                </p>
              ) : null}

              {step.hedraJobId ? (
                <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                  job {step.hedraJobId}
                  {step.hedraJobStatus ? ` · ${step.hedraJobStatus}` : ""}
                </p>
              ) : null}

              {step.outputUrl && previewKind ? (
                <figure
                  data-output-url={step.outputUrl}
                  data-output-kind={previewKind}
                  className="flex flex-col gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 p-2 dark:border-zinc-800 dark:bg-zinc-900"
                >
                  {previewKind === "image" ? (
                    <img
                      src={step.outputUrl}
                      alt={`${step.stepKey} output`}
                      loading="lazy"
                      className="max-h-64 w-auto rounded object-contain"
                    />
                  ) : null}
                  {previewKind === "video" ? (
                    <video
                      src={step.outputUrl}
                      controls
                      preload="metadata"
                      aria-label={`${step.stepKey} output`}
                      className="max-h-64 w-full rounded"
                    />
                  ) : null}
                  {previewKind === "audio" ? (
                    <audio
                      src={step.outputUrl}
                      controls
                      preload="metadata"
                      aria-label={`${step.stepKey} output`}
                      className="w-full"
                    />
                  ) : null}
                  <figcaption className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                    {previewKind === "simulated" ? (
                      "Simulated run: no file was made."
                    ) : (
                      <a
                        href={step.outputUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-200"
                      >
                        {step.outputUrl}
                      </a>
                    )}
                  </figcaption>
                </figure>
              ) : null}

              {step.errorSummary ? (
                <p className="text-[11px] text-red-600 dark:text-red-400">{step.errorSummary}</p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
