import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  location: {
    href: "/review?changeSetId=cs_1",
    pathname: "/review",
    searchStr: "?changeSetId=cs_1",
    hash: "",
  },
  auth: {
    workosConfigured: false,
    loading: false,
    user: null,
    role: null,
    permissions: [] as string[],
    signIn: () => {},
    signOut: async () => {},
  } as {
    workosConfigured: boolean;
    loading: boolean;
    user: {
      id: string;
      email: string;
      firstName?: string | null;
      lastName?: string | null;
    } | null;
    role: string | null;
    permissions: string[];
    signIn: (returnPathname?: string) => void;
    signOut: () => Promise<void>;
  },
}));

vi.mock("../auth-client", () => ({
  useSiktoAuth: () => mocks.auth,
  displayName: (user: typeof mocks.auth.user) =>
    user
      ? [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email
      : null,
}));

vi.mock("@tanstack/react-router", async () => {
  const React = await import("react");
  return {
    useLocation: () => mocks.location,
    Link: ({
      to,
      search,
      activeProps: _activeProps,
      inactiveProps: _inactiveProps,
      children,
      ...rest
    }: {
      to: string;
      search?: { returnPathname?: string };
      activeProps?: unknown;
      inactiveProps?: unknown;
      children?: React.ReactNode;
      [key: string]: unknown;
    }) => {
      const query = search?.returnPathname
        ? `?returnPathname=${encodeURIComponent(search.returnPathname)}`
        : "";
      return React.createElement(
        "a",
        { href: `${to}${query}`, ...rest },
        children,
      );
    },
  };
});

import { AppHeader } from "../../components/app-header";

function render(auth: typeof mocks.auth): string {
  mocks.auth = auth;
  return renderToStaticMarkup(React.createElement(AppHeader));
}

const baseAuth = {
  workosConfigured: false,
  loading: false,
  user: null,
  role: null,
  permissions: [],
  signIn: () => {},
  signOut: async () => {},
};

const reviewLocation = {
  href: "/review?changeSetId=cs_1",
  pathname: "/review",
  searchStr: "?changeSetId=cs_1",
  hash: "",
};

beforeEach(() => {
  mocks.location = { ...reviewLocation };
});

describe("AppHeader", () => {
  it("hides Sign in when WorkOS is not configured", () => {
    const html = render({ ...baseAuth, workosConfigured: false });
    expect(html).not.toContain("Sign in");
    expect(html).not.toContain("Sign out");
  });

  it("shows Sign in when WorkOS is configured", () => {
    const html = render({ ...baseAuth, workosConfigured: true });
    expect(html).toContain(">Sign in</a>");
    expect(html).toContain(
      'href="/sign-in?returnPathname=%2Freview%3FchangeSetId%3Dcs_1"',
    );
  });

  it("keeps the original return path when the header is on the sign-in page", () => {
    mocks.location = {
      href: "/sign-in?returnPathname=%2Freview%3FchangeSetId%3Dcs_1",
      pathname: "/sign-in",
      searchStr: "?returnPathname=%2Freview%3FchangeSetId%3Dcs_1",
      hash: "",
    };
    const html = render({ ...baseAuth, workosConfigured: true });
    expect(html).toContain(
      'href="/sign-in?returnPathname=%2Freview%3FchangeSetId%3Dcs_1"',
    );
  });

  it("shows the person's name instead of Sign in when signed in", () => {
    const html = render({
      ...baseAuth,
      workosConfigured: true,
      user: {
        id: "user_1",
        email: "dana@example.com",
        firstName: "Dana",
        lastName: "Reyes",
      },
    });
    expect(html).toContain("Dana Reyes");
    expect(html).not.toContain(">Sign in</a>");
  });
});
