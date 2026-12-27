import type { CSSProperties } from "react";

import { cx } from "../lib/cx";
import { MoneyValue } from "./MoneyValue";

export interface Slab {
  label: string;
  value: string;
}

export interface SlabsProps {
  /** What the agent read when it planned. */
  seen: Slab;
  /** What production says now. */
  production: Slab;
  /** What the agent wants to write. */
  agent: Slab;
  /** Production changed: its slab is amber and out of line. */
  slipped?: boolean;
  className?: string;
}

const SLAB =
  "flex min-h-18 w-[calc(100%-1.5rem)] items-center justify-between gap-4 px-4 text-ink-on-slab lg:min-h-64 lg:w-full lg:flex-col lg:items-stretch lg:py-6 lg:px-[clamp(1.5rem,3.4vw,3rem)]";

/** Average IBM Plex Sans character width in em, rounded up. */
const CHARACTER_EM = 0.62;

function SlabWords({ slab, roll = false }: { slab: Slab; roll?: boolean }) {
  return (
    <>
      <p className="shrink-0 text-review font-medium leading-normal lg:text-title lg:leading-tight lg:tracking-[-0.01em]">
        {slab.label}
      </p>
      <div className="@container min-w-0 flex-1 text-right lg:flex-none lg:text-left">
        <p
          className="whitespace-nowrap text-[length:min(var(--ds-text-value-phone),var(--slab-fit))] font-medium leading-none tracking-[-0.02em] lg:text-[length:min(var(--ds-text-value-hero),var(--slab-fit))]"
          style={
            {
              "--slab-fit": `calc(100cqw / ${(Math.max(slab.value.length, 1) * CHARACTER_EM).toFixed(2)})`,
            } as CSSProperties
          }
        >
          {roll ? <MoneyValue value={slab.value} /> : slab.value}
        </p>
      </div>
    </>
  );
}

/**
 * The three values of a change as joined slabs. When production changed, its
 * slab turns amber and slips out of line: down on a wide screen, sideways on a
 * phone. The position says it as well as the colour.
 */
export function Slabs({
  seen,
  production,
  agent,
  slipped = false,
  className,
}: SlabsProps) {
  return (
    <div
      className={cx(
        "flex flex-col overflow-hidden lg:flex-row lg:pb-12",
        className,
      )}
      data-slipped={slipped}
    >
      <div className={cx(SLAB, "bg-ink-primary")}>
        <SlabWords slab={seen} />
      </div>
      <div
        data-slab="production"
        className={cx(
          SLAB,
          "transition-[translate,background-color] duration-[var(--ds-duration-slip)] ease-out motion-reduce:transition-none",
          slipped
            ? "translate-x-6 bg-role-production lg:translate-x-0 lg:translate-y-12"
            : "bg-ink-primary",
        )}
      >
        <SlabWords slab={production} roll />
      </div>
      <div className={cx(SLAB, "bg-role-agent")}>
        <SlabWords slab={agent} />
      </div>
    </div>
  );
}
