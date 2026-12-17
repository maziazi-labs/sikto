import { createFileRoute } from "@tanstack/react-router";
import { ConflictPanel } from "../components/conflict-panel";
import { useSiktoAuth } from "../lib/auth-client";
import { useUiMode } from "../lib/mode-context";
import { canAccessMode } from "../lib/mode";

interface IndexSearch {
  auth?: string;
}

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): IndexSearch => ({
    auth: typeof search.auth === "string" ? search.auth : undefined,
  }),
  component: HomePage,
});

function HomePage() {
  const { mode } = useUiMode();
  const { auth } = Route.useSearch();

  return (
    <div className="space-y-6">
      {auth ? (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900"
        >
          {auth === "unconfigured"
            ? "WorkOS AuthKit is not configured in this environment. Sandbox Mode remains available."
            : "WorkOS sign-in did not complete. Please try again or continue in Sandbox Mode."}
        </div>
      ) : null}

      {mode === "sandbox" ? <SandboxView /> : <WorkspaceView />}
    </div>
  );
}

function SandboxView() {
  return (
    <>
      <header className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900">
          Sandbox Mode (No Login Required)
        </h1>
        <p className="text-sm text-zinc-600">
          Explore the Business PR inbox without a WorkOS session. Merge-guard
          actions that require a workspace role stay locked.
        </p>
      </header>
      <ConflictPanel mode="sandbox" />
    </>
  );
}

function WorkspaceView() {
  const { workosConfigured, loading, user, role, signIn } = useSiktoAuth();
  const { setMode } = useUiMode();
  const allowed = canAccessMode("workspace", user, workosConfigured);

  if (!workosConfigured) {
    return (
      <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold text-zinc-900">
          Workspace Mode unavailable
        </h1>
        <p className="mt-2 text-sm text-zinc-600">
          WorkOS AuthKit environment variables are not configured. Provide{" "}
          <code className="rounded bg-zinc-100 px-1 font-mono text-xs">
            WORKOS_CLIENT_ID
          </code>
          ,{" "}
          <code className="rounded bg-zinc-100 px-1 font-mono text-xs">
            WORKOS_REDIRECT_URI
          </code>
          , and{" "}
          <code className="rounded bg-zinc-100 px-1 font-mono text-xs">
            WORKOS_COOKIE_PASSWORD
          </code>{" "}
          (32+ chars) to enable AuthKit. Sandbox Mode works without secrets.
        </p>
        <button
          type="button"
          onClick={() => setMode("sandbox")}
          className="mt-4 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
        >
          Continue in Sandbox Mode
        </button>
      </section>
    );
  }

  if (loading) {
    return (
      <p className="text-sm text-zinc-600" role="status">
        Loading WorkOS session…
      </p>
    );
  }

  if (!allowed) {
    return (
      <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold text-zinc-900">
          Sign in required for Workspace Mode
        </h1>
        <p className="mt-2 text-sm text-zinc-600">
          Workspace Mode uses WorkOS AuthKit sessions and RBAC roles. Sign in
          with WorkOS, or switch back to Sandbox Mode.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => signIn("/")}
            className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
          >
            Sign In with WorkOS
          </button>
          <button
            type="button"
            onClick={() => setMode("sandbox")}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            Use Sandbox Mode
          </button>
        </div>
      </section>
    );
  }

  return (
    <>
      <header className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900">
          Workspace Mode (WorkOS AuthKit RBAC)
        </h1>
        <p className="text-sm text-zinc-600">
          Signed in as {user?.email ?? "workspace member"}
          {role ? ` · role: ${role}` : " · no workspace role assigned"}.
          Force Apply is only enabled for workspace admins.
        </p>
      </header>
      <ConflictPanel mode="workspace" />
    </>
  );
}
