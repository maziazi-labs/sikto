import type { ReactNode } from "react";

import { cx } from "../lib/cx";

export type TagTone =
  | "agent"
  | "production"
  | "permanent"
  | "finished"
  | "simulated";
/** Alias matching the design system's `Meaning` property. */
export type TagMeaning = TagTone;

export interface TagProps {
  /** Meaning carried by the colour. The label always spells it out too. */
  tone?: TagTone;
  /** Alias for `tone`. */
  variant?: TagTone;
  /** Alias for `tone`, matching the design system's `Meaning` property. */
  meaning?: TagTone;
  children?: ReactNode;
  className?: string;
}

const BASE =
  "inline-flex items-center gap-1 text-support font-medium leading-5 whitespace-nowrap";

const TONE_CLASS: Record<TagTone, string> = {
  agent: "text-role-agent",
  production: "text-role-production",
  permanent: "text-role-permanent",
  finished: "text-ink-primary",
  simulated:
    "rounded-control border border-dashed border-line-control px-2 py-0.5 text-ink-muted",
};

const TONE_LABEL: Record<TagTone, string> = {
  agent: "Needs your review",
  production: "Production changed",
  permanent: "Cannot be undone",
  finished: "Finished",
  simulated: "Simulated",
};

/** Plain coloured label for the five design meanings, always with a word. */
export function Tag({
  tone,
  variant,
  meaning,
  children,
  className,
}: TagProps) {
  const resolved = tone ?? variant ?? meaning ?? "agent";
  return (
    <span
      className={cx(BASE, TONE_CLASS[resolved], className)}
      data-tone={resolved}
    >
      {children ?? TONE_LABEL[resolved]}
    </span>
  );
}
