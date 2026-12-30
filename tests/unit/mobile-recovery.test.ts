import { describe, expect, it } from "vitest";
import { propertyDraft, restorePropertyDraft, photoIssue } from "@/lib/property-draft";
import { safeReturnPath, buildAccountSignInUrl } from "@/lib/security";
import { classifyPostAuthDestination } from "@/lib/auth-return";

const first = "20000000-0000-4000-8000-000000000001";
const second = "30000000-0000-4000-8000-000000000001";

describe("mobile sign-in return", () => {
  it.each([
    ["/compare", "compare"],
    [`/compare?ids=${first}&ids=${second}&ids=`, "compare"],
    [`/compare?ids=${first},${second}`, "compare"],
    [`/compare?property=${first}`, "compare"],
    ["/academy", "academy"],
    [`/academy?listing=${first}`, "academy"],
    ["/rewards", "rewards"],
  ])("returns to %s without losing selection", (path, target) => {
    const next = new URL(buildAccountSignInUrl(path), "https://example.test").searchParams.get("next");
    expect(safeReturnPath(next)).toBe(path);
    expect(classifyPostAuthDestination(path)).toBe(target);
  });
  it.each([
    "/compare?ids=bad",
    `/compare?ids=${first}&ids=${first}`,
    `/compare?ids=${first},${second}&property=${first}`,
    `/compare?property=${first}&redirectTo=//evil.test`,
    "/academy?listing=invalid",
    `/academy?listing=${first}&intent=bid`,
    "/rewards?code=private",
    "/rewards?next=//evil.test",
  ])("ignores unsupported return %s", (path) => {
    expect(safeReturnPath(path)).toBe("/workspace");
  });
});

describe("seller drafts", () => {
  it("only keeps editable text fields and expires after an hour", () => {
    const data = new FormData();
    for (const key of ["title", "sale", "address", "images", "tour_url", "ownerId"]) data.set(key, key);
    const draft = propertyDraft(data, 10);
    expect(draft.values).toEqual({ title: "title", sale: "sale" });
    const serialized = JSON.stringify(draft);
    expect(restorePropertyDraft(serialized, 11)).toEqual(draft.values);
    expect(restorePropertyDraft(serialized, 3_600_010)).toBeNull();
    expect(restorePropertyDraft("bad", 10)).toBeNull();
  });
  it("explains format, size and slot limits before sending a photo", () => {
    const photo = { size: 3_000_000, type: "image/jpeg" };
    expect(photoIssue(photo, "")).toBeNull();
    expect(photoIssue({ ...photo, type: "image/heic" }, "")?.ro).toContain("HEIC");
    expect(photoIssue({ ...photo, size: 3_000_001 }, "")?.en).toContain("3 MB");
    expect(photoIssue(photo, "image\n".repeat(12))?.en).toContain("12");
  });
});
