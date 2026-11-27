import assert from "assert";

import { sanitizeProgress } from "../src/sanitize.js";

describe("sanitizeProgress", () => {
  it("bounds numbers and drops unknown fields", () => {
    const p: any = sanitizeProgress({ cash: 1e99, totalEarned: -5, bestShift: 3.9, hack: true, boostUntil: "x" });
    assert.strictEqual(p.cash, 1e12);
    assert.strictEqual(p.totalEarned, 0);
    assert.strictEqual(p.bestShift, 3);
    assert.ok(!("hack" in p) && !("boostUntil" in p));
  });
  it("keeps only slug ids and an equipped class that is owned", () => {
    const p: any = sanitizeProgress({ owned: ["rookie", "radar", "../x", "radar"], equipped: "k9", gear: { taser: 2, "bad id": 1, soda: 0 }, perks: ["luckybadge"] });
    assert.deepStrictEqual(p.owned, ["rookie", "radar"]);
    assert.strictEqual(p.equipped, undefined);
    assert.deepStrictEqual(p.gear, { taser: 2 });
  });
  it("checks the quest shape", () => {
    const p: any = sanitizeProgress({ quests: { day: "2026-11-27", list: [{ id: "walk", progress: 12, done: false }, { id: "!", progress: 1 }] } });
    assert.deepStrictEqual(p.quests, { day: "2026-11-27", list: [{ id: "walk", progress: 12, done: false }] });
    assert.strictEqual((sanitizeProgress({ quests: { day: "x", list: [] } }) as any).quests, undefined);
    assert.strictEqual(sanitizeProgress("nope"), null);
  });
  it("keeps upgrades, the equipped gear and the day's claimed gifts in bounds", () => {
    const p: any = sanitizeProgress({ gear: { taser: 1 }, gearOn: "taser", upgrades: { nerves: 3, "bad id": 2, cooler: 0, overtime: 1e9 }, gifts: { day: "2026-11-27", list: [0, 2, 2, -1, 1.5, 99, "x"] } });
    assert.strictEqual(p.gearOn, "taser");
    assert.deepStrictEqual(p.upgrades, { nerves: 3, overtime: 100 });
    assert.deepStrictEqual(p.gifts, { day: "2026-11-27", list: [0, 2] });
    const q: any = sanitizeProgress({ gear: {}, gearOn: "taser", gifts: { day: "nope", list: [] } });
    assert.strictEqual(q.gearOn, undefined);
    assert.strictEqual(q.gifts, undefined);
    assert.strictEqual((sanitizeProgress({ gearOn: null }) as any).gearOn, null);
  });
  it("stores the tutorial flag only as true, so a stale save cannot bring the tutorial back", () => {
    assert.strictEqual((sanitizeProgress({ tutorialDone: true }) as any).tutorialDone, true);
    assert.ok(!("tutorialDone" in (sanitizeProgress({ tutorialDone: false }) as any)));
    assert.ok(!("tutorialDone" in (sanitizeProgress({ tutorialDone: "yes" }) as any)));
  });
});
