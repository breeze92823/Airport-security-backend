import { Room, Client, CloseCode } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import {
  AD_REWARDS, BOOST_STACK_MAX_MS, BOXITY_ID_PREFIX, NAME_MAX, PFP_MAX_LEN, ACT_KIND_PATTERN, ACT_MAX_BYTES, ACT_MAX_PER_SECOND, PRIVATE_EMPTY_MS, RECONNECT_SECONDS, ROOM_MAX_CLIENTS, SHIFT_MAX, STATS_EVERY_MS,
  ZONE_TICK_MS,
  type AdRewardKind,
} from "../constants.js";
import { getPlayers, type PlayerDoc } from "../db.js";
import { MONOTONIC, sanitizeProgress } from "../sanitize.js";
import { applyEmote, applyOutfit, applyPose } from "../presence.js";
import { ZoneDirector, type Rank } from "../zones.js";
import {
  awardBadges, badgeKeysFor, declareBadges, ownedBadges, reportScores, reportStats, validStatValues, verifyAdReward, verifyToken,
  type BadgeFacts, type ScoreRow, type VerifiedUser,
} from "../boxity.js";

const sanitizeName = (raw: unknown): string => (typeof raw === "string" ? raw.slice(0, NAME_MAX) : "");
const sanitizePfp = (raw: unknown): string => (typeof raw === "string" && raw.length <= PFP_MAX_LEN && /^https?:\/\//i.test(raw) ? raw : "");

const rankNum = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(SHIFT_MAX, Math.floor(v))) : 0);

const factsOf = (d: Partial<PlayerDoc>): BadgeFacts => ({
  bestShift: d.bestShift ?? 0,
  bestHard: d.bestHard ?? 0,
  shifts: d.shifts ?? 0,
  totalEarned: d.totalEarned ?? 0,
  owned: d.owned ?? ["rookie"],
  gearKinds: Object.keys(d.gear ?? {}).length,
});

// Badge declaration is per server process: retried every 30 s until Boxity accepts it.
let badgesDeclared = false;

/**
 * Room every client joins (through the Boxity matchmaker) with `joinOrCreate("world", { token })`.
 * The identity comes ONLY from the platform-verified token (onAuth), never from the join options:
 * no/invalid token = a guest, who is not saved. Loads and saves each signed-in player's progress
 * (MongoDB, see db.ts). The game is client-authoritative: the server only bounds/sanitises saves
 * (sanitize.ts); it reports stats, leaderboard scores and badges to Boxity from the SAVED doc and
 * verifies rewarded-ad tokens before a reward is granted.
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  state = new WorldState();
  maxClients = ROOM_MAX_CLIENTS;

  // sessionId -> verified Boxity id (`legion_<id>`). Guests have no entry.
  userIds = new Map<string, string>();
  private privateRoom = false;
  // sessionIds whose save has been read: only these may write. A save sent before the load
  // answered would overwrite the stored progress with a fresh player's defaults.
  private loaded = new Set<string>();
  // sessionId -> the player's last known saved doc (stats / badges / leaderboard source).
  private docs = new Map<string, Partial<PlayerDoc>>();
  // sessionId -> badge keys Boxity says the player owns (or that were just sent).
  private badges = new Map<string, Set<string>>();
  // sessionIds with something new for Boxity's stats / leaderboards.
  private dirty = new Set<string>();
  // Guests' / serverless sessions' Double Pay (the server decides its length).
  private guestBoost = new Map<string, number>();
  // sessionId -> the shifts the client says it has finished (guests have no saved doc). The save is
  // client-authoritative anyway; this only picks the team's shift number and unlocks a zone.
  private ranks = new Map<string, Rank>();
  private zones!: ZoneDirector;
  // sessionId -> [second, count]: team actions sent in the current second.
  private actRate = new Map<string, [number, number]>();

  messages = {
    // Presence: the sender's pose (~8x/s while moving), emote and Boxity outfit key, relayed through
    // the roster so everyone draws them in the lobby (client src/remote.js).
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyPose(p, msg);
    },
    emote: (client: Client, msg: { id?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyEmote(p, msg?.id);
    },
    look: (client: Client, msg: { outfitKey?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyOutfit(p, msg?.outfitKey);
    },

    // Shift zones (zones.ts): the client's finished shifts, and "I am back in the lobby".
    rank: (client: Client, msg: { bestShift?: unknown; bestHard?: unknown }) => {
      if (this.state.players.has(client.sessionId)) this.ranks.set(client.sessionId, { bestShift: rankNum(msg?.bestShift), bestHard: rankNum(msg?.bestHard) });
    },
    shiftExit: (client: Client) => {
      this.zones.leaveTeam(client.sessionId);
    },
    // A team action { k, d }: relayed as { from, k, d } to the sender's teammates and nobody else.
    // The server does not interpret it (the shift is simulated by the clients); it only bounds it.
    act: (client: Client, msg: { k?: unknown; d?: unknown }) => {
      const team = this.state.players.get(client.sessionId)?.team;
      if (!team || typeof msg?.k !== "string" || !ACT_KIND_PATTERN.test(msg.k)) return;
      const sec = Math.floor(Date.now() / 1000);
      const r = this.actRate.get(client.sessionId);
      if (r && r[0] === sec) {
        if (++r[1] > ACT_MAX_PER_SECOND) return;
      } else this.actRate.set(client.sessionId, [sec, 1]);
      let d: unknown = null;
      if (msg.d !== undefined) {
        let json: string;
        try {
          json = JSON.stringify(msg.d);
        } catch {
          return;
        }
        if (json === undefined || json.length > ACT_MAX_BYTES) return;
        d = JSON.parse(json);
      }
      const out = { from: client.sessionId, k: msg.k, d };
      for (const c of this.clients) if (c !== client && this.state.players.get(c.sessionId)?.team === team) c.send("act", out);
    },

    // Debounced push of the client's whole progress. Upserts, so a first save creates the document.
    saveProgress: async (client: Client, msg: unknown): Promise<void> => {
      const p = this.state.players.get(client.sessionId);
      const patch = sanitizeProgress(msg);
      if (!p || !patch || !this.loaded.has(client.sessionId)) return;

      const userId = this.userIds.get(client.sessionId);
      if (!userId) return;
      const players = getPlayers();
      if (!players) return; // Mongo unset/unreachable -- degrade silently
      const prior = this.docs.get(client.sessionId) ?? {};
      const $max: Record<string, number> = {};
      const $set: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if ((MONOTONIC as readonly string[]).includes(k)) $max[k] = v as number;
        else $set[k] = v;
      }
      try {
        await players.updateOne(
          { _id: userId },
          {
            $set: { ...$set, username: p.username || "Player", updatedAt: new Date() },
            ...(Object.keys($max).length && { $max }),
            $setOnInsert: { version: 1 },
          },
          { upsert: true },
        );
        const next: Partial<PlayerDoc> = { ...prior, ...patch };
        for (const k of MONOTONIC) next[k] = Math.max(prior[k] ?? 0, patch[k] ?? 0);
        this.docs.set(client.sessionId, next);
        this.dirty.add(client.sessionId);
        void this.checkBadges(client.sessionId);
      } catch (err) {
        console.warn("[WorldRoom] saveProgress failed", err);
      }
    },

    // A rewarded ad finished on the client: { kind, rewardToken }. The grant happens only when
    // Boxity confirms the single-use token for this game (and this player); answers `adResult`.
    claimAd: async (client: Client, msg: { kind?: unknown; rewardToken?: unknown }): Promise<unknown> => {
      const kind = msg?.kind as AdRewardKind;
      if (!(kind in AD_REWARDS)) return client.send("adResult", { ok: false, kind, reason: "kind" });
      if (!this.loaded.has(client.sessionId)) return client.send("adResult", { ok: false, kind, reason: "loading" });
      const v = await verifyAdReward(msg?.rewardToken);
      const boxityId = (this.userIds.get(client.sessionId) ?? "").slice(BOXITY_ID_PREFIX.length);
      // The token must belong to this very player (a guest's token carries no userId).
      const mine = this.userIds.has(client.sessionId) ? v.userId === boxityId : !v.userId;
      if (!this.state.players.has(client.sessionId)) return;
      if (!v.valid || !mine) return client.send("adResult", { ok: false, kind, reason: v.reason ?? "invalid" });

      const now = Date.now();
      const userId = this.userIds.get(client.sessionId);
      const current = userId ? (this.docs.get(client.sessionId)?.boostUntil ?? 0) : (this.guestBoost.get(client.sessionId) ?? 0);
      const boostUntil = Math.min(now + BOOST_STACK_MAX_MS, Math.max(now, current) + AD_REWARDS.boost.minutes * 60_000);
      if (userId) {
        this.docs.set(client.sessionId, { ...(this.docs.get(client.sessionId) ?? {}), boostUntil });
        const players = getPlayers();
        try {
          await players?.updateOne({ _id: userId }, { $set: { boostUntil, updatedAt: new Date() }, $setOnInsert: { version: 1 } }, { upsert: true });
        } catch (err) {
          console.warn("[WorldRoom] claimAd save failed", err);
        }
      } else this.guestBoost.set(client.sessionId, boostUntil);
      client.send("adResult", { ok: true, kind, boostUntil, serverTime: now });
    },
  };

  onCreate(options?: { private?: boolean }) {
    // Play with friends (?instantMultiplayer=true): a new private room only invited friends can
    // join (strangers' joinOrCreate never lands here). Kept alive while empty, see onLeave.
    if (options?.private === true) {
      this.setPrivate(true);
      this.privateRoom = true;
    }
    // Shift zones: head counts, countdowns and team launches, from the relayed poses.
    this.zones = new ZoneDirector(
      this.state,
      (sid) => this.rankOf(sid),
      (sid, msg) => this.clients.find((c) => c.sessionId === sid)?.send("launch", msg),
    );
    this.clock.setInterval(() => this.zones.tick(Date.now()), ZONE_TICK_MS);
    // Stats + leaderboard scores for everyone who changed since the last tick.
    this.clock.setInterval((): void => void this.flushReports(), STATS_EVERY_MS);
    // Game Ribbons are declared once per process; retry until Boxity accepts them.
    const declare = async () => {
      if (badgesDeclared) return;
      badgesDeclared = await declareBadges();
    };
    void declare();
    this.clock.setInterval((): void => void declare(), 30_000);
  }

  // Platform-verified identity: the only source of the account id. No token / refused = guest.
  async onAuth(_client: Client, options?: { token?: string }): Promise<{ user: VerifiedUser | null }> {
    return { user: await verifyToken(options?.token) };
  }

  onJoin(client: Client, options?: { username?: string; pfp?: string; outfitKey?: string; pose?: unknown }, auth?: { user: VerifiedUser | null }) {
    const user = auth?.user ?? null;
    const p = new PlayerState();
    p.username = sanitizeName(user?.username || options?.username);
    p.pfp = sanitizePfp(user?.pfp || options?.pfp);
    p.signedIn = !!user;
    p.boxityId = user ? user.id.slice(BOXITY_ID_PREFIX.length) : "";
    applyOutfit(p, options?.outfitKey);
    applyPose(p, options?.pose);
    this.state.players.set(client.sessionId, p);

    if (user) {
      // Evict any OTHER live session already claiming this account, so one account never has two
      // Mongo writers (a crashed tab lingers up to RECONNECT_SECONDS via allowReconnection).
      for (const [sid, uid] of this.userIds) {
        if (uid !== user.id) continue;
        this.forgetSession(sid);
        const stale = this.clients.find((c) => c.sessionId === sid);
        try {
          stale?.leave(CloseCode.CONSENTED);
        } catch {
          // Already gone.
        }
      }
      this.userIds.set(client.sessionId, user.id);
    }
    void this.loadProgress(client, user?.id ?? "", p);
  }

  // A deliberate `room.leave()` closes with CONSENTED -- drop the player at once. Anything else
  // (WiFi blip, backgrounded tab) gets RECONNECT_SECONDS to reconnect with the same session.
  async onLeave(client: Client, code?: number) {
    this.keepEmptyPrivateRoom();
    if (code === CloseCode.CONSENTED) {
      await this.finish(client.sessionId);
      return;
    }
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
    } catch {
      await this.finish(client.sessionId);
    }
  }

  // A private room whose players all left is disposed only after PRIVATE_EMPTY_MS, so a player who
  // dropped (or signed in mid-game and reconnected) can return to it.
  private keepEmptyPrivateRoom() {
    if (!this.privateRoom) return;
    this.autoDispose = false;
    this.clock.setTimeout((): void => {
      if (this.clients.length === 0) void this.disconnect();
      else this.autoDispose = true;
    }, PRIVATE_EMPTY_MS);
  }

  async onDispose() {
    await this.flushReports();
  }

  // Server-clock "last seen" + a last report for a player who has really gone.
  private async finish(sessionId: string) {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (userId) {
      await this.flushReports(sessionId);
      try {
        await players?.updateOne({ _id: userId }, { $set: { lastSeen: Date.now() } });
      } catch (err) {
        console.warn("[WorldRoom] lastSeen failed", err);
      }
    }
    this.forgetSession(sessionId);
  }

  // The larger of the saved doc and what the client reported (a save may not have landed yet).
  private rankOf(sessionId: string): Rank {
    const d = this.docs.get(sessionId);
    const r = this.ranks.get(sessionId);
    return { bestShift: Math.max(d?.bestShift ?? 0, r?.bestShift ?? 0), bestHard: Math.max(d?.bestHard ?? 0, r?.bestHard ?? 0) };
  }

  private forgetSession(sessionId: string) {
    this.state.players.delete(sessionId);
    this.zones.prune();
    this.ranks.delete(sessionId);
    this.actRate.delete(sessionId);
    this.userIds.delete(sessionId);
    this.loaded.delete(sessionId);
    this.docs.delete(sessionId);
    this.badges.delete(sessionId);
    this.dirty.delete(sessionId);
    this.guestBoost.delete(sessionId);
  }

  // Sends the saved doc to just this client so it can hydrate its state ("progress"), or
  // "noProgress" when there is nothing to load (new account, guest, or Mongo unset). A failed read
  // sends "serverError" and keeps saving off, so a save that could not be read is never overwritten.
  private async loadProgress(client: Client, userId: string, p: PlayerState) {
    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = await players.findOne({ _id: userId });
      } catch (err) {
        console.warn("[WorldRoom] loadProgress failed", err);
        try {
          client.send("serverError", {});
        } catch {
          // Gone.
        }
        return;
      }
    }
    // The player may have left while the read was in flight.
    if (this.state.players.get(client.sessionId) !== p) return;

    this.loaded.add(client.sessionId);
    const now = Date.now();
    const saved = doc ? (sanitizeProgress(doc) ?? {}) : {};
    // reportedEarned: cash the weekly board has been told about (existing players start level, no back-fill).
    if (userId) this.docs.set(client.sessionId, { ...saved, reportedEarned: doc?.reportedEarned ?? doc?.totalEarned ?? 0 });
    if (!doc) client.send("noProgress", { serverTime: now });
    else client.send("progress", { ...saved, serverTime: now });

    if (userId) {
      // Boxity: which badges they hold (this also counts them as a player), then catch up.
      const owned = await ownedBadges([userId]);
      if (this.state.players.get(client.sessionId) !== p) return;
      this.badges.set(client.sessionId, new Set(owned?.[userId.slice(BOXITY_ID_PREFIX.length)] ?? owned?.[userId] ?? []));
      this.dirty.add(client.sessionId);
      await this.checkBadges(client.sessionId, owned === null);
    }
  }

  // Awards every badge the saved doc earns that Boxity doesn't have yet. Rolled back on failure.
  private async checkBadges(sessionId: string, skip = false) {
    const userId = this.userIds.get(sessionId);
    const have = this.badges.get(sessionId);
    const doc = this.docs.get(sessionId);
    if (!userId || !have || !doc || skip) return;
    const fresh = badgeKeysFor(factsOf(doc)).filter((k) => !have.has(k));
    if (!fresh.length) return;
    for (const k of fresh) have.add(k);
    if (!(await awardBadges(fresh.map((key) => ({ userId, key }))))) for (const k of fresh) have.delete(k);
  }

  // Stats + leaderboard scores from the saved docs of the players who changed (or just `only`).
  private async flushReports(only?: string) {
    const ids = only ? [only] : [...this.dirty];
    const stats: { userId: string; values: Record<string, number> }[] = [];
    const scores: ScoreRow[] = [];
    const sent: { sid: string; userId: string; earned: number }[] = [];
    for (const sid of ids) {
      const userId = this.userIds.get(sid);
      const d = this.docs.get(sid);
      if (!userId || !d) continue;
      this.dirty.delete(sid);
      stats.push({
        userId,
        values: validStatValues({ best_shift: d.bestShift, best_hard_shift: d.bestHard, shifts_completed: d.shifts, cash: d.cash, total_earned: d.totalEarned }),
      });
      const earned = d.totalEarned ?? 0;
      const gained = earned - (d.reportedEarned ?? 0);
      scores.push(
        { board: "best_shift", userId, score: d.bestShift ?? 0 },
        { board: "best_hard_shift", userId, score: d.bestHard ?? 0 },
        { board: "lifetime_cash", userId, score: earned },
        // 'sum' board: only the cash gained since the last report.
        { board: "weekly_cash", userId, score: Math.max(0, gained) },
      );
      sent.push({ sid, userId, earned });
    }
    if (!stats.length) return;
    await reportStats(stats);
    await reportScores(scores);
    // Remember what the weekly board has been told so the next report adds only the new cash.
    const players = getPlayers();
    for (const s of sent) {
      const d = this.docs.get(s.sid);
      if (d) d.reportedEarned = s.earned;
      try {
        await players?.updateOne({ _id: s.userId }, { $set: { reportedEarned: s.earned } });
      } catch {
        // Next tick re-sends the difference.
      }
    }
  }
}
