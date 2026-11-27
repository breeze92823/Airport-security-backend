import { TEAM_MIN_SHIFT, ZONES, ZONE_COOLDOWN_MS, ZONE_FULL_SECONDS, ZONE_LAUNCH_MS, ZONE_SIZE, type ZoneDef } from "./constants.js";
import { TeamState, ZoneState, type WorldState } from "./rooms/schema/WorldState.js";

export type Rank = { bestShift: number; bestHard: number };
// What every member of a launching team is told (message `launch`).
export type LaunchMsg = { team: string; zone: string; n: number; hard: boolean; size: number; seed: number; names: string[] };

type Live = { def: ZoneDef; order: string[]; members: number; endsAt: number; until: number };

/**
 * The shift zones of one room. Occupancy comes from the players' relayed poses, so a client can
 * neither fake a head count nor start a countdown: only real players standing in the zone count.
 * `tick` runs the countdown (restarted when a member joins, cut short when the zone is full) and
 * makes a team at zero: every member's `team` is set and each is sent `launch`.
 */
export class ZoneDirector {
  private live: Live[] = [];
  private seq = 0;

  constructor(
    private state: WorldState,
    private rankOf: (sessionId: string) => Rank,
    private send: (sessionId: string, msg: LaunchMsg) => void,
  ) {
    for (const def of ZONES as readonly ZoneDef[]) {
      this.state.zones.set(def.id, new ZoneState());
      this.live.push({ def, order: [], members: 0, endsAt: 0, until: 0 });
    }
  }

  tick(now: number): void {
    for (const L of this.live) {
      const { def } = L;
      const zs = this.state.zones.get(def.id);
      if (!zs) continue;

      // Who is standing in it, in arrival order (the first `max` are the members).
      const inside = new Set<string>();
      this.state.players.forEach((p, sid) => {
        if (!p.team && Math.abs(p.x - def.x) < ZONE_SIZE.w / 2 && Math.abs(p.z - def.z) < ZONE_SIZE.d / 2) inside.add(sid);
      });
      L.order = L.order.filter((sid) => inside.has(sid));
      for (const sid of inside) if (!L.order.includes(sid)) L.order.push(sid);
      const members = L.order.slice(0, def.max);
      const grew = members.length > L.members;
      L.members = members.length;
      const open = !def.unlockShift || members.some((sid) => this.rankOf(sid).bestShift >= def.unlockShift!);
      zs.count = members.length;
      zs.open = open;

      if (zs.phase === "cooldown") {
        if (now < L.until) continue;
        zs.phase = "idle";
      }
      if (zs.phase === "launching") {
        if (now < L.until) continue;
        if (open && members.length >= def.min) this.launch(def, members);
        zs.phase = "cooldown";
        zs.left = 0;
        L.until = now + ZONE_COOLDOWN_MS;
        L.members = 0;
        continue;
      }
      if (!open || members.length < def.min) {
        zs.phase = "idle";
        zs.left = def.countdown;
        continue;
      }
      if (zs.phase === "idle" || grew) {
        zs.phase = "counting";
        L.endsAt = now + def.countdown * 1000;
      }
      if (def.max > 1 && members.length === def.max) L.endsAt = Math.min(L.endsAt, now + ZONE_FULL_SECONDS * 1000);
      if (now >= L.endsAt) {
        zs.phase = "launching";
        zs.left = 0;
        L.until = now + ZONE_LAUNCH_MS;
      } else zs.left = Math.ceil((L.endsAt - now) / 1000);
    }
  }

  private launch(def: ZoneDef, members: string[]): void {
    const hard = def.id === "hard";
    // The team plays the lowest next shift among its members, so nobody skips ahead.
    let n = 0;
    if (def.id !== "endless") {
      n = Math.min(...members.map((sid) => (hard ? this.rankOf(sid).bestHard : this.rankOf(sid).bestShift) + 1));
      n = Math.max(members.length > 1 ? TEAM_MIN_SHIFT : 1, n);
    }
    const id = `t${++this.seq}`;
    const team = new TeamState();
    team.zone = def.id;
    team.size = members.length;
    team.n = n;
    team.hard = hard;
    team.host = members[0];
    this.state.teams.set(id, team);
    const names = members.map((sid) => this.state.players.get(sid)?.username || "Player");
    const seed = Math.floor(Math.random() * 0x7fffffff);
    for (const sid of members) {
      const p = this.state.players.get(sid);
      if (p) p.team = id;
    }
    for (const sid of members) this.send(sid, { team: id, zone: def.id, n, hard, size: members.length, seed, names });
  }

  // A player left their shift (or the room): back to the lobby; an empty team is removed.
  leaveTeam(sessionId: string): void {
    const p = this.state.players.get(sessionId);
    const id = p?.team ?? "";
    if (p) p.team = "";
    this.prune(id);
  }

  // Call after a player was removed from the roster. A team whose host left gets a new one.
  prune(teamId?: string): void {
    const used = new Set<string>();
    const first = new Map<string, string>();
    const hosted = new Set<string>();
    this.state.players.forEach((p, sid) => {
      if (!p.team) return;
      used.add(p.team);
      if (!first.has(p.team)) first.set(p.team, sid);
      if (this.state.teams.get(p.team)?.host === sid) hosted.add(p.team);
    });
    for (const [id, sid] of first) {
      const team = this.state.teams.get(id);
      if (team && !hosted.has(id)) team.host = sid;
    }
    if (teamId !== undefined) {
      if (teamId && !used.has(teamId)) this.state.teams.delete(teamId);
      return;
    }
    for (const id of [...this.state.teams.keys()]) if (!used.has(id)) this.state.teams.delete(id);
  }
}
