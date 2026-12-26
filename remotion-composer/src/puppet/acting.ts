// Pure staging maths for PuppetSample: props types and per-character acting state at time t.
// No React here, so scripts/puppet-acting.test.ts can run it under plain node.

export type Line = { who: string; start: number; dur: number; env: number[] };
export type CutRig = { w: number; h: number; neck: number; pivot: [number, number]; eyes: number[][]; mouth: number[]; skin: string; arm?: { pivot: [number, number] } };
export type Cast = { x: number; ground: number; height: number; facing: 1 | -1; phase: number };
// gait: run / walk / slowmo (exaggerated slow-motion walk)
export type Move = { who: string; t0: number; t1: number; fromX: number; toX: number; gait: "run" | "walk" | "slowmo" };
// kind: hop | point | lean (amt deg) | tilt (amt deg) | laugh | think
export type Beat = { who: string; kind: string; t0: number; t1: number; amt?: number };
export type Shot = { t0: number; zoom: number; cx: number; cy: number; t1?: number; zoomTo?: number; cxTo?: number; cyTo?: number }; // optional eased push between t0 and t1
// props drawn as clean vector art; keyed poses are eased between keys
export type Key = { t: number; x: number; y: number; s?: number; r?: number; o?: number };
export type Item = { id: string; kind: "car" | "track" | "flag" | "bird" | "books" | "button" | "box" | "glint" | "key" | "image" | "shade" | "plaque"; color?: string; base?: number; src?: string; w?: number; h?: number; filter?: string; text?: string; keys?: Key[]; path?: string; width?: number; flip?: boolean; brick?: boolean };
export type PuppetSampleProps = {
  style: "cutout" | "vector";
  dir: string;
  plate: string;
  audio: string;
  total: number;
  cast: Record<string, Cast>;
  order: string[]; // back-to-front draw order
  moves: Move[];
  lines: Line[];
  beats: Beat[];
  blinks: Record<string, number[]>;
  shots: Shot[];
  rig: Record<string, CutRig>;
  items?: Item[];
};

export const ease = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * (3 - 2 * p));
export const ramp = (t: number, a: number, b: number) => ease((t - a) / (b - a));
// 0 -> 1 -> 0 envelope over a beat with short attack/release
export const hold = (t: number, a: number, b: number) => ramp(t, a, a + Math.min(0.25, (b - a) / 3)) - ramp(t, b - Math.min(0.3, (b - a) / 3), b);

// Per-character acting state at time t (seconds), shared by both styles. All acting is data (props).
export function acting(who: string, t: number, p: PuppetSampleProps) {
  const c = p.cast[who];
  let env = 0;
  let speaking = false;
  for (const l of p.lines) {
    if (l.who !== who) continue;
    const k = Math.floor((t - l.start) * 30);
    if (k >= 0 && k < l.env.length) {
      env = l.env[k];
      speaking = true;
    }
  }
  const breathe = Math.sin((t / 2.6) * Math.PI * 2 + c.phase);
  let blink = 0;
  for (const b of p.blinks[who] || []) {
    const d = (t - b) * 30;
    if (d >= 0 && d < 5) blink = Math.sin((d / 5) * Math.PI);
  }
  let x = c.x;
  let hop = 0;
  let lean = 0;
  let facing: number = c.facing;
  for (const m of p.moves) {
    if (m.who !== who) continue;
    if (t < m.t0) { x = m.fromX; break; }
    if (t > m.t1) { x = m.toX; continue; }
    const q = (t - m.t0) / (m.t1 - m.t0);
    const prog = m.gait === "run" ? 1 - (1 - q) * (1 - q) : m.gait === "slowmo" ? q : ease(q);
    x = m.fromX + (m.toX - m.fromX) * prog;
    facing = m.toX >= m.fromX ? 1 : -1; // characters face where they move
    const steps = m.gait === "run" ? 3.2 : m.gait === "walk" ? 1.8 : 0.55;
    hop = Math.abs(Math.sin((t - m.t0) * Math.PI * steps)) * (m.gait === "run" ? 16 : m.gait === "walk" ? 7 : 22);
    lean = m.gait === "run" ? 6 : m.gait === "slowmo" ? 3 * Math.sin((t - m.t0) * Math.PI * 0.55) : 2;
    break; // the active move decides; a later move must not overwrite it
  }
  let headTilt = speaking ? 2.2 * env * Math.sin(t * 11) : 0;
  let headLift = speaking ? -4 * env : 0;
  let point = 0;
  for (const b of p.beats) {
    if (b.who !== who || t < b.t0 - 0.05 || t > b.t1 + 0.05) continue;
    const e = hold(t, b.t0, b.t1);
    if (b.kind === "hop") { const q = (t - b.t0) / (b.t1 - b.t0); if (q > 0 && q < 1) hop += Math.sin(q * Math.PI) * (b.amt ?? 45); }
    if (b.kind === "point") point = Math.max(point, e * ((b.amt ?? 138) / 138)); // amt = arm angle in degrees
    if (b.kind === "lean") lean += (b.amt ?? 4) * e;
    if (b.kind === "tilt") headTilt += (b.amt ?? 5) * e;
    if (b.kind === "shake") headTilt += 7 * Math.sin(t * 15) * e;
    if (b.kind === "nod") headLift += 9 * Math.sin(t * 16) * e;
    if (b.kind === "face" && t >= b.t0 && t <= b.t1) facing = (b.amt ?? 1) >= 0 ? 1 : -1; // turn to face a direction
    if (b.kind === "think") { headTilt += -6 * e; headLift += -3 * e; }
    if (b.kind === "laugh") { headTilt += 3 * Math.sin(t * 26) * e - 4 * e; hop += Math.abs(Math.sin(t * 13)) * 6 * e; env = Math.max(env, (0.45 + 0.35 * Math.abs(Math.sin(t * 17))) * e); }
  }
  return { env, speaking, breathe, blink, headTilt, headLift, hop, lean, point, x, facing };
}

// Defaults that render (as an empty stage) with no input props; each composition overrides what it needs.
export const PUPPET_DEFAULTS: PuppetSampleProps = {
  style: "cutout", dir: "", plate: "", audio: "", total: 10,
  cast: {}, order: [], moves: [], lines: [], beats: [], blinks: {},
  shots: [{ t0: 0, zoom: 1, cx: 960, cy: 540 }], rig: {},
};
