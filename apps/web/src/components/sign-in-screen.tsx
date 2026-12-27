import { Button } from "@sikto/ui";

import { useSiktoAuth } from "../lib/auth-client";
import { linkButton } from "../lib/link-button";
import { safeReturnPath } from "../lib/redirect";
import { MessagePage } from "./message-page";

export type SignInState = "default" | "failed" | "unconfigured";

/** Where "Go on without an account" lands: never back on an account page. */
function continuePath(returnPathname: string | undefined): string {
  const path = safeReturnPath(returnPathname, "/");
  return path === "/account" || path.startsWith("/sign-in")
    ? "/"
    : path;
}

export function SignInScreen({
  returnPathname,
  state = "default",
}: {
  returnPathname?: string;
  state?: SignInState;
}) {
  const { workosConfigured, signIn } = useSiktoAuth();
  const returnTo = safeReturnPath(returnPathname, "/");
  const goOn = continuePath(returnPathname);
  const canSignIn = workosConfigured && state !== "unconfigured";

  if (state === "failed") {
    return (
      <MessagePage
        title="You are not signed in"
        actions={
          <>
            {canSignIn ? (
              <Button onClick={() => signIn(returnTo)}>Try again</Button>
            ) : null}
            <a
              href={goOn}
              className={linkButton(canSignIn ? "secondary" : "primary")}
            >
              Go on without an account
            </a>
          </>
        }
      >
        <p role="alert">
          Nothing in your demo changed. Try again, or go on without an account.
        </p>
      </MessagePage>
    );
  }

  if (!canSignIn) {
    return (
      <MessagePage
        title="You are not signed in"
        actions={
          <a href={goOn} className={linkButton("primary")}>
            Go on without an account
          </a>
        }
      >
        <p>Sign-in is not set up here. The demo works without it.</p>
      </MessagePage>
    );
  }

  return (
    <MessagePage
      title="Put your name on the approval"
      actions={
        <>
          <Button onClick={() => signIn(returnTo)}>
            Continue with WorkOS
          </Button>
          <a href={goOn} className={linkButton("secondary")}>
            Go on without an account
          </a>
        </>
      }
    >
      <p>
        Sign in, and the audit record shows who approved. The demo works the
        same without an account.
      </p>
    </MessagePage>
  );
}
