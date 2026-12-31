import type { NextRequest } from "next/server";
import { isConfigured } from "@/lib/config";
import { assertSameOrigin, requestOrigin } from "@/lib/security";
import { getViewer, requireSignedInUser } from "@/lib/server/auth";
import { getPublicComparisonSnapshot } from "@/lib/server/comparison";
import {
  trustedClientIp,
  rateLimitIpKeyMaterial,
} from "@/lib/server/client-ip";
import { serviceRoleClient } from "@/lib/server/service-role";
import { failure, json, readJson } from "@/lib/server/http";
import { transaction } from "@/lib/server/reward-store";
import {
  digest,
  secret,
  rewardAction,
  RewardProblem,
} from "@/lib/server/reward-actions";

const cookieName = "lr-practice";
async function limit(request: NextRequest) {
  const material = rateLimitIpKeyMaterial(
    trustedClientIp(request.headers) ?? "unknown",
  );
  const k = "rate:" + digest(material + ":" + Math.floor(Date.now() / 300000));
  const tx = transaction();
  const attempts = await tx.get(k, 0);
  if (attempts >= 12) return false;
  await tx.put(k, attempts + 1);
  return tx.commit();
}
export async function POST(request: NextRequest) {
  try {
    const demo = !isConfigured();
    const origin = requestOrigin(request.url);
    assertSameOrigin(request.headers, origin);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(
      new URL(origin).hostname,
    );
    if (
      process.env.VERCEL_ENV === "production" ||
      process.env.REWARDS_SIMULATION === "0" ||
      (!(local && demo) && process.env.REWARDS_SIMULATION !== "1")
    )
      return json({ error: "disabled" }, 503);
    const input = (await readJson(request)) as { action?: string };
    if (
      ["transfer", "recovery", "restore", "accept"].includes(
        input?.action ?? "",
      ) &&
      !(await limit(request))
    )
      return json({ error: "slow" }, 429);
    const viewer = await getViewer();
    const auth = viewer ? await requireSignedInUser() : null;
    if (auth && auth.user.id !== viewer?.id)
      return json({ error: "stale" }, 409);
    const raw = request.cookies.get(cookieName)?.value;
    const guest = raw && /^[a-f0-9]{64}$/.test(raw) ? raw : secret();
    const now = new Date().toISOString();
    const tx = transaction();
    const { state, code, cookie } = await rewardAction(
      tx,
      {
        demo,
        guest,
        now,
        user: auth?.user.id,
        registered: auth?.user.created_at,
        label: viewer?.display_name || viewer?.email || "",
        verified: !!auth?.user.email_confirmed_at,
        admin:
          !!viewer?.is_staff &&
          viewer.aal === "aal2" &&
          !!auth?.user.email_confirmed_at,
      },
      input,
      {
        async comparison(ids) {
          const { options } = await getPublicComparisonSnapshot();
          return ids.every((id) => options.some((x) => x.id === id));
        },
        async property(id) {
          if (!auth) return false;
          const { data, error } = await serviceRoleClient().rpc(
            "reward_owned_property",
            { p_id: id, p_owner: auth.user.id },
          );
          return !error && data === true;
        },
        async search() {
          if (!auth) return false;
          const { data, error } = await auth.db.rpc("get_saved_searches");
          return !error && Array.isArray(data) && data.length > 0;
        },
      },
    );
    if (!(await tx.commit())) return json({ error: "stale" }, 409);
    const response = json({ state, code });
    if (cookie || raw !== guest || (!auth && input.action !== "sync"))
      response.cookies.set(cookieName, cookie ?? guest, {
        path: "/",
        httpOnly: true,
        secure: origin.startsWith("https:"),
        sameSite: "lax",
        maxAge: 90 * 86400,
      });
    return response;
  } catch (error) {
    if (error instanceof RewardProblem)
      return json({ error: error.message }, 409);
    return failure(error);
  }
}
