import "server-only";

const stagingHost = "licitatiero-staging.vercel.app";
const stagingOrigin = "https://" + stagingHost;

// The caller verifies the browser Origin before invoking this gate. Do not trust
// the request Host alone, or a flag shared with another Vercel project.
export function rewardsSimulationEnabled(
  host: string | null,
  origin: string,
  demo: boolean,
): boolean {
  const env = process.env;
  if (env.REWARDS_SIMULATION === "0" || !host) return false;
  const url = new URL(origin);
  if (!env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_PROJECT_ID) {
    return (
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      host === url.host &&
      (demo || env.REWARDS_SIMULATION === "1")
    );
  }

  const project = env.REWARDS_STAGING_PROJECT_ID;
  const database = env.REWARDS_STAGING_SUPABASE_REF;
  return (
    !demo &&
    env.REWARDS_SIMULATION === "1" &&
    env.VERCEL_ENV === "production" &&
    !!project &&
    /^prj_[a-zA-Z0-9]+$/.test(project) &&
    env.VERCEL_PROJECT_ID === project &&
    env.VERCEL_PROJECT_PRODUCTION_URL === stagingHost &&
    host === stagingHost &&
    origin === stagingOrigin &&
    (env.APP_URL === stagingOrigin || env.APP_URL === stagingOrigin + "/") &&
    !!database &&
    /^[a-z0-9]{20}$/.test(database) &&
    env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") ===
      "https://" + database + ".supabase.co"
  );
}
