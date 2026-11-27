import { EMOTE_MAX_LEN, OUTFIT_MAX_LEN, POSE_MAX, SPEED_MAX } from "./constants.js";
import type { PlayerState } from "./rooms/schema/WorldState.js";

const num = (v: unknown, max: number): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(-max, Math.min(max, v)) : null;

// The sender's pose { x, z, yaw, speed }, bounded. A bad field is ignored, never stored.
export function applyPose(p: PlayerState, msg: unknown): void {
  const m = (msg ?? {}) as Record<string, unknown>;
  const x = num(m.x, POSE_MAX);
  const z = num(m.z, POSE_MAX);
  const yaw = num(m.yaw, Math.PI * 4);
  const speed = num(m.speed, SPEED_MAX);
  if (x !== null) p.x = x;
  if (z !== null) p.z = z;
  if (yaw !== null) p.yaw = yaw;
  if (speed !== null) p.speed = Math.abs(speed);
}

// The Boxity outfit key: URL-safe characters only (o1_s..._p...), bounded. "" = the default look.
export function applyOutfit(p: PlayerState, raw: unknown): void {
  if (raw === "") p.outfit = "";
  else if (typeof raw === "string" && raw.length <= OUTFIT_MAX_LEN && /^[A-Za-z0-9_.-]+$/.test(raw)) p.outfit = raw;
}

// The emote id being played ("" or null = stopped): an opaque catalogue id, slug characters only.
export function applyEmote(p: PlayerState, raw: unknown): void {
  if (raw === null || raw === "") p.emote = "";
  else if (typeof raw === "string" && raw.length <= EMOTE_MAX_LEN && /^[A-Za-z0-9_-]+$/.test(raw)) p.emote = raw;
}
