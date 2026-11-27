import type { Collection } from "mongodb";

import type { PlayerDoc } from "../src/db.js";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Just what WorldRoom calls: findOne() and updateOne() (upsert, $set, $max, $setOnInsert).
// Reads wait for release(), so a test registers its message handlers before the load answers.
export function fakePlayers(seed: PlayerDoc[] = []) {
  const docs = new Map<string, PlayerDoc>(seed.map((d) => [d._id, d]));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const fake = {
    docs,
    gate,
    release,
    async findOne(filter: { _id: string }) {
      await gate;
      return docs.get(filter._id) ?? null;
    },
    async updateOne(filter: { _id: string }, update: any, options: any) {
      const existing = docs.get(filter._id);
      if (!existing && !options?.upsert) return { modifiedCount: 0 };
      const next: any = { ...(existing ?? { _id: filter._id, ...(update.$setOnInsert ?? {}) }), ...(update.$set ?? {}) };
      for (const [k, v] of Object.entries(update.$max ?? {})) next[k] = Math.max(next[k] ?? -Infinity, v as number);
      docs.set(filter._id, next);
      return { modifiedCount: 1 };
    },
  };
  return fake as unknown as Collection<PlayerDoc> & { docs: Map<string, PlayerDoc>; gate: Promise<void>; release: () => void };
}

// Stubs the Boxity HTTP API (global fetch) for a test and records every call.
export function stubBoxity(handlers: Record<string, (body: any, headers: Record<string, string>) => { status?: number; json: unknown }>) {
  const real = globalThis.fetch;
  const calls: { path: string; body: any; headers: Record<string, string> }[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    // Only the Boxity API is stubbed; the test client's own matchmaking HTTP passes through.
    if (!String(url).includes("bloxity.io")) return real(url, init);
    const path = new URL(url).pathname;
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ path, body, headers: init?.headers ?? {} });
    const h = Object.entries(handlers).find(([k]) => path.includes(k));
    const r = h ? h[1](body, init?.headers ?? {}) : { status: 404, json: {} };
    return { status: r.status ?? 200, json: async () => r.json } as Response;
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}
