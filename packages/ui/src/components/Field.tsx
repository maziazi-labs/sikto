import { useId } from "react";
import type { InputHTMLAttributes } from "react";

import { cx } from "../lib/cx";

export interface FieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  /** Visible label tied to the input. */
  label: string;
  /** Helper text shown under the input when there is no error. */
  hint?: string;
  /** Error message; marks the input invalid and replaces the hint. */
  error?: string;
  /** Optional id; generated when omitted. */
  id?: string;
  /** Class for the outer wrapper. */
  className?: string;
  /** Class for the input element itself. */
  inputClassName?: string;
}

const INPUT_BASE =
  "min-h-11 w-full rounded-control border bg-surface-raised px-3 py-[11px] text-body leading-6 text-ink-primary placeholder:text-ink-muted transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-role-agent";

/** Label, 48 px input and hint/error line. */
export function Field({
  label,
  hint,
  error,
  id,
  className,
  inputClassName,
  ...props
}: FieldProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const descriptionId = error
    ? `${fieldId}-error`
    : hint
      ? `${fieldId}-hint`
      : undefined;
  const describedBy =
    [props["aria-describedby"], descriptionId].filter(Boolean).join(" ") ||
    undefined;

  return (
    <div className={cx("flex flex-col gap-2", className)}>
      <label
        htmlFor={fieldId}
        className="text-review font-medium text-ink-primary"
      >
        {label}
      </label>
      <input
        {...props}
        id={fieldId}
        aria-invalid={error ? true : props["aria-invalid"]}
        aria-describedby={describedBy}
        className={cx(
          INPUT_BASE,
          error
            ? "border-role-permanent ring-1 ring-role-permanent"
            : "border-line-control hover:border-ink-muted",
          inputClassName,
        )}
      />
      {error ? (
        <p id={descriptionId} className="text-support text-role-permanent">
          {error}
        </p>
      ) : hint ? (
        <p id={descriptionId} className="text-support text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
