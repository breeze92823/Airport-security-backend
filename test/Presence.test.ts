import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

describe("presence", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("relays pose, emote and outfit through the roster, bounded", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { outfitKey: "o1_s12" });
    await sleep(50);
    const p = room.state.players.get(a.sessionId)!;
    assert.strictEqual(p.outfit, "o1_s12");

    a.send("pose", { x: 12.5, z: -3, yaw: 1.2, speed: 4 });
    a.send("emote", { id: "000000000000000000000e01" });
    a.send("look", { outfitKey: "bad key!<script>" });
    await sleep(80);
    assert.deepStrictEqual([p.x, p.z], [12.5, -3]);
    assert.strictEqual(p.emote, "000000000000000000000e01");
    assert.strictEqual(p.outfit, "o1_s12", "an invalid outfit key is ignored");

    a.send("pose", { x: 1e12, z: "no", speed: -9999 });
    a.send("emote", { id: null });
    await sleep(80);
    assert.strictEqual(p.x, 5000);
    assert.strictEqual(p.z, -3);
    assert.strictEqual(p.speed, 60);
    assert.strictEqual(p.emote, "");
  });

  it("makes a private room when asked (Play with friends)", async () => {
    const room = await colyseus.createRoom<WorldState>("world", { private: true });
    assert.strictEqual((room as any).listing?.private ?? (room as any)._listing?.private, true);
  });
});
