/** Restrict post-logout redirects to same-origin relative paths. */
export function safeReturnPath(
  value: string | null | undefined,
  fallback = "/",
): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) {
    return fallback;
  }
  if (value.includes("\\") || /[\r\n]/.test(value)) {
    return fallback;
  }
  try {
    const resolved = new URL(value, "http://sikto.local");
    if (resolved.origin !== "http://sikto.local") {
      return fallback;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}
