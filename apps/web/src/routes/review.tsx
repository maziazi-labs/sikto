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
  return <HomeApp initialChangeSetId={changeSetId} />;
}
