import { useEffect, useId, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";

import { cx } from "../lib/cx";
import type { DagStep } from "../models";
import type { ChangeSetStatus } from "../types";

/** Matches `duration.hold` in `design/tokens.json`. */
export const HOLD_DURATION_MS = 900;

/**
 * A reviewer only holds the approve button when the pull request has a step
 * that cannot be undone.
 */
export function needsHoldToApprove(
  steps: readonly Pick<DagStep, "reversibilityTier">[],
): boolean {
  return steps.some((step) => step.reversibilityTier === "IRREVERSIBLE_OUTBOX");
}

/** `[MOT-06]` Label of the approve control from the live PR status. */
export function approveLabel(
  status: ChangeSetStatus | undefined,
  needsHold: boolean,
): string {
  if (status === "MERGED") return "Merged";
  if (status === "COMMITTING") return "Merging…";
  return needsHold ? "Hold to approve" : "Approve";
}

export interface HoldButtonProps {
  /** Runs once when the hold completes, or after the second keyboard press. */
  onConfirm: () => void;
  /** Idle label; defaults to `Hold to approve`. */
  children?: ReactNode;
  /** Label while the pointer is down. */
  holdingLabel?: string;
  /** Label after the first keyboard or screen-reader press. */
  armedLabel?: string;
  disabled?: boolean;
  className?: string;
}

const BASE =
  "relative inline-flex min-h-11 touch-none select-none items-center justify-center overflow-hidden rounded-control border border-transparent bg-ink-primary px-4 py-[11px] text-body font-semibold leading-6 text-ink-on-slab transition-colors duration-[var(--ds-duration-press)] ease-out enabled:hover:bg-ink-body enabled:active:bg-ink-muted disabled:cursor-not-allowed disabled:border-line-hairline disabled:bg-transparent disabled:text-ink-muted";

/**
 * `[MOT-03]` Hold to approve. Press and hold for `duration.hold` (900 ms);
 * releasing early cancels. With a keyboard or screen reader, pressing twice
 * does the same. `[MOT-01]` Press feedback is CSS only.
 */
export function HoldButton({
  onConfirm,
  children,
  holdingLabel = "Keep holding",
  armedLabel = "Press again to approve",
  disabled = false,
  className,
}: HoldButtonProps) {
  const [phase, setPhase] = useState<"idle" | "holding" | "armed">("idle");
  const confirmRef = useRef(onConfirm);
  const hintId = useId();

  useEffect(() => {
    confirmRef.current = onConfirm;
  }, [onConfirm]);

  useEffect(() => {
    if (disabled && phase !== "idle") {
      setPhase("idle");
    }
  }, [disabled, phase]);

  useEffect(() => {
    if (phase !== "holding") return;
    const finish = () => {
      setPhase("idle");
      confirmRef.current();
    };
    const cancel = () => setPhase("idle");
    const timer = window.setTimeout(finish, HOLD_DURATION_MS);
    window.addEventListener("pointerup", cancel);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerup", cancel);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [phase]);

  function startHold(event: ReactPointerEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.button !== undefined && event.button !== 0) return;
    setPhase("holding");
  }

  function releaseHold() {
    setPhase((current) => (current === "holding" ? "idle" : current));
  }

  function handleClick(event: ReactMouseEvent<HTMLButtonElement>) {
    // Pointer presses are handled by the hold; only keyboard and
    // screen-reader activation arrive as a click without a pointer.
    if (event.detail !== 0 || disabled) return;
    if (phase === "armed") {
      setPhase("idle");
      confirmRef.current();
      return;
    }
    setPhase("armed");
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    // Ignore key repeat so a held Enter does not count as two presses.
    if (event.repeat) {
      event.preventDefault();
    }
  }

  const label =
    phase === "holding"
      ? holdingLabel
      : phase === "armed"
        ? armedLabel
        : (children ?? "Hold to approve");

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        disabled={disabled}
        onPointerDown={startHold}
        onPointerUp={releaseHold}
        onPointerCancel={releaseHold}
        onPointerLeave={releaseHold}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onBlur={() => setPhase((current) => (current === "armed" ? "idle" : current))}
        aria-describedby={hintId}
        data-state={phase}
        className={cx(BASE, className)}
      >
        <span
          aria-hidden="true"
          data-testid="hold-progress"
          className={cx(
            "absolute inset-y-0 left-0 w-full origin-left bg-role-production transition-transform ease-linear motion-reduce:hidden",
            phase === "holding" ? "scale-x-100" : "scale-x-0",
          )}
          style={{
            transitionDuration:
              phase === "holding" ? "var(--ds-duration-hold)" : "0ms",
          }}
        />
        <span className="relative">{label}</span>
      </button>
      <span id={hintId} className="sr-only">
        Hold for 0.9 seconds. With a keyboard or screen reader, press twice.
      </span>
    </span>
  );
}
