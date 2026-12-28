import type { ReactNode } from "react";
import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRoute,
} from "@tanstack/react-router";
import appCss from "../styles/app.css?url";
import { AppHeader } from "../components/app-header";
import { MessagePage } from "../components/message-page";
import { fetchAuthBootstrap } from "../lib/auth-server";
import { SiktoAuthProvider } from "../lib/auth-client";
import { SiktoConvexProvider } from "../lib/convex-client";
import { linkButton } from "../lib/link-button";
import { UiModeProvider } from "../lib/mode-context";

const SITE_URL = "https://sikto-web.maziazi.workers.dev";
const TITLE = "Sikto: pull requests for what AI agents do";
const DESCRIPTION =
  "Your AI agent is about to refund $99. Someone already did. Sikto puts an agent's actions into one pull request, checks production again when you approve, and stops if something changed.";
const IMAGE_ALT =
  "Three slabs: when the agent looked, $0. Production now, $99. The agent wants, $99. The merge stopped.";

export const Route = createRootRoute({
  loader: () => fetchAuthBootstrap(),
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "Sikto" },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: SITE_URL },
      { property: "og:image", content: `${SITE_URL}/og.png` },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: IMAGE_ALT },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
    ],
  }),
  component: RootComponent,
  notFoundComponent: NotFound,
});

function RootComponent() {
  const { workosConfigured, initialAuth } = Route.useLoaderData();

  return (
    <RootDocument>
      <SiktoAuthProvider
        workosConfigured={workosConfigured}
        initialAuth={initialAuth}
      >
        <SiktoConvexProvider>
          <UiModeProvider>
            <div className="min-h-screen">
              <AppHeader />
              <main>
                <Outlet />
              </main>
            </div>
          </UiModeProvider>
        </SiktoConvexProvider>
      </SiktoAuthProvider>
    </RootDocument>
  );
}

function NotFound() {
  return (
    <MessagePage
      title="This page does not exist"
      actions={
        <>
          <Link to="/" className={linkButton("primary")}>
            Go to Start
          </Link>
          <Link to="/review" className={linkButton("secondary")}>
            Open Review
          </Link>
        </>
      }
    >
      <p>The address may be mistyped, or the demo it belongs to was reset.</p>
    </MessagePage>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className="dark">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
