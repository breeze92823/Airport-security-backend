import { MongoClient, type Collection } from "mongodb";

// Bloxity Legion hosting injects MONGODB_URI per game+channel -- an isolated database with
// scoped credentials. A local `npm start` normally has no Mongo reachable, so a missing or
// unreachable URI must degrade to "no persistence" rather than crash the room.

export interface SavedQuest {
  id: string;
  progress: number;
  done: boolean;
}

// The persisted client state (what `saveProgress` carries, see sanitize.ts). The signed-in
// player's save lives here (the client keeps a local copy only for guests / offline play).
export interface PlayerDoc {
  _id: string; // `legion_<boxity id>` -- see WorldRoom.ts (guests are never saved)
  username?: string; // display name as of the last save
  cash?: number;
  owned?: string[]; // owned class ids
  equipped?: string; // the worn class (an owned one)
  gear?: Record<string, number>; // gear id -> count
  gearOn?: string | null; // the equipped gear id (one the player has), or null
  upgrades?: Record<string, number>; // upgrade id -> level
  gifts?: { day: string; list: number[] }; // playtime gifts claimed that day
  perks?: string[];
  boostUntil?: number; // ms epoch, Double Pay
  vaultAt?: number; // ms epoch of the last Payroll Vault collect
  bestShift?: number; // only ever goes up
  bestHard?: number; // only ever goes up
  shifts?: number; // shifts completed, only ever goes up
  quests?: { day: string; list: SavedQuest[] };
  statuesSeen?: string[];
  tutorialDone?: boolean; // finished or skipped the first-shift tutorial; only ever becomes true
  totalEarned?: number; // lifetime cash earned, only ever goes up
  // Written by the server only (never by saveProgress): what Boxity has already been told, so
  // the weekly-cash board adds up each cash gain once.
  reportedEarned?: number;
  lastSeen?: number; // epoch ms of the last activity
  version: number;
  updatedAt: Date;
}

let client: MongoClient | null = null;
let players: Collection<PlayerDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist");
    return;
  }
  try {
    client = new MongoClient(uri);
    await client.connect();
    // No dbName passed to .db() -- the injected URI already points at this game+channel's database.
    players = client.db().collection<PlayerDoc>("players");
    console.log("[db] connected to MongoDB");
  } catch (err) {
    console.warn("[db] connect failed -- player progress will not persist:", err);
    client = null;
    players = null;
  }
}

// Null whenever Mongo is unset/unreachable -- every caller must treat that as "skip persistence".
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// Test-only seam: exercise the save/load logic against an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
