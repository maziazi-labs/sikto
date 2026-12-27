import { Button } from "@sikto/ui";

import { displayName, useSiktoAuth } from "../lib/auth-client";
import { linkButton } from "../lib/link-button";
import { safeReturnPath } from "../lib/redirect";
import { SignInScreen } from "./sign-in-screen";

/** Where "Go to the pull request" lands after signing in. */
function reviewPath(returnPathname: string | undefined): string {
  const path = safeReturnPath(returnPathname, "/review");
  return path === "/account" || path.startsWith("/sign-in")
    ? "/review"
    : path;
}

export function AccountScreen({
  returnPathname,
}: {
  returnPathname?: string;
}) {
  const { user, role, signOut } = useSiktoAuth();

  if (!user) {
    return <SignInScreen returnPathname="/account" />;
  }

  const name = displayName(user) ?? user.email;
  const facts = [
    { label: "Signed in with", value: "WorkOS", mono: false },
    { label: "Role", value: role === "admin" ? "Admin" : "Approver", mono: false },
    { label: "In the record as", value: user.id, mono: true },
  ];

  return (
    <div className="flex flex-col gap-6 px-4 pb-10 pt-4 lg:px-12 lg:pb-14 lg:pt-8">
      <div className="flex max-w-[800px] flex-col gap-1">
        <h1 className="text-headline-phone font-medium leading-[1.12] tracking-[-0.02em] text-ink-primary">
          {name}
        </h1>
        <p className="text-body text-ink-body">
          Approvals you make from now on carry your name.
        </p>
      </div>

      <dl className="flex w-full max-w-[800px] flex-col">
        {facts.map((fact) => (
          <div
            key={fact.label}
            className="flex gap-4 border-t border-line-hairline py-3"
          >
            <dt className="w-[136px] shrink-0 text-review text-ink-muted">
              {fact.label}
            </dt>
            <dd
              className={`min-w-0 flex-1 text-ink-primary wrap-anywhere ${
                fact.mono ? "font-mono text-support" : "text-review"
              }`}
            >
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="flex max-w-[1344px] flex-col gap-3 sm:flex-row">
        <a href={reviewPath(returnPathname)} className={linkButton("primary")}>
          Go to the pull request
        </a>
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </div>
  );
}
