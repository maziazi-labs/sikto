const BASE =
  "inline-flex min-h-12 items-center justify-center rounded-control px-4 text-body font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent";

/** Classes for a link that looks like the shared `Button`. */
export function linkButton(variant: "primary" | "secondary"): string {
  return variant === "primary"
    ? `${BASE} bg-ink-primary text-ink-on-slab hover:bg-ink-body`
    : `${BASE} border border-line-control text-ink-primary hover:bg-surface-hover`;
}
