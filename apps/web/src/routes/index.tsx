import { createFileRoute } from "@tanstack/react-router";
import { StartScreen } from "../components/start-screen";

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
  const { auth } = Route.useSearch();

  return (
    <div>
      {auth ? (
        <div
          role="alert"
          className="mx-auto mb-4 w-full max-w-6xl rounded-panel border border-role-production/50 bg-surface-raised px-4 py-3 text-xs text-role-production"
        >
          {auth === "unconfigured"
            ? "WorkOS AuthKit is not configured in this environment. Sandbox Mode remains available."
            : "WorkOS sign-in did not complete. Please try again or continue in Sandbox Mode."}
        </div>
      ) : null}
      <StartScreen />
    </div>
  );
}
