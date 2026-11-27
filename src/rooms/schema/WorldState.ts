import { schema, t, type SchemaType } from "@colyseus/schema";

// The live roster: who is in the room. Durable progress lives in Mongo (src/db.ts).
export const PlayerState = schema(
  {
    username: t.string().default(""), // Bloxity displayName/username (platform-verified when signed in)
    signedIn: t.boolean().default(false), // has a verified Bloxity id: only signed-in players are saved
    pfp: t.string().default(""), // Bloxity profile picture URL ("" = none)
    boxityId: t.string().default(""), // Boxity account id ("legion_..." minus the prefix) so clients can match chat bubbles
    // Presence (presence.ts): what the others draw in the lobby, relayed as sent but bounded.
    x: t.float32().default(0), // feet position, m (shift rooms sit far away: clients draw only the lobby)
    z: t.float32().default(0),
    yaw: t.float32().default(0), // heading, rad
    speed: t.float32().default(0), // m/s, drives the walk animation
    emote: t.string().default(""), // the Boxity emote id being played ("" = none)
    outfit: t.string().default(""), // Boxity outfit key (what they wear)
    team: t.string().default(""), // the shift team they are on ("" = in the lobby); clients in a shift draw only their team
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

// A shift zone in the lobby (zones.ts): real players only.
export const ZoneState = schema(
  {
    count: t.uint8().default(0), // players standing in it who will launch (never above the zone's max)
    phase: t.string().default("idle"), // idle | counting | launching | cooldown
    left: t.uint8().default(0), // whole seconds until launch while counting
    open: t.boolean().default(true), // false = nobody inside has unlocked it yet
  },
  "ZoneState",
);
export type ZoneState = SchemaType<typeof ZoneState>;

// A team in a shift: made when a zone launches, gone when its last member leaves the shift.
export const TeamState = schema(
  {
    zone: t.string().default(""),
    size: t.uint8().default(1), // players it launched with (members now = players whose `team` is this key)
    n: t.uint16().default(1), // shift number (0 = the client's own, Endless)
    hard: t.boolean().default(false),
    host: t.string().default(""), // sessionId of the member whose client decides what is random or timed; moves on when they leave
  },
  "TeamState",
);
export type TeamState = SchemaType<typeof TeamState>;

export const WorldState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    zones: t.map(ZoneState), // keyed by zone id
    teams: t.map(TeamState), // keyed by team id
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
