import type { ReactNode } from "react";
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from "@tanstack/react-router";
import appCss from "../styles/app.css?url";
import { AppHeader } from "../components/app-header";
import { fetchAuthBootstrap } from "../lib/auth-server";
import { SiktoAuthProvider } from "../lib/auth-client";
import { SiktoConvexProvider } from "../lib/convex-client";
import { UiModeProvider } from "../lib/mode-context";

export const Route = createRootRoute({
  loader: () => fetchAuthBootstrap(),
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Sikto — Business PR Inbox" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
    ],
  }),
  component: RootComponent,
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
              <main className="mx-auto w-full max-w-6xl px-4 py-8">
                <Outlet />
              </main>
            </div>
          </UiModeProvider>
        </SiktoConvexProvider>
      </SiktoAuthProvider>
    </RootDocument>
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
