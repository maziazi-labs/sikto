import { createFileRoute } from "@tanstack/react-router";

import { AccountScreen } from "../components/account-screen";

interface AccountSearch {
  returnPathname?: string;
}

export const Route = createFileRoute("/account")({
  validateSearch: (search: Record<string, unknown>): AccountSearch => ({
    returnPathname:
      typeof search.returnPathname === "string"
        ? search.returnPathname
        : undefined,
  }),
  component: AccountPage,
});

function AccountPage() {
  const { returnPathname } = Route.useSearch();
  return <AccountScreen returnPathname={returnPathname} />;
}
