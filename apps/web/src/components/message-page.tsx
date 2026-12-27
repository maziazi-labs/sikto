import type { ReactNode } from "react";

/** A page that only has something to say: a headline, one line, and what to do next. */
export function MessagePage({
  title,
  children,
  actions,
  size = "large",
}: {
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  size?: "large" | "small";
}) {
  return (
    <div className="flex flex-col gap-3 px-4 pb-16 pt-12 lg:px-12 lg:pt-24">
      <h1
        className={`max-w-[1200px] text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] text-ink-primary ${
          size === "large" ? "lg:text-headline lg:leading-[1.06]" : ""
        }`}
      >
        {title}
      </h1>
      <div className="max-w-2xl text-body text-ink-body">{children}</div>
      {actions ? (
        <div className="flex flex-col gap-3 pt-5 sm:flex-row">{actions}</div>
      ) : null}
    </div>
  );
}
