import { createFileRoute } from "@tanstack/react-router";
import { HomeApp } from "../components/home-app";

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
      <HomeApp />
    </div>
  );
}
