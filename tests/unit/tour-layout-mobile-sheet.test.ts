import { describe, expect, it } from "vitest";
import { mobileSheetScrollDeltaPx } from "@/lib/tour/tour-layout";

describe("mobileSheetScrollDeltaPx", () => {
  it("returns zero when anchors already sit above the sheet", () => {
    expect(mobileSheetScrollDeltaPx([400, 450], 500)).toBe(0);
  });

  it("returns overflow needed for the lowest anchor", () => {
    expect(mobileSheetScrollDeltaPx([620, 748], 492)).toBe(268);
  });
});