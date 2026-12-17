import { describe, expect, it } from "vitest";
import { isWorkOSConfigured } from "../env";
import { canAccessMode } from "../mode";
import { canForceApply, canResolveConflict, isConflictResolution } from "../rbac";
import { safeReturnPath } from "../redirect";

describe("RBAC force-apply guard", () => {
  it("only allows workspace admins to force apply", () => {
    expect(canForceApply("admin")).toBe(true);
    expect(canForceApply("reviewer")).toBe(false);
    expect(canForceApply("viewer")).toBe(false);
    expect(canForceApply(null)).toBe(false);
    expect(canForceApply(undefined)).toBe(false);
  });

  it("gates only FORCE_APPLY behind the admin role", () => {
    expect(canResolveConflict("viewer", "DROP_STEP")).toBe(true);
    expect(canResolveConflict("viewer", "RERUN_AGENT")).toBe(true);
    expect(canResolveConflict("viewer", "FORCE_APPLY")).toBe(false);
    expect(canResolveConflict("admin", "FORCE_APPLY")).toBe(true);
  });

  it("rejects unknown resolutions at runtime", () => {
    expect(isConflictResolution("FORCE_APPLY")).toBe(true);
    expect(isConflictResolution("DROP_STEP")).toBe(true);
    expect(isConflictResolution("force_apply")).toBe(false);
    expect(isConflictResolution("bogus")).toBe(false);
    expect(isConflictResolution(undefined)).toBe(false);
    expect(isConflictResolution(42)).toBe(false);
  });
});

describe("sign-out returnTo sanitization", () => {
  it("allows relative paths", () => {
    expect(safeReturnPath("/")).toBe("/");
    expect(safeReturnPath("/workspace?tab=conflicts#top")).toBe(
      "/workspace?tab=conflicts#top",
    );
  });

  it("rejects external and protocol-relative URLs", () => {
    expect(safeReturnPath(null)).toBe("/");
    expect(safeReturnPath("https://evil.example/x")).toBe("/");
    expect(safeReturnPath("//evil.example/x")).toBe("/");
    expect(safeReturnPath("/\\evil.example")).toBe("/");
    expect(safeReturnPath("/\r\nSet-Cookie: x=1")).toBe("/");
  });
});

describe("Sandbox vs Workspace mode access", () => {
  it("always allows Sandbox Mode without login", () => {
    expect(canAccessMode("sandbox", null, false)).toBe(true);
    expect(canAccessMode("sandbox", null, true)).toBe(true);
  });

  it("blocks Workspace Mode for unauthenticated users", () => {
    expect(canAccessMode("workspace", null, true)).toBe(false);
    expect(canAccessMode("workspace", null, false)).toBe(false);
  });

  it("allows Workspace Mode only with WorkOS configured and a user session", () => {
    expect(canAccessMode("workspace", { id: "user_1" }, true)).toBe(true);
    expect(canAccessMode("workspace", { id: "user_1" }, false)).toBe(false);
  });
});

describe("WorkOS env fallback", () => {
  it("falls back when env is empty", () => {
    expect(isWorkOSConfigured({})).toBe(false);
  });

  it("rejects a short cookie password", () => {
    expect(
      isWorkOSConfigured({
        WORKOS_CLIENT_ID: "client_123",
        WORKOS_REDIRECT_URI: "http://localhost:3000/api/auth/callback",
        WORKOS_COOKIE_PASSWORD: "too-short",
      }),
    ).toBe(false);
  });

  it("accepts minimal valid AuthKit config", () => {
    expect(
      isWorkOSConfigured({
        WORKOS_CLIENT_ID: "client_123",
        WORKOS_REDIRECT_URI: "http://localhost:3000/api/auth/callback",
        WORKOS_COOKIE_PASSWORD: "x".repeat(32),
      }),
    ).toBe(true);
  });
});
