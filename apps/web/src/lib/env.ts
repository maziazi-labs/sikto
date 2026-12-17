export interface WorkOSEnv {
  WORKOS_CLIENT_ID?: string;
  WORKOS_API_KEY?: string;
  WORKOS_COOKIE_PASSWORD?: string;
  WORKOS_REDIRECT_URI?: string;
}

function currentEnv(): WorkOSEnv {
  return typeof process === "undefined" ? {} : process.env;
}

/**
 * AuthKit only requires client id, redirect URI, and a >=32 char cookie
 * password. Keeping this check local lets CI build and typecheck without
 * WorkOS secrets and lets the UI fall back to Sandbox Mode.
 */
export function isWorkOSConfigured(env: WorkOSEnv = currentEnv()): boolean {
  return Boolean(
    env.WORKOS_CLIENT_ID?.trim() &&
      env.WORKOS_REDIRECT_URI?.trim() &&
      env.WORKOS_COOKIE_PASSWORD &&
      env.WORKOS_COOKIE_PASSWORD.length >= 32,
  );
}
