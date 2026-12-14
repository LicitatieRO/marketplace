import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const rpc = vi.fn();
const enforceAuthHttpRateLimit = vi.fn();
const accountDeleteBlockReason = vi.fn();
const getViewer = vi.fn();

vi.mock("@/lib/server/auth-rate-limit", () => ({
  enforceAuthHttpRateLimit,
  AUTH_RATE_LIMIT_MESSAGE: "Too many attempts.",
}));

vi.mock("@/lib/server/account-delete-eligibility", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/server/account-delete-eligibility")
  >();
  return {
    ...actual,
    accountDeleteBlockReason,
  };
});

vi.mock("@/lib/server/auth", () => ({
  requireSignedInUser: vi.fn(async () => ({
    db: {
      auth: {
        signOut: vi.fn(async () => ({ error: null })),
      },
    },
    user: { id: "user-1", email: "member@example.test" },
  })),
  getViewer,
}));

vi.mock("@/lib/server/service-role", () => ({
  serviceRoleClient: vi.fn(() => ({
    rpc,
  })),
}));

const baseEnv = { ...process.env };

afterEach(() => {
  process.env = { ...baseEnv };
  vi.clearAllMocks();
  enforceAuthHttpRateLimit.mockResolvedValue(null);
  accountDeleteBlockReason.mockResolvedValue(null);
  getViewer.mockResolvedValue({
    id: "user-1",
    email: "member@example.test",
    is_staff: false,
    aal: "aal1",
    display_name: "Member",
  });
  rpc.mockResolvedValue({ data: null, error: null });
});

function deleteRequest(body: Record<string, unknown>) {
  return new Request("http://localhost:3000/api/account/delete", {
    method: "POST",
    headers: {
      origin: "http://localhost:3000",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/account/delete", () => {
  it("refuses delete when viewer cannot be loaded (fail closed)", async () => {
    getViewer.mockResolvedValue(null);
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "DELETE",
      }),
    );
    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    expect(accountDeleteBlockReason).not.toHaveBeenCalled();
  });

  it("does not call prepare for staff accounts", async () => {
    getViewer.mockResolvedValue({
      id: "user-1",
      email: "staff@example.test",
      is_staff: true,
      aal: "aal2",
      display_name: "Staff",
    });
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "DELETE",
      }),
    );
    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not call prepare when retention blockers exist", async () => {
    accountDeleteBlockReason.mockResolvedValue("open_bids");
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "member@example.test",
      }),
    );
    expect(response.status).toBe(409);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns 404 when eligibility reports not_found", async () => {
    accountDeleteBlockReason.mockResolvedValue("not_found");
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "DELETE",
      }),
    );
    expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not call prepare when confirmation is invalid", async () => {
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "wrong",
      }),
    );
    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("calls account_delete_prepare when allowed", async () => {
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "DELETE",
      }),
    );
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("account_delete_prepare", {
      p_user_id: "user-1",
    });
  });

  it("returns 409 when prepare reports P0004 (not eligible)", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0004",
        message: "Account delete blocked by active marketplace obligations",
      },
    });
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "DELETE",
      }),
    );
    const body = await response.json();
    expect(response.status).toBe(409);
    expect(body.error).toContain("Close or complete");
  });

  it("returns masked 503 when prepare fails", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: "prepare failed" },
    });
    const { POST } = await import("@/app/api/account/delete/route");
    const response = await POST(
      deleteRequest({
        confirm: true,
        confirmation: "DELETE",
      }),
    );
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.error).toBe(
      "The request could not be completed. Please try again.",
    );
  });
});