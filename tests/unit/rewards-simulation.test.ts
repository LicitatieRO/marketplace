import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as config from "@/lib/config";
import { rewardsSimulationEnabled } from "@/lib/server/rewards-simulation";

vi.mock("server-only", () => ({}));

const host = "licitatiero-staging.vercel.app";
const origin = "https://" + host;
const staging = {
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
  VERCEL: "1",
  VERCEL_ENV: "production",
  VERCEL_PROJECT_ID: "prj_ExampleStaging",
  VERCEL_PROJECT_PRODUCTION_URL: host,
  APP_URL: origin,
  NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co",
  REWARDS_SIMULATION: "1",
  REWARDS_STAGING_PROJECT_ID: "prj_ExampleStaging",
  REWARDS_STAGING_SUPABASE_REF: "abcdefghijklmnopqrst",
};

beforeEach(() => {
  for (const [k, v] of Object.entries(staging)) vi.stubEnv(k, v);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("hosted reward simulation", () => {
  it("allows only an opted-in, bound staging deployment with the configured backend", () => {
    expect(rewardsSimulationEnabled(host, origin, false)).toBe(true);
    expect(rewardsSimulationEnabled(host, origin, true)).toBe(false);
    expect(rewardsSimulationEnabled(host, "https://other.invalid", false)).toBe(
      false,
    );
  });
  it.each([
    null,
    "example.org",
    "localhost",
    host + ".example.org",
    host + ":8000",
  ])("rejects a missing or mismatched request host %s", (value) => {
    expect(rewardsSimulationEnabled(value, origin, false)).toBe(false);
  });
  it.each([
    ["REWARDS_SIMULATION", undefined],
    ["REWARDS_SIMULATION", "0"],
    ["REWARDS_SIMULATION", "true"],
    ["VERCEL_ENV", "preview"],
    ["VERCEL_ENV", undefined],
    ["VERCEL_PROJECT_ID", undefined],
    ["VERCEL_PROJECT_ID", "prj_ExampleProduction"],
    ["REWARDS_STAGING_PROJECT_ID", undefined],
    ["REWARDS_STAGING_SUPABASE_REF", undefined],
    ["NEXT_PUBLIC_SUPABASE_URL", "https://production.supabase.co"],
    ["VERCEL_PROJECT_PRODUCTION_URL", "licitatiero.vercel.app"],
    ["APP_URL", "https://example.org"],
    ["APP_URL", "http://" + host],
  ])("rejects mismatched %s (%s) even with staging Host", (name, value) => {
    vi.stubEnv(name!, value);
    expect(rewardsSimulationEnabled(host, origin, false)).toBe(false);
  });

  it("denies production even if deployment-specific bindings and opt-in are accidentally copied", () => {
    const live = "licitatiero.vercel.app";
    vi.stubEnv("APP_URL", "https://" + live);
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", live);
    expect(rewardsSimulationEnabled(live, "https://" + live, false)).toBe(
      false,
    );
    expect(rewardsSimulationEnabled(host, origin, false)).toBe(false);
  });

  it("rejects a built SDK URL that differs from the runtime binding", () => {
    vi.spyOn(config, "supabaseConfig").mockReturnValue({
      url: "https://other.invalid",
      key: "test",
    });
    expect(rewardsSimulationEnabled(host, origin, false)).toBe(false);
  });

  it.each(["https://remote.invalid", "http://localhost.example.org", "http://127.0.0.1@other.invalid"])(
    "denies a remote backend %s even with local opt-in",
    (backend) => {
      for (const k of Object.keys(staging))
        if (k.startsWith("VERCEL")) vi.stubEnv(k, undefined);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", backend);
      expect(rewardsSimulationEnabled("localhost", "http://localhost", false)).toBe(false);
    },
  );

  it("never applies local fallback to a hosted runtime", () => {
    expect(
      rewardsSimulationEnabled("localhost", "http://localhost", true),
    ).toBe(false);
    for (const k of Object.keys(staging)) vi.stubEnv(k, undefined);
    expect(
      rewardsSimulationEnabled("localhost:3000", "http://localhost:3000", true),
    ).toBe(true);
    expect(
      rewardsSimulationEnabled(
        "localhost:3000",
        "http://localhost:3000",
        false,
      ),
    ).toBe(false);
    vi.stubEnv("REWARDS_SIMULATION", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test");
    expect(
      rewardsSimulationEnabled(
        "127.0.0.1:3000",
        "http://127.0.0.1:3000",
        false,
      ),
    ).toBe(true);
    expect(rewardsSimulationEnabled(host, origin, false)).toBe(false);
    vi.stubEnv("REWARDS_SIMULATION", "0");
    expect(
      rewardsSimulationEnabled("localhost", "http://localhost", true),
    ).toBe(false);
  });
});
