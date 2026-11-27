// Server side of the Boxity platform APIs (docs.bloxity.io): token verification, rewarded-ad
// verification, stats, leaderboards and Game Ribbons (badges). Everything here degrades to a
// no-op without the BLOXITY_* variables hosting injects, and NEVER throws into the room.
import { BOXITY_ID_PREFIX } from "./constants.js";

const apiUrl = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
const gameId = () => process.env.BLOXITY_GAME_ID || "";
const reportToken = () => process.env.BLOXITY_REPORT_TOKEN || "";
// The slug the SDK is initialised with (client GAME_SLUG).
export const gameSlug = () => process.env.BLOXITY_GAME_SLUG || gameId() || "airport-security";
export const reportingEnabled = () => !!gameId() && !!reportToken();
const slugField = () => (process.env.BLOXITY_GAME_SLUG ? { gameSlug: process.env.BLOXITY_GAME_SLUG } : {});

const TIMEOUT_MS = 8000;

async function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    // Not JSON.
  }
  return { status: res.status, json };
}

export interface VerifiedUser {
  id: string; // `legion_<id>`
  username: string;
  pfp: string;
}

// The platform-verified identity behind a join token, or null (no token, refused, unreachable):
// the caller then treats the player as a guest. Never trust ids from join options.
export async function verifyToken(token: unknown): Promise<VerifiedUser | null> {
  if (typeof token !== "string" || !token || token.length > 4096) return null;
  try {
    const { status, json } = await post(`${apiUrl()}/v1/auth/game-token/verify`, { gameSlug: gameSlug() }, { Authorization: `Bearer ${token}` });
    const u = json?.user;
    if (status !== 200 || !json?.valid || !u?._id || typeof u._id !== "string") return null;
    return { id: `${BOXITY_ID_PREFIX}${u._id}`, username: String(u.displayName || u.username || ""), pfp: typeof u.pfp === "string" ? u.pfp : "" };
  } catch (err) {
    console.warn("[boxity] token verify failed", (err as Error).message);
    return null;
  }
}

// A rewarded-ad token: valid only once, for this game, within 5 minutes of the ad. `userId` is the
// Boxity account id (null for a guest). The caller grants only when `valid`.
export async function verifyAdReward(rewardToken: unknown): Promise<{ valid: boolean; userId?: string | null; reason?: string }> {
  if (typeof rewardToken !== "string" || !rewardToken || rewardToken.length > 2048) return { valid: false, reason: "missing" };
  try {
    const { json } = await post(`${apiUrl()}/v1/ads/reward/verify`, { gameSlug: gameSlug(), rewardToken });
    return { valid: json?.valid === true, userId: json?.userId ?? null, reason: json?.reason };
  } catch (err) {
    console.warn("[boxity] ad verify failed", (err as Error).message);
    return { valid: false, reason: "unreachable" };
  }
}

// --- Authenticated report calls (need BLOXITY_REPORT_TOKEN + BLOXITY_GAME_ID) ---------------------
async function report(path: string, body: unknown): Promise<any | null> {
  if (!reportingEnabled()) return null;
  try {
    const { status, json } = await post(`${apiUrl()}${path.replace("{id}", encodeURIComponent(gameId()))}`, body, { Authorization: `Bearer ${reportToken()}` });
    if (status >= 400) {
      console.warn(`[boxity] ${path} -> ${status}`, JSON.stringify(json)?.slice(0, 200));
      return null;
    }
    return json ?? {};
  } catch (err) {
    console.warn(`[boxity] ${path} failed`, (err as Error).message);
    return null;
  }
}

// --- Stats (the player's profile, "Only in this game") ---
export const STAT_DEFS = [
  { key: "best_shift", label: "Best Shift", type: "number", sortOrder: 1 },
  { key: "best_hard_shift", label: "Best Hard Shift", type: "number", sortOrder: 2 },
  { key: "shifts_completed", label: "Shifts Completed", type: "number", sortOrder: 3 },
  { key: "cash", label: "Cash", type: "currency", sortOrder: 4 },
  { key: "total_earned", label: "Total Earned", type: "currency", sortOrder: 5 },
] as const;
const STAT_LIMITS: Record<string, number> = { number: 1e9, currency: 1e12 };

export interface StatRow {
  userId: string;
  values: Record<string, number>;
}

// Drops anything not finite / negative / over the type's ceiling (Boxity rejects, never clamps).
export function validStatValues(values: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const def of STAT_DEFS) {
    const v = values[def.key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= STAT_LIMITS[def.type]) out[def.key] = v;
  }
  return out;
}

export async function reportStats(rows: StatRow[]): Promise<void> {
  const players = rows.filter((r) => r.userId.startsWith(BOXITY_ID_PREFIX) && Object.keys(r.values).length);
  for (let i = 0; i < players.length; i += 200) {
    const json = await report("/v1/games/{id}/stats", { definitions: STAT_DEFS, players: players.slice(i, i + 200) });
    if (json) console.log("[boxity] stats", JSON.stringify(json));
  }
}

// --- Leaderboards (declared on the client with the same ids; scores reported from here) ---
export const BOARDS = [
  { id: "best_shift", label: "Best Shift", mode: "best", format: "number", reset: "none" },
  { id: "best_hard_shift", label: "Best Hard Shift", mode: "best", format: "number", reset: "none" },
  { id: "lifetime_cash", label: "Lifetime Cash", mode: "best", format: "compact", reset: "none" },
  { id: "weekly_cash", label: "Cash This Week", mode: "sum", format: "compact", reset: "weekly" },
] as const;

export interface ScoreRow {
  board: string;
  userId: string;
  score: number;
}

export async function reportScores(scores: ScoreRow[]): Promise<void> {
  const rows = scores.filter((s) => s.userId.startsWith(BOXITY_ID_PREFIX) && Number.isFinite(s.score) && s.score > 0);
  for (let i = 0; i < rows.length; i += 200) {
    const json = await report("/v1/leaderboards/hosted/{id}/report", { boards: BOARDS, scores: rows.slice(i, i + 200) });
    if (json) console.log("[boxity] scores accepted", json.accepted, JSON.stringify(json.dropped ?? {}));
  }
}

// --- Game Ribbons (badges) ---
export interface BadgeFacts {
  bestShift: number;
  bestHard: number;
  shifts: number;
  totalEarned: number;
  owned: string[];
  gearKinds: number;
}
export interface BadgeDef {
  key: string;
  name: string;
  description: string;
  icon: string; // an emoji is allowed
  rarity: "common" | "uncommon" | "rare" | "epic" | "legendary";
  // Decides from the SAVED doc (server-owned state), never from a client message.
  test: (facts: BadgeFacts) => boolean;
}

export const BADGES: BadgeDef[] = [
  { key: "welcome", name: "Clocked In", description: "Start your first night shift.", icon: "🪪", rarity: "common", test: () => true },
  { key: "first_shift", name: "Shift One Survivor", description: "Finish your first shift.", icon: "🌙", rarity: "common", test: (f) => f.shifts >= 1 || f.bestShift >= 1 },
  { key: "shift_5", name: "Seasoned Officer", description: "Reach Shift 5.", icon: "🛂", rarity: "uncommon", test: (f) => f.bestShift >= 5 },
  { key: "shift_10", name: "Chief of Security", description: "Finish Shift 10.", icon: "🎖️", rarity: "epic", test: (f) => f.bestShift >= 10 },
  { key: "hard_mode", name: "Hard Mode", description: "Finish a Hard Mode shift.", icon: "💀", rarity: "rare", test: (f) => f.bestHard >= 1 },
  { key: "new_role", name: "New Uniform", description: "Buy a class from the bus.", icon: "👮", rarity: "common", test: (f) => f.owned.some((id) => id !== "rookie") },
  { key: "air_marshal", name: "Air Marshal", description: "Earn the Air Marshal pass.", icon: "✈️", rarity: "rare", test: (f) => f.owned.includes("marshal") },
  { key: "gear_hoarder", name: "Gear Hoarder", description: "Collect 8 different pieces of gear.", icon: "🧰", rarity: "uncommon", test: (f) => f.gearKinds >= 8 },
  { key: "big_earner", name: "Payroll Legend", description: "Earn $50,000 in total.", icon: "💰", rarity: "legendary", test: (f) => f.totalEarned >= 50_000 },
];

// Declares the full list (a badge left out can no longer be earned). The caller retries.
export async function declareBadges(): Promise<boolean> {
  const json = await report("/v1/game-badges/hosted/{id}/declare", {
    ...slugField(),
    badges: BADGES.map(({ test: _test, ...b }) => b),
  });
  return !!json;
}

// Badge keys each id already owns. Also counts the player in Boxity's rarity share.
export async function ownedBadges(userIds: string[]): Promise<Record<string, string[]> | null> {
  const ids = userIds.filter((u) => u.startsWith(BOXITY_ID_PREFIX));
  if (!ids.length) return {};
  const json = await report("/v1/game-badges/hosted/{id}/owned", { ...slugField(), userIds: ids.slice(0, 100) });
  return json?.owned ?? null;
}

export async function awardBadges(awards: { userId: string; key: string }[]): Promise<boolean> {
  if (!awards.length) return true;
  const json = await report("/v1/game-badges/hosted/{id}/award", { ...slugField(), awards: awards.slice(0, 200) });
  return !!json;
}

export const badgeKeysFor = (facts: BadgeFacts): string[] => BADGES.filter((b) => b.test(facts)).map((b) => b.key);
