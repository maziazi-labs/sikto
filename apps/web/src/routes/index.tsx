import { Link, createFileRoute } from "@tanstack/react-router";

import { Button } from "@sikto/ui";

import { MessagePage } from "../components/message-page";
import { StartScreen } from "../components/start-screen";
import { useSiktoAuth } from "../lib/auth-client";
import { linkButton } from "../lib/link-button";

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
  const { signIn } = useSiktoAuth();

  if (!auth) return <StartScreen />;

  const canRetry = auth !== "unconfigured";
  return (
    <MessagePage
      title="You are not signed in"
      actions={
        <>
          {canRetry ? <Button onClick={() => signIn("/")}>Try again</Button> : null}
          <Link to="/" search={{}} className={linkButton(canRetry ? "secondary" : "primary")}>
            Go on without an account
          </Link>
        </>
      }
    >
      <p role="alert">
        {canRetry
          ? "Nothing in your demo changed. Try again, or go on without an account."
          : "Sign-in is not set up here. The demo works without it."}
      </p>
    </MessagePage>
  );
}
