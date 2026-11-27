import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const DUO = { x: -16.5, z: -23 };
const TRIO = { x: -5.5, z: -23 };
const SQUAD = { x: 5.5, z: -23 };
const HARD = { x: 16.5, z: -23 };

describe("shift zones", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("counts real players, starts only once the zone is full and launches them as one team", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { username: "Ann" });
    const b = await colyseus.connectTo(room, { username: "Bo" });
    const got: any[] = [];
    a.onMessage("launch", (m) => got.push(m));
    b.onMessage("launch", (m) => got.push(m));
    a.send("rank", { bestShift: 7, bestHard: 0 });
    b.send("rank", { bestShift: 3, bestHard: 0 });

    a.send("pose", { ...DUO, yaw: 0, speed: 0 });
    await sleep(400);
    const zone = room.state.zones.get("duo")!;
    assert.strictEqual(zone.count, 1);
    assert.strictEqual(zone.phase, "idle", "a two-slot zone waits for its second player");
    assert.strictEqual(room.state.zones.get("squad")!.count, 0);

    b.send("pose", { ...DUO, yaw: 0, speed: 0 });
    await sleep(400);
    assert.strictEqual(zone.count, 2);
    assert.ok(zone.left <= 3, `left ${zone.left}`);
    await sleep(4200);
    assert.strictEqual(got.length, 2);
    const m = got[0];
    assert.strictEqual(m.size, 2);
    assert.strictEqual(m.zone, "duo");
    assert.strictEqual(m.n, 4, "the lowest next shift among the members");
    assert.deepStrictEqual([...m.names].sort(), ["Ann", "Bo"]);
    assert.strictEqual(got[1].team, m.team);
    assert.strictEqual(got[1].seed, m.seed);
    const pa = room.state.players.get(a.sessionId)!;
    assert.strictEqual(pa.team, m.team);
    assert.strictEqual(room.state.teams.get(m.team)!.size, 2);
    assert.strictEqual(zone.count, 0, "players on a team no longer stand in the zone");

    // Leaving the shift returns each to the lobby; the empty team is removed.
    a.send("shiftExit");
    await sleep(150);
    assert.strictEqual(pa.team, "");
    assert.ok(room.state.teams.has(m.team));
    await b.leave();
    await sleep(250);
    assert.strictEqual(room.state.teams.size, 0);
  });

  it("keeps a team of two off the tutorial shift", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, {});
    const b = await colyseus.connectTo(room, {});
    let n = -1;
    a.onMessage("launch", (m) => (n = m.n));
    b.onMessage("launch", () => {});
    a.send("pose", { ...DUO, yaw: 0, speed: 0 });
    b.send("pose", { ...DUO, yaw: 0, speed: 0 });
    await sleep(4700);
    assert.strictEqual(n, 2);
  });

  it("relays team actions to teammates only and moves the host on when they leave", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, {});
    const b = await colyseus.connectTo(room, {});
    const c = await colyseus.connectTo(room, {}); // stays in the lobby
    let team = "";
    const got: Record<string, any[]> = { a: [], b: [], c: [] };
    a.onMessage("launch", (m) => (team = m.team));
    b.onMessage("launch", () => {});
    a.onMessage("act", (m) => got.a.push(m));
    b.onMessage("act", (m) => got.b.push(m));
    c.onMessage("act", (m) => got.c.push(m));

    c.send("act", { k: "desk", d: 1 });
    a.send("pose", { ...DUO, yaw: 0, speed: 0 });
    await sleep(150);
    b.send("pose", { ...DUO, yaw: 0, speed: 0 });
    await sleep(4700);
    assert.ok(team);
    assert.strictEqual(room.state.teams.get(team)!.host, a.sessionId, "the first member in is the host");

    a.send("act", { k: "desk", d: { station: 1, hit: "scanner" } });
    a.send("act", { k: "Bad Kind!", d: 1 });
    a.send("act", { k: "big", d: "x".repeat(5000) });
    c.send("act", { k: "desk", d: 2 });
    await sleep(150);
    assert.deepStrictEqual(got.b, [{ from: a.sessionId, k: "desk", d: { station: 1, hit: "scanner" } }]);
    assert.strictEqual(got.a.length, 0, "the sender is not echoed");
    assert.strictEqual(got.c.length, 0, "nobody outside the team hears it");

    a.send("shiftExit");
    await sleep(150);
    assert.strictEqual(room.state.teams.get(team)!.host, b.sessionId);
  });

  it("DUO waits until it is full and starts over if someone leaves", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, {});
    const b = await colyseus.connectTo(room, {});
    a.onMessage("launch", () => {});
    b.onMessage("launch", () => {});
    a.send("pose", { ...DUO, yaw: 0, speed: 0 });
    await sleep(500);
    const zone = room.state.zones.get("duo")!;
    assert.strictEqual(zone.count, 1);
    assert.strictEqual(zone.phase, "idle", "one player in a two-slot zone never starts the countdown");
    await sleep(11500);
    assert.strictEqual(zone.phase, "idle", "and it keeps waiting however long it takes");
    assert.strictEqual(room.state.players.get(a.sessionId)!.team, "");

    b.send("pose", { ...DUO, yaw: 0, speed: 0 });
    await sleep(400);
    assert.strictEqual(zone.phase, "counting");
    b.send("pose", { ...SQUAD, yaw: 0, speed: 0 }); // steps out before it launches
    await sleep(400);
    assert.strictEqual(zone.phase, "idle");
    assert.strictEqual(room.state.zones.get("squad")!.phase, "idle", "a lone player in SQUAD waits too");
    assert.strictEqual(room.state.zones.get("squad")!.count, 1);
  });

  it("TRIO waits for its third player, then launches a crew of three on the crew-of-three rate", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const p = await Promise.all([0, 1, 2].map(() => colyseus.connectTo(room, {})));
    const got: any[] = [];
    p.forEach((c) => c.onMessage("launch", (m) => got.push(m)));
    p[0].send("pose", { ...TRIO, yaw: 0, speed: 0 });
    p[1].send("pose", { ...TRIO, yaw: 0, speed: 0 });
    await sleep(500);
    const zone = room.state.zones.get("trio")!;
    assert.strictEqual(zone.count, 2);
    assert.strictEqual(zone.phase, "idle", "two of three does not start");
    p[2].send("pose", { ...TRIO, yaw: 0, speed: 0 });
    await sleep(4500);
    assert.strictEqual(got.length, 3);
    assert.strictEqual(got[0].size, 3);
    assert.strictEqual(got[0].zone, "trio");
    assert.strictEqual(got[0].n, 2);
  });

  it("SQUAD and Hard Mode need all four slots, and Hard Mode a member who unlocked it", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const p = await Promise.all([0, 1, 2, 3].map(() => colyseus.connectTo(room, {})));
    p.forEach((c) => c.onMessage("launch", () => {}));
    for (const c of p.slice(0, 3)) c.send("pose", { ...SQUAD, yaw: 0, speed: 0 });
    await sleep(500);
    const squad = room.state.zones.get("squad")!;
    assert.strictEqual(squad.count, 3);
    assert.strictEqual(squad.phase, "idle", "three of four does not start");
    p[3].send("pose", { ...SQUAD, yaw: 0, speed: 0 });
    await sleep(400);
    assert.strictEqual(squad.phase, "counting");

    // Hard Mode: full, but nobody has unlocked it yet -> closed; one who has opens it.
    for (const c of p) c.send("pose", { ...HARD, yaw: 0, speed: 0 });
    await sleep(400);
    const hard = room.state.zones.get("hard")!;
    assert.strictEqual(hard.count, 4);
    assert.strictEqual(hard.open, false);
    assert.strictEqual(hard.phase, "idle");
    p[0].send("rank", { bestShift: 9, bestHard: 2 });
    await sleep(400);
    assert.strictEqual(hard.open, true);
    assert.strictEqual(hard.phase, "counting");
  });
});
