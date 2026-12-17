/** Formats a USD amount for cost badges, e.g. `$0.30`. */
export function formatUsd(amount: number): string {
  const sign = amount < 0 ? "-" : "";
  return `${sign}$${Math.abs(amount).toFixed(2)}`;
}

/** Formats an epoch-millisecond timestamp as a short UTC stamp. */
export function formatTimestamp(timestamp: number): string {
  return new Date(timestamp).toISOString().replace("T", " ").slice(0, 19);
}

/** Shortens a hash for inline display, keeping the first and last segment. */
export function truncateHash(hash: string, lead = 6, tail = 4): string {
  if (hash.length <= lead + tail + 1) {
    return hash;
  }
  return `${hash.slice(0, lead)}…${hash.slice(-tail)}`;
}

/**
 * Splits a value into plain text and `{{step_3.id}}`-style substitution chips.
 */
export function splitSubstitutions(
  value: string,
): Array<{ kind: "text"; value: string } | { kind: "substitution"; value: string }> {
  const pattern = /\{\{\s*([^{}]+?)\s*\}\}/g;
  const parts: Array<
    { kind: "text"; value: string } | { kind: "substitution"; value: string }
  > = [];
  let lastIndex = 0;
  let match = pattern.exec(value);
  while (match !== null) {
    if (match.index > lastIndex) {
      parts.push({ kind: "text", value: value.slice(lastIndex, match.index) });
    }
    parts.push({ kind: "substitution", value: match[1] });
    lastIndex = match.index + match[0].length;
    match = pattern.exec(value);
  }
  if (lastIndex < value.length) {
    parts.push({ kind: "text", value: value.slice(lastIndex) });
  }
  return parts;
}
