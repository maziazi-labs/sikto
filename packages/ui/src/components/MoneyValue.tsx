import "number-flow";
import type NumberFlow from "number-flow";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { cx } from "../lib/cx";

export interface MoneyValueProps {
  /**
   * Formatted USD text, e.g. `$99` or `$1.50`. Text that is not a USD amount
   * renders unchanged.
   */
  value: string;
  className?: string;
}

const USD_AMOUNT = /^\$([0-9][0-9,]*(?:\.([0-9]+))?)$/;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function parseUsd(value: string): { amount: number; decimals: number } | null {
  const match = USD_AMOUNT.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]!.replace(/,/g, ""));
  if (!Number.isFinite(amount)) return null;
  return { amount, decimals: match[2]?.length ?? 0 };
}

function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener?.("change", onChange);
  return () => query.removeEventListener?.("change", onChange);
}

function canAnimateNow(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  if (typeof Element === "undefined" || typeof Element.prototype.animate !== "function") {
    return false;
  }
  if (typeof customElements === "undefined" || !customElements.get("number-flow")) {
    return false;
  }
  return !window.matchMedia(REDUCED_MOTION).matches;
}

/**
 * `[MOT-02]` A USD value whose digits roll when it changes, using NumberFlow.
 *
 * It renders plain text when animation is not supported or when the person
 * asked for reduced motion, so every state stays readable without movement.
 */
export function MoneyValue({ value, className }: MoneyValueProps) {
  const canAnimate = useSyncExternalStore(
    subscribeReducedMotion,
    canAnimateNow,
    () => false,
  );
  const parsed = parseUsd(value);
  const animate = canAnimate && parsed !== null;
  const hostRef = useRef<HTMLSpanElement>(null);
  const flowRef = useRef<NumberFlow | null>(null);

  useEffect(() => {
    if (!animate) return;
    const host = hostRef.current;
    if (!host) return;
    const flow = document.createElement("number-flow") as NumberFlow;
    flowRef.current = flow;
    host.appendChild(flow);
    return () => {
      flow.remove();
      flowRef.current = null;
    };
  }, [animate]);

  useEffect(() => {
    if (!animate || !parsed) return;
    const flow = flowRef.current;
    if (!flow) return;
    flow.locales = "en-US";
    flow.numberPrefix = "$";
    flow.format = {
      minimumFractionDigits: parsed.decimals,
      maximumFractionDigits: parsed.decimals,
    };
    flow.update(parsed.amount);
  }, [animate, parsed?.amount, parsed?.decimals]);

  if (!animate || !parsed) {
    return <span className={className}>{value}</span>;
  }
  return <span ref={hostRef} className={cx("inline-block", className)} />;
}
