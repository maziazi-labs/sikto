/** Red diagonal hatch: the mark of a step that cannot be undone. */
export function Hatch({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`block h-3.5 bg-[repeating-linear-gradient(-45deg,var(--ds-role-permanent)_0_4px,transparent_4px_7.07px)] ${className}`}
    />
  );
}
