import "server-only";
import { isConfigured } from "@/lib/config";
import { serviceRoleClient } from "./service-role";
import { RequestError } from "@/lib/security";

type Entry = { version: number; value: unknown };
const globalStore = globalThis as typeof globalThis & {
  lrRewards?: Map<string, Entry>;
};
const demo = (globalStore.lrRewards ??= new Map<string, Entry>());
// The demo adapter is process-local. Configured sites must always use the private database.
export function transaction() {
  const db = isConfigured() ? serviceRoleClient() : null;
  const reads = new Map<string, Entry>();
  const writes = new Map<string, unknown>();
  async function get<T>(key: string, fallback: T): Promise<T> {
    if (writes.has(key)) return (writes.get(key) ?? fallback) as T;
    if (!reads.has(key)) {
      let row;
      if (db) {
        const { data, error } = await db.rpc("reward_record", { k: key });
        if (error) throw new RequestError("Storage unavailable", 503);
        row = data as Entry | null;
      } else row = demo.get(key);
      reads.set(key, structuredClone(row ?? { version: 0, value: null }));
    }
    return (reads.get(key)!.value ?? fallback) as T;
  }
  async function put(key: string, value: unknown) {
    await get(key, null);
    writes.set(key, value);
  }
  async function commit() {
    if (!writes.size) return true;
    const changes = Array.from(reads, ([key, { version }]) => ({
      key,
      version,
      ...(writes.has(key) ? { value: writes.get(key) } : {}),
    }));
    if (db) {
      const { data, error } = await db.rpc("commit_reward_records", {
        changes,
      });
      if (error) throw new RequestError("Storage unavailable", 503);
      return data === true;
    }
    for (const [k, v] of reads)
      if ((demo.get(k)?.version ?? 0) !== v.version) return false;
    for (const [k, value] of writes)
      demo.set(k, {
        version: reads.get(k)!.version + 1,
        value: structuredClone(value),
      });
    return true;
  }
  return { get, put, commit };
}
export type Tx = ReturnType<typeof transaction>;
