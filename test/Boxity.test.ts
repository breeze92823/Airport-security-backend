import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { BADGES, badgeKeysFor, validStatValues } from "../src/boxity.js";
import { fakePlayers, sleep, stubBoxity } from "./fakePlayers.js";
import { testServer } from "./server.js";

describe("boxity", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  let boxity: ReturnType<typeof stubBoxity>;
  const used = new Set<string>();
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    used.clear();
    boxity = stubBoxity({
      "/auth/game-token/verify": (_b, h) => (/tok-(\w+)/.test(h.Authorization ?? "") ? { json: { valid: true, user: { _id: /tok-(\w+)/.exec(h.Authorization!)![1], username: "p" } } } : { status: 401, json: {} }),
      "/ads/reward/verify": (b) => {
        if (used.has(b.rewardToken)) return { json: { valid: false, reason: "unknown" } };
        used.add(b.rewardToken);
        return { json: { valid: b.rewardToken.startsWith("good"), userId: b.rewardToken.endsWith("-u9") ? "u9" : null } };
      },
    });
  });
  afterEach(() => {
    boxity.restore();
    __setPlayersForTest(null);
  });

  it("grants Double Pay only for a verified, single-use ad token that is this player's", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { token: "tok-u9" });
    c.onMessage("noProgress", () => {});
    const results: any[] = [];
    c.onMessage("adResult", (m: any) => results.push(m));
    fake.release();
    await sleep(150);

    c.send("claimAd", { kind: "boost", rewardToken: "bad-u9" });
    c.send("claimAd", { kind: "boost", rewardToken: "good-u9" });
    c.send("claimAd", { kind: "boost", rewardToken: "good-u9" }); // replay
    c.send("claimAd", { kind: "boost", rewardToken: "good-someoneelse" }); // a guest token on a signed-in player
    c.send("claimAd", { kind: "nope", rewardToken: "good-u9" });
    await sleep(300);
    assert.strictEqual(results.filter((r) => r.ok).length, 1, "exactly one grant");
    const ok = results.find((r) => r.ok);
    assert.ok(ok.boostUntil > Date.now() + 9 * 60_000 && ok.boostUntil <= Date.now() + 10 * 60_000 + 1000);
    assert.strictEqual((fake.docs.get("legion_u9") as any).boostUntil, ok.boostUntil);
  });

  it("declares badges, awards what the saved doc earned and never reports over-ceiling stats", async () => {
    assert.ok(validStatValues({ cash: 5, best_shift: -1, total_earned: 1e13, shifts_completed: NaN }).cash === 5);
    assert.deepStrictEqual(Object.keys(validStatValues({ best_shift: -1, total_earned: 1e13, shifts_completed: NaN })), []);
    assert.ok(badgeKeysFor({ bestShift: 5, bestHard: 0, shifts: 5, totalEarned: 0, owned: ["rookie"], gearKinds: 0 }).includes("shift_5"));
    assert.ok(BADGES.length <= 50 && new Set(BADGES.map((b) => b.key)).size === BADGES.length);
  });
});
