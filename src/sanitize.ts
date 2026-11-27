import { CASH_MAX, DAY_PATTERN, GEAR_COUNT_MAX, GEAR_KINDS_MAX, ID_PATTERN, MS_MAX, OWNED_MAX, QUESTS_MAX, SHIFT_MAX } from "./constants.js";
import type { PlayerDoc, SavedQuest } from "./db.js";

export function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export const clampNum = (v: number, max: number) => Math.min(max, Math.max(0, v));
export const clampInt = (v: number, max: number) => Math.min(max, Math.max(0, Math.floor(v)));
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);

// Catalog ids (classes, perks, statues): slug strings, no duplicates, bounded count.
export function sanitizeIds(raw: unknown, max = OWNED_MAX): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isId))].slice(0, max);
}

function sanitizeGear(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isObject(raw)) return out;
  for (const [id, n] of Object.entries(raw)) {
    if (Object.keys(out).length >= GEAR_KINDS_MAX) break;
    if (isId(id) && finite(n) && n >= 1) out[id] = clampInt(n, GEAR_COUNT_MAX);
  }
  return out;
}

function sanitizeQuests(raw: unknown): PlayerDoc["quests"] | undefined {
  if (!isObject(raw) || typeof raw.day !== "string" || !DAY_PATTERN.test(raw.day) || !Array.isArray(raw.list)) return undefined;
  const list: SavedQuest[] = [];
  for (const q of raw.list) {
    if (list.length >= QUESTS_MAX) break;
    if (!isObject(q) || !isId(q.id) || !finite(q.progress)) continue;
    list.push({ id: q.id, progress: clampNum(q.progress, 1e9), done: q.done === true });
  }
  return { day: raw.day, list };
}

// The game is client-authoritative: no server-side gameplay validation. What IS enforced: shape
// and bounds, so a malformed payload can never corrupt this player's own Mongo document. A forged
// number can only ever affect the sender's own save.
export function sanitizeProgress(raw: unknown): Partial<PlayerDoc> | null {
  if (!isObject(raw)) return null;
  const out: Partial<PlayerDoc> = {};

  if (finite(raw.cash)) out.cash = clampNum(raw.cash, CASH_MAX);
  if (finite(raw.totalEarned)) out.totalEarned = clampNum(raw.totalEarned, CASH_MAX);
  if (finite(raw.bestShift)) out.bestShift = clampInt(raw.bestShift, SHIFT_MAX);
  if (finite(raw.bestHard)) out.bestHard = clampInt(raw.bestHard, SHIFT_MAX);
  if (finite(raw.shifts)) out.shifts = clampInt(raw.shifts, SHIFT_MAX);
  if (finite(raw.boostUntil)) out.boostUntil = clampInt(raw.boostUntil, MS_MAX);
  if (finite(raw.vaultAt)) out.vaultAt = clampInt(raw.vaultAt, MS_MAX);
  if (finite(raw.lastSeen)) out.lastSeen = clampInt(raw.lastSeen, Date.now() + 10 * 60 * 1000);

  if (raw.owned !== undefined) out.owned = sanitizeIds(raw.owned);
  // The worn class must be one the player owns ("rookie" is always theirs).
  if (isId(raw.equipped) && (!out.owned || out.owned.includes(raw.equipped) || raw.equipped === "rookie")) out.equipped = raw.equipped;
  if (raw.gear !== undefined) out.gear = sanitizeGear(raw.gear);
  if (raw.perks !== undefined) out.perks = sanitizeIds(raw.perks);
  if (raw.statuesSeen !== undefined) out.statuesSeen = sanitizeIds(raw.statuesSeen);
  if (raw.quests !== undefined) {
    const q = sanitizeQuests(raw.quests);
    if (q) out.quests = q;
  }
  return out;
}

// The counters that only ever go up ($max in Mongo): a stale or replayed save can't lower them.
export const MONOTONIC = ["bestShift", "bestHard", "shifts", "totalEarned"] as const;
