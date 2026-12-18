/**
 * Sentry deep links for Recovery PRs.
 *
 * The issue URL is built from the public org slug and the event id captured by
 * the Convex commit executor (`@sentry/node`) or by the web server function.
 * Both paths converge on the exact link shape documented in
 * `Dokumentasi.md` Bagian 4.2.
 */

export function getSentryOrgSlug(): string {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_SENTRY_ORG_SLUG?.trim() || "sikto";
}

export function buildSentryIssueUrl(
  sentryEventId: string,
  orgSlug: string = getSentryOrgSlug(),
): string {
  return `https://${orgSlug}.sentry.io/issues/?query=${sentryEventId}`;
}
