import { describe, expect, it } from "vitest";
import { isWorkOSConfigured } from "../env";
import { canAccessMode } from "../mode";
import { canForceApply, canResolveConflict } from "../rbac";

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
