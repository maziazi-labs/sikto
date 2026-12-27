import { createFileRoute } from "@tanstack/react-router";

import { AccountScreen } from "../components/account-screen";
import { SignInScreen, type SignInState } from "../components/sign-in-screen";
import { useSiktoAuth } from "../lib/auth-client";

interface SignInSearch {
  auth?: string;
  returnPathname?: string;
}

export const Route = createFileRoute("/sign-in")({
  validateSearch: (search: Record<string, unknown>): SignInSearch => ({
    auth: typeof search.auth === "string" ? search.auth : undefined,
    returnPathname:
      typeof search.returnPathname === "string"
        ? search.returnPathname
        : undefined,
  }),
  component: SignInPage,
});

function SignInPage() {
  const { auth, returnPathname } = Route.useSearch();
  const { user } = useSiktoAuth();

  if (user) {
    return <AccountScreen returnPathname={returnPathname} />;
  }

  const state: SignInState =
    auth === "error"
      ? "failed"
      : auth === "unconfigured"
        ? "unconfigured"
        : "default";
  return <SignInScreen returnPathname={returnPathname} state={state} />;
}
