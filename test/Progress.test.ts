import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { fakePlayers, sleep, stubBoxity } from "./fakePlayers.js";
import { testServer } from "./server.js";

// A verified token "tok-<id>" maps to Boxity user <id>; anything else is refused (a guest).
const verifier = () =>
  stubBoxity({
    "/auth/game-token/verify": (_b, h) => {
      const m = /^Bearer tok-(\w+)$/.exec(h.Authorization ?? "");
      return m ? { json: { valid: true, user: { _id: m[1], username: `user_${m[1]}`, displayName: `User ${m[1]}`, pfp: "https://static.bloxity.io/p.png" } } } : { status: 401, json: { valid: false } };
    },
  });

describe("progress", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  let boxity: ReturnType<typeof stubBoxity>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    boxity = verifier();
  });
  afterEach(() => {
    boxity.restore();
    __setPlayersForTest(null);
  });

  it("sends a verified player their progress and saves what they send back", async () => {
    const fake = fakePlayers([{ _id: "legion_u1", cash: 5000, owned: ["rookie", "radar"], equipped: "radar", bestShift: 4, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { token: "tok-u1" });
    let got: any = null;
    c.onMessage("progress", (m: any) => (got = m));
    fake.release();
    await sleep(150);
    assert.strictEqual(got?.cash, 5000);
    assert.deepStrictEqual(got?.owned, ["rookie", "radar"]);
    assert.strictEqual(room.state.players.get(c.sessionId)?.username, "User u1", "the name comes from the verified token");

    c.send("saveProgress", { cash: 7000, bestShift: 2, shifts: 3, totalEarned: 900, owned: ["rookie", "radar", "k9"], equipped: "k9", hack: 1 });
    await sleep(150);
    const doc = fake.docs.get("legion_u1")! as any;
    assert.strictEqual(doc.cash, 7000);
    assert.strictEqual(doc.equipped, "k9");
    assert.strictEqual(doc.bestShift, 4, "the best shift never goes down");
    assert.strictEqual(doc.shifts, 3);
    assert.ok(!("hack" in doc));
  });

  it("ignores a user id in the join options and never saves a guest", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const guest = await colyseus.connectTo(room, { userId: "legion_victim", username: "Mallory" });
    guest.onMessage("noProgress", () => {});
    fake.release();
    await sleep(150);
    guest.send("saveProgress", { cash: 99 });
    await sleep(150);
    assert.strictEqual(fake.docs.size, 0, "a guest is never written, whatever id it claims");
    assert.strictEqual(room.state.players.get(guest.sessionId)?.signedIn, false);
  });

  it("creates a new account's save once its load answered", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { token: "tok-new1" });
    let none = false;
    c.onMessage("noProgress", () => (none = true));
    c.send("saveProgress", { cash: 1 }); // before the load answered: dropped
    await sleep(50);
    assert.strictEqual(fake.docs.size, 0);
    fake.release();
    await sleep(150);
    assert.ok(none);
    c.send("saveProgress", { cash: 10 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("legion_new1")?.cash, 10);
  });

  it("keeps saving off when the save could not be read", async () => {
    const fake = fakePlayers([{ _id: "legion_u3", cash: 1e9, version: 1, updatedAt: new Date() }]);
    (fake as any).findOne = async () => {
      await fake.gate;
      throw new Error("down");
    };
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { token: "tok-u3" });
    let failed = false;
    c.onMessage("serverError", () => (failed = true));
    fake.release();
    await sleep(150);
    assert.ok(failed);
    c.send("saveProgress", { cash: 0 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("legion_u3")!.cash, 1e9, "the unread save is never overwritten");
  });
});
