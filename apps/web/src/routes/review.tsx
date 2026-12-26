import { createFileRoute } from "@tanstack/react-router";

import { HomeApp } from "../components/home-app";

interface ReviewSearch {
  changeSetId?: string;
}

export const Route = createFileRoute("/review")({
  validateSearch: (search: Record<string, unknown>): ReviewSearch => ({
    changeSetId:
      typeof search.changeSetId === "string" && search.changeSetId.length > 0
        ? search.changeSetId
        : undefined,
  }),
  component: ReviewPage,
});

function ReviewPage() {
  const { changeSetId } = Route.useSearch();
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 [&_aside]:min-w-0">
      <HomeApp initialChangeSetId={changeSetId} />
    </div>
  );
}
