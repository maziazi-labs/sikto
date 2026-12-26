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
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 py-2 text-body font-medium transition-colors duration-[var(--ds-duration-press)] ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent disabled:cursor-not-allowed disabled:opacity-50";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary:
    "bg-ink-primary text-ink-on-slab hover:bg-ink-body active:bg-ink-muted",
  secondary:
    "border border-line-control bg-surface-raised text-ink-primary hover:bg-surface-hover active:bg-surface-hover",
  danger:
    "border border-role-permanent bg-surface-raised text-role-permanent hover:bg-surface-hover active:bg-surface-hover",
};

/**
 * Shared button with the three design roles: `primary`, `secondary` and
 * `danger`. Always at least 44 px tall so it stays a touch target.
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
