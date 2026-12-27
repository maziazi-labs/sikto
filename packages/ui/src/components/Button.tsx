import type { ButtonHTMLAttributes } from "react";

import { cx } from "../lib/cx";

export type ButtonVariant = "primary" | "secondary" | "danger";
/** Alias matching the design system's `Kind` property. */
export type ButtonKind = ButtonVariant;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual role of the button. Keep one primary per view. */
  variant?: ButtonVariant;
  /** Alias for `variant`. */
  kind?: ButtonVariant;
}

const BASE =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control border px-4 py-[11px] text-body font-semibold leading-6 transition-colors duration-[var(--ds-duration-press)] ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent disabled:cursor-not-allowed disabled:border-line-hairline disabled:bg-transparent disabled:text-ink-muted";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary:
    "border-transparent bg-ink-primary text-ink-on-slab enabled:hover:bg-ink-body enabled:active:bg-ink-muted",
  secondary:
    "border-line-control text-ink-primary enabled:hover:bg-surface-hover enabled:active:bg-surface-hover",
  danger:
    "border-role-permanent text-role-permanent enabled:hover:bg-surface-hover enabled:active:bg-surface-hover",
};

/**
 * Shared button with the three design roles: `primary`, `secondary` and
 * `danger`. 48 px tall, so it stays a touch target.
 */
export function Button({
  variant,
  kind,
  type = "button",
  className,
  ...props
}: ButtonProps) {
  const resolved = variant ?? kind ?? "primary";
  return (
    <button
      {...props}
      type={type}
      className={cx(BASE, VARIANT_CLASS[resolved], className)}
      data-variant={resolved}
    />
  );
}
