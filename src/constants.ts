// Keep in step with the client's src/config.js by hand.
// Players per room. Boxity needs 2-100 (not unlimited) so parties and Play with friends work.
export const ROOM_MAX_CLIENTS = 16;

// Longest accepted strings.
export const NAME_MAX = 64;
// Profile picture URL (Bloxity `pfp`).
export const PFP_MAX_LEN = 512;

// Colyseus drops the whole connection for a WebSocket message above this (default 4 KB).
export const MAX_PAYLOAD_BYTES = 64 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may reconnect with the same session.
export const RECONNECT_SECONDS = 20;

// Upper bounds for saved values, so a forged payload cannot store a bogus number. Generous
// ceilings, not game rules.
export const CASH_MAX = 1e12; // cash / lifetime cash (Boxity stat ceiling for `currency`)
export const SHIFT_MAX = 100_000; // best shift number / shifts completed
export const OWNED_MAX = 64; // owned classes / perks / seen statues
export const GEAR_KINDS_MAX = 64;
export const GEAR_COUNT_MAX = 1e6;
export const QUESTS_MAX = 8;
export const UPGRADE_KINDS_MAX = 32;
export const UPGRADE_LEVEL_MAX = 100; // far above any real level; the client clamps to its own table
export const GIFTS_MAX = 32; // playtime gifts claimed in one day (indices)
export const MS_MAX = 4_102_444_800_000; // year 2100, for saved timestamps

// Ids from the client's catalogs (classes, gear, perks, quests): short slugs.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
// Quest day key, e.g. "2026-11-27".
export const DAY_PATTERN = /^\d{4}-\d{1,2}-\d{1,2}$/;

// Players who are not signed in to Bloxity get a server-made id with this prefix. Never saved.
export const GUEST_ID_PREFIX = "guest-";
// Signed-in players are keyed `legion_<boxity user id>`: the form Boxity's report APIs take.
export const BOXITY_ID_PREFIX = "legion_";

// Rewarded ads (client rewards window): what a verified ad token buys. The server decides the
// length, the client only asks for the kind.
export const AD_REWARDS = {
  boost: { minutes: 10 }, // Double Pay for 10 minutes
} as const;
export type AdRewardKind = keyof typeof AD_REWARDS;
// Longest Double Pay a player can stack (ms), so ads can't bank days of it.
export const BOOST_STACK_MAX_MS = 60 * 60 * 1000;

// Presence bounds (presence.ts): positions up to POSE_MAX m from the origin (the shift rooms sit
// ~3000 m away and are clamped to that), speed in m/s, the outfit key and emote id lengths.
export const POSE_MAX = 5000;
export const SPEED_MAX = 60;
export const OUTFIT_MAX_LEN = 600;
export const EMOTE_MAX_LEN = 64;
// An empty private (Play with friends) room stays alive this long so a reconnect can return.
export const PRIVATE_EMPTY_MS = 30_000;

// Shift zones (client src/config.js LOBBY.zones / zoneSize: keep in step by hand). The server
// decides who stands in a zone (from the relayed poses), runs the countdown and launches the team.
// `min` = real players needed before the countdown starts (DUO / TRIO / SQUAD / HARD wait until every slot is filled); `unlockShift` = a member must have
// finished that shift. No NPC ever counts.
export const ZONE_SIZE = { w: 8, d: 6.5 };
export const ZONES = [
  { id: "solo", x: -27.5, z: -23, max: 1, min: 1, countdown: 6 },
  { id: "duo", x: -16.5, z: -23, max: 2, min: 2, countdown: 10 },
  { id: "trio", x: -5.5, z: -23, max: 3, min: 3, countdown: 11 },
  { id: "squad", x: 5.5, z: -23, max: 4, min: 4, countdown: 12 },
  { id: "hard", x: 16.5, z: -23, max: 4, min: 4, countdown: 12, unlockShift: 6 },
  { id: "endless", x: 27.5, z: -23, max: 1, min: 1, countdown: 6, unlockShift: 20 },
] as const;
export type ZoneDef = (typeof ZONES)[number] & { unlockShift?: number };
export const ZONE_TICK_MS = 100;
// A full multi-player zone cuts the countdown to this (time to read the plaque, or step out).
export const ZONE_FULL_SECONDS = 3;
export const ZONE_LAUNCH_MS = 1100; // "LAUNCHING..." before the team is made
export const ZONE_COOLDOWN_MS = 2500;
// Team actions (message `act`): relayed to the sender's teammates only. Bounded in size and rate.
export const ACT_KIND_PATTERN = /^[a-z][a-zA-Z0-9:_-]{0,31}$/;
export const ACT_MAX_BYTES = 4096;
export const ACT_MAX_PER_SECOND = 60;
// Teams of 2+ never get the tutorial shift.
export const TEAM_MIN_SHIFT = 2;

// Boxity reporting cadence: stats + leaderboard scores every STATS_EVERY_MS (and on leave).
export const STATS_EVERY_MS = 60 * 1000;
