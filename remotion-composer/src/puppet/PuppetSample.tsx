// Brothers Forever puppet sample: one staged scene, two character styles ("cutout" from the approved
// 2D art, "vector" redraw). Staging, timing and mouth envelopes are shared data; styles differ only
// in how a character is drawn.
import React, { useEffect, useRef, useState } from "react";
import { AbsoluteFill, Audio, Img, continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

// SVG <image> is not load-awaited by Remotion (only <Img> is): a large or newly mounted one is missing from the first frames a render worker paints
// (build m2: the 3.2/3.3 inserts lost frames). Hold the frame until it has loaded (or failed, so a missing file stays the blank it always was).
const SImg: React.FC<{ href: string } & React.SVGProps<SVGImageElement>> = ({ href, ...rest }) => {
  const [h] = useState(() => delayRender(`image ${href}`));
  const done = useRef(false);
  const go = () => { if (!done.current) { done.current = true; continueRender(h); } };
  useEffect(() => () => go(), []); // unmounted before the load: release the handle
  return <image href={href} {...rest} onLoad={go} onError={go} />;
};

type Line = { who: string; start: number; dur: number; env: number[] };
type CutRig = { w: number; h: number; neck: number; pivot: [number, number]; eyes: number[][]; mouth: number[]; skin: string; arm?: { pivot: [number, number] } };
type Cast = { x: number; ground: number; height: number; facing: 1 | -1; phase: number };
// gait: run / walk / slowmo (exaggerated slow-motion walk)
type Move = { who: string; t0: number; t1: number; fromX: number; toX: number; gait: "run" | "walk" | "slowmo" };
// kind: hop | point | lean (amt deg) | tilt (amt deg) | laugh | think
type Beat = { who: string; kind: string; t0: number; t1: number; amt?: number };
type Shot = { t0: number; zoom: number; cx: number; cy: number; t1?: number; zoomTo?: number; cxTo?: number; cyTo?: number }; // optional eased push between t0 and t1
// props drawn as clean vector art; keyed poses are eased between keys
type Key = { t: number; x: number; y: number; s?: number; r?: number; o?: number };
type Item = { id: string; kind: "car" | "track" | "flag" | "bird" | "books" | "button" | "box" | "glint" | "key" | "image" | "shade" | "plaque"; color?: string; base?: number; src?: string; w?: number; h?: number; filter?: string; text?: string; keys?: Key[]; path?: string; width?: number; flip?: boolean; brick?: boolean };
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

const ease = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * (3 - 2 * p));
const ramp = (t: number, a: number, b: number) => ease((t - a) / (b - a));
// 0 -> 1 -> 0 envelope over a beat with short attack/release
const hold = (t: number, a: number, b: number) => ramp(t, a, a + Math.min(0.25, (b - a) / 3)) - ramp(t, b - Math.min(0.3, (b - a) / 3), b);

// Per-character acting state at time t (seconds), shared by both styles. All acting is data (props).
function acting(who: string, t: number, p: PuppetSampleProps) {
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

// ---------------------------------------------------------------- cutout style
const CutoutCharacter: React.FC<{ who: string; t: number; p: PuppetSampleProps }> = ({ who, t, p }) => {
  const r = p.rig[who];
  const s = p.cast[who];
  const a = acting(who, t, p);
  const scale = s.height / r.h;
  const [px, py] = r.pivot;
  const [mx, my, mw] = r.mouth;
  const open = a.env;
  const mouthH = 6 + 34 * open * (mw / 80);
  const mouthW = mw * (0.5 + 0.3 * open);
  const bearded = who === "baba";
  return (
    <g transform={`translate(${a.x} ${s.ground - a.hop}) scale(${a.facing * scale} ${scale})`}>
      <ellipse cx={0} cy={0} rx={r.w * 0.42} ry={r.w * 0.07} fill="rgba(40,25,15,0.22)" transform={`translate(0 ${a.hop / scale})`} />
      <g transform={`rotate(${a.lean}) scale(1 ${1 + 0.006 * a.breathe}) translate(${-r.w / 2} ${-r.h})`}>
        <g transform={`translate(${px} ${py + a.headLift}) rotate(${a.headTilt}) translate(${-px} ${-py})`}>
          <SImg href={staticFile(`${p.dir}/${who}_head.png`)} width={r.w} height={r.h} />
          {r.eyes.map(([cx, cy, rx, ry], i) => (
            <g key={i}>
              <clipPath id={`eye-${who}-${i}`}>
                <ellipse cx={cx} cy={cy} rx={rx * 1.05} ry={ry * 1.05} />
              </clipPath>
              <rect x={cx - rx * 1.1} y={cy - ry * 1.1} width={rx * 2.2} height={ry * 2.2 * a.blink} fill={r.skin} clipPath={`url(#eye-${who}-${i})`} />
              {a.blink > 0.6 && <path d={`M${cx - rx} ${cy + ry * 0.15} Q${cx} ${cy + ry * 0.45} ${cx + rx} ${cy + ry * 0.15}`} stroke="#3a1d14" strokeWidth={4} fill="none" />}
            </g>
          ))}
          {open > 0.04 && (
            <g>
              {!bearded && <ellipse cx={mx} cy={my} rx={mw * 0.62} ry={12 + mouthH * 0.35} fill={r.skin} />}
              <path
                d={`M${mx - mouthW / 2} ${my - 2} Q${mx} ${my - 6} ${mx + mouthW / 2} ${my - 2} Q${mx + mouthW * 0.35} ${my + mouthH} ${mx} ${my + mouthH} Q${mx - mouthW * 0.35} ${my + mouthH} ${mx - mouthW / 2} ${my - 2} Z`}
                fill="#5b1d1a" stroke="#3a1410" strokeWidth={bearded ? 2 : 3}
              />
              <ellipse cx={mx} cy={my + mouthH * 0.72} rx={mouthW * 0.26} ry={mouthH * 0.24} fill="#e0736c" />
              {open > 0.45 && <rect x={mx - mouthW * 0.32} y={my - 2} width={mouthW * 0.64} height={Math.min(7, mouthH * 0.25)} rx={2} fill="#fff" />}
            </g>
          )}
        </g>
        {r.arm && (
          <g transform={`rotate(${-4 * a.breathe * 0.3 - 138 * a.point} ${r.arm.pivot[0]} ${r.arm.pivot[1]})`}>
            <SImg href={staticFile(`${p.dir}/${who}_arm.png`)} width={r.w} height={r.h} />
          </g>
        )}
        <SImg href={staticFile(`${p.dir}/${who}_body.png`)} width={r.w} height={r.h} />
      </g>
    </g>
  );
};

// ---------------------------------------------------------------- vector style
type Look = {
  skin: string; hair: string; shirt: string; shirtDark: string; pants: string; shorts: boolean;
  shoe: string; shoeAccent: string; sash?: boolean; beard?: boolean; glasses?: boolean; openShirt?: boolean;
  head: number; // head radius as fraction of height
  messy?: boolean;
};
const LOOKS: Record<string, Look> = {
  siddhant: { skin: "#d9906b", hair: "#22191a", shirt: "#fbfbf8", shirtDark: "#1f2b4d", pants: "#2c3a63", shorts: false, shoe: "#f4f4f2", shoeAccent: "#c9c9c9", sash: true, head: 0.145 },
  parth: { skin: "#d38a66", hair: "#1e1718", shirt: "#a8cde3", shirtDark: "#6f9cba", pants: "#cdb38a", shorts: true, shoe: "#e9b23c", shoeAccent: "#3f7fb3", head: 0.16, messy: true },
  baba: { skin: "#e2a07c", hair: "#1c1a1a", shirt: "#7d7f3f", shirtDark: "#5d5f2c", pants: "#2f3650", shorts: false, shoe: "#7a4a2a", shoeAccent: "#5a3420", beard: true, glasses: true, openShirt: true, head: 0.105 },
};
const INK = "#2a1a17";

const VectorCharacter: React.FC<{ who: string; t: number; p: PuppetSampleProps }> = ({ who, t, p }) => {
  const L = LOOKS[who];
  const s = p.cast[who];
  const a = acting(who, t, p);
  // Drawn in a 1000-unit tall space, feet at y=0, facing right; mirrored for facing left.
  const k = s.height / 1000;
  const R = L.head * 1000; // head radius
  const headCy = -1000 + R;
  const neckY = headCy + R * 0.92;
  const shoulderY = neckY + 25;
  const hipY = who === "baba" ? -480 : -440;
  const torsoW = who === "baba" ? 230 : 215;
  const legTop = hipY - 10;
  const sw = 7;
  const swing = 3 * a.breathe;
  const armLen = hipY - shoulderY + 70;
  const backArm = (
    <g transform={`translate(${-torsoW / 2 + 10} ${shoulderY + 20}) rotate(${6 + swing})`}>
      <rect x={-22} y={0} width={44} height={armLen} rx={22} fill={L.skin} stroke={INK} strokeWidth={sw} />
      <rect x={-27} y={-6} width={54} height={armLen * 0.36} rx={20} fill={L.shirt} stroke={INK} strokeWidth={sw} />
      <circle cx={0} cy={armLen} r={27} fill={L.skin} stroke={INK} strokeWidth={sw} />
    </g>
  );
  // front arm rotates forward to point at whoever the character faces
  const frontRot = -4 - swing - 160 * a.point; // "A higher ramp" - hand up
  const frontArm = (
    <g transform={`translate(${torsoW / 2 - 6} ${shoulderY + 20}) rotate(${frontRot})`}>
      <rect x={-23} y={0} width={46} height={armLen} rx={23} fill={L.skin} stroke={INK} strokeWidth={sw} />
      <rect x={-28} y={-6} width={56} height={armLen * 0.36} rx={20} fill={L.openShirt ? L.shirt : L.shirt} stroke={INK} strokeWidth={sw} />
      {a.point > 0.5 ? (
        <g transform={`translate(0 ${armLen})`}>
          <circle r={26} fill={L.skin} stroke={INK} strokeWidth={sw} />
          <rect x={-9} y={10} width={18} height={44} rx={9} fill={L.skin} stroke={INK} strokeWidth={sw - 2} />
        </g>
      ) : (
        <circle cx={0} cy={armLen} r={28} fill={L.skin} stroke={INK} strokeWidth={sw} />
      )}
    </g>
  );
  const legs = [-1, 1].map((side) => {
    const lx = side * torsoW * 0.22;
    return (
      <g key={side}>
        <rect x={lx - 34} y={legTop} width={68} height={-legTop - 40} rx={26} fill={L.shorts ? L.skin : L.pants} stroke={INK} strokeWidth={sw} />
        {L.shorts && <rect x={lx - 42} y={legTop} width={84} height={(-legTop) * 0.42} rx={16} fill={L.pants} stroke={INK} strokeWidth={sw} />}
        <path d={`M${lx - 44} -6 Q${lx - 46} -62 ${lx} -62 Q${lx + 58} -60 ${lx + 76} -18 Q${lx + 80} -2 ${lx + 60} 0 L${lx - 40} 0 Z`} fill={L.shoe} stroke={INK} strokeWidth={sw} />
        <path d={`M${lx - 40} -12 L${lx + 70} -12`} stroke={L.shoeAccent} strokeWidth={10} />
      </g>
    );
  });
  const torso = (
    <g>
      <path d={`M${-torsoW / 2} ${shoulderY + 30} Q${-torsoW / 2} ${shoulderY} ${-torsoW / 2 + 40} ${shoulderY} L${torsoW / 2 - 40} ${shoulderY} Q${torsoW / 2} ${shoulderY} ${torsoW / 2} ${shoulderY + 30} L${torsoW / 2 + 6} ${hipY + 20} L${-torsoW / 2 - 6} ${hipY + 20} Z`}
        fill={L.openShirt ? "#f7f7f4" : L.shirt} stroke={INK} strokeWidth={sw} />
      {L.openShirt && (
        <g fill={L.shirt} stroke={INK} strokeWidth={sw}>
          <path d={`M${-torsoW / 2} ${shoulderY + 30} Q${-torsoW / 2} ${shoulderY} ${-torsoW / 2 + 40} ${shoulderY} L${-30} ${shoulderY} L${-24} ${hipY + 20} L${-torsoW / 2 - 6} ${hipY + 20} Z`} />
          <path d={`M${torsoW / 2} ${shoulderY + 30} Q${torsoW / 2} ${shoulderY} ${torsoW / 2 - 40} ${shoulderY} L${34} ${shoulderY} L${30} ${hipY + 20} L${torsoW / 2 + 6} ${hipY + 20} Z`} />
          {[0.3, 0.55, 0.8].map((f) => (
            <line key={f} x1={-torsoW / 2} x2={torsoW / 2} y1={shoulderY + (hipY - shoulderY) * f} y2={shoulderY + (hipY - shoulderY) * f} stroke={L.shirtDark} strokeWidth={5} opacity={0.6} />
          ))}
        </g>
      )}
      {L.sash && (
        <g clipPath={`url(#torso-${who})`}>
          <path d={`M${torsoW / 2 - 30} ${shoulderY - 10} L${torsoW / 2 + 20} ${shoulderY + 20} L${-torsoW / 2 + 10} ${hipY + 40} L${-torsoW / 2 - 40} ${hipY + 10} Z`} fill="#d8343c" />
          <path d={`M${torsoW / 2 + 5} ${shoulderY + 10} L${torsoW / 2 + 40} ${shoulderY + 40} L${-torsoW / 2 + 40} ${hipY + 60} L${-torsoW / 2 + 5} ${hipY + 35} Z`} fill={L.shirtDark} />
        </g>
      )}
      <clipPath id={`torso-${who}`}>
        <rect x={-torsoW / 2} y={shoulderY} width={torsoW} height={hipY - shoulderY + 20} />
      </clipPath>
      {/* collar */}
      <path d={`M-38 ${shoulderY - 4} L0 ${shoulderY + 34} L38 ${shoulderY - 4} L22 ${shoulderY + 30} L0 ${shoulderY + 34} L-22 ${shoulderY + 30} Z`} fill={L.openShirt ? L.shirt : L.shirt} stroke={INK} strokeWidth={sw - 1} />
      {!L.shorts && <rect x={-torsoW / 2 - 4} y={hipY + 6} width={torsoW + 8} height={20} rx={6} fill={L.pants} stroke={INK} strokeWidth={sw} />}
    </g>
  );
  // face: 3/4 view, features shifted toward the facing side
  const fx = R * 0.18;
  const eyeY = headCy + R * 0.12;
  const eyeR = R * (L.beard ? 0.13 : 0.2);
  const eyes = [
    { x: fx - R * 0.33, rx: eyeR, ry: eyeR * 1.1 },
    { x: fx + R * 0.33, rx: eyeR * 0.8, ry: eyeR * 1.05 },
  ];
  const open = a.env;
  const mouthY = headCy + R * (L.beard ? 0.52 : 0.55);
  const mw = R * (0.42 + 0.12 * open);
  const mh = R * 0.36 * open;
  const head = (
    <g transform={`translate(0 ${a.headLift}) rotate(${a.headTilt} 0 ${neckY})`}>
      <rect x={-R * 0.22} y={neckY - R * 0.3} width={R * 0.44} height={R * 0.45} fill={L.skin} stroke={INK} strokeWidth={sw} />
      {/* back ear */}
      <ellipse cx={-R * 0.86} cy={headCy + R * 0.12} rx={R * 0.17} ry={R * 0.24} fill={L.skin} stroke={INK} strokeWidth={sw} />
      <ellipse cx={0} cy={headCy} rx={R} ry={R * (L.beard ? 1.12 : 1)} fill={L.skin} stroke={INK} strokeWidth={sw} />
      {L.beard && (
        <path d={`M${-R * 0.82} ${headCy + R * 0.45} Q${-R * 0.75} ${headCy + R * 1.3} ${fx} ${headCy + R * 1.3} Q${R * 0.95} ${headCy + R * 1.15} ${R * 0.92} ${headCy + R * 0.45} Q${R * 0.7} ${headCy + R * 0.5} ${R * 0.55} ${headCy + R * 0.48} Q${fx} ${headCy + R * 0.38} ${-R * 0.2} ${headCy + R * 0.48} Q${-R * 0.5} ${headCy + R * 0.5} ${-R * 0.82} ${headCy + R * 0.45} Z`} fill={L.hair} stroke={INK} strokeWidth={sw} />
      )}
      {/* hair */}
      <path
        d={L.messy
          ? `M${-R * 1.05} ${headCy + R * 0.1} Q${-R * 1.2} ${headCy - R * 0.9} ${-R * 0.2} ${headCy - R * 1.12} L${-R * 0.05} ${headCy - R * 1.35} L${R * 0.15} ${headCy - R * 1.1} L${R * 0.45} ${headCy - R * 1.28} L${R * 0.5} ${headCy - R * 1.0} Q${R * 1.15} ${headCy - R * 0.8} ${R * 1.0} ${headCy - R * 0.1} Q${R * 0.7} ${headCy - R * 0.55} ${R * 0.2} ${headCy - R * 0.45} L${R * 0.05} ${headCy - R * 0.3} L${-R * 0.15} ${headCy - R * 0.5} Q${-R * 0.7} ${headCy - R * 0.45} ${-R * 0.8} ${headCy + R * 0.25} Z`
          : L.beard ? `M${-R * 0.98} ${headCy - R * 0.1} Q${-R * 1.05} ${headCy - R * 1.05} ${R * 0.1} ${headCy - R * 1.15} Q${R * 1.05} ${headCy - R * 1.1} ${R * 0.98} ${headCy - R * 0.25} Q${R * 0.6} ${headCy - R * 0.62} ${-R * 0.2} ${headCy - R * 0.6} Q${-R * 0.7} ${headCy - R * 0.5} ${-R * 0.98} ${headCy - R * 0.1} Z`
          : `M${-R * 1.04} ${headCy + R * 0.15} Q${-R * 1.15} ${headCy - R * 1.0} ${R * 0.1} ${headCy - R * 1.12} Q${R * 1.1} ${headCy - R * 1.05} ${R * 1.02} ${headCy - R * 0.15} Q${R * 0.9} ${headCy - R * 0.6} ${R * 0.2} ${headCy - R * 0.55} Q${-R * 0.3} ${headCy - R * 0.5} ${-R * 0.55} ${headCy - R * 0.2} Q${-R * 0.75} ${headCy + R * 0.0} ${-R * 0.78} ${headCy + R * 0.3} Z`}
        fill={L.hair} stroke={INK} strokeWidth={sw}
      />
      {/* brows */}
      {eyes.map((e, i) => (
        <rect key={i} x={e.x - e.rx * 1.05} y={eyeY - e.ry - R * 0.2 - (a.speaking ? 4 * open : 0)} width={e.rx * 2.1} height={R * 0.09} rx={R * 0.045} fill={L.hair} />
      ))}
      {/* eyes */}
      {eyes.map((e, i) => (
        <g key={i}>
          <ellipse cx={e.x} cy={eyeY} rx={e.rx} ry={e.ry * (1 - a.blink * 0.92)} fill="#fff" stroke={INK} strokeWidth={sw - 2} />
          {a.blink < 0.5 && (
            <g>
              <circle cx={e.x + e.rx * 0.22} cy={eyeY + 2} r={e.rx * 0.66} fill="#6b3a22" />
              <circle cx={e.x + e.rx * 0.3} cy={eyeY + 2} r={e.rx * 0.36} fill="#1b0f0b" />
              <circle cx={e.x + e.rx * 0.5} cy={eyeY - e.ry * 0.3} r={e.rx * 0.17} fill="#fff" />
            </g>
          )}
        </g>
      ))}
      {L.glasses && (
        <g fill="none" stroke="#1b1b1b" strokeWidth={9}>
          {eyes.map((e, i) => (
            <rect key={i} x={e.x - e.rx * 1.9} y={eyeY - e.ry * 1.7} width={e.rx * 3.8} height={e.ry * 3.2} rx={e.rx * 1.2} />
          ))}
          <line x1={eyes[0].x + eyes[0].rx * 1.9} x2={eyes[1].x - eyes[1].rx * 1.9} y1={eyeY - 6} y2={eyeY - 6} />
        </g>
      )}
      {/* nose */}
      <path d={`M${fx + R * 0.08} ${headCy + R * 0.22} Q${fx + R * 0.28} ${headCy + R * 0.36} ${fx + R * 0.06} ${headCy + R * 0.4}`} fill="none" stroke={INK} strokeWidth={sw - 2} strokeLinecap="round" />
      {/* mouth */}
      {open > 0.04 ? (
        <g>
          <path d={`M${fx - mw / 2} ${mouthY} Q${fx} ${mouthY - 4} ${fx + mw / 2} ${mouthY} Q${fx + mw * 0.4} ${mouthY + mh + 10} ${fx} ${mouthY + mh + 10} Q${fx - mw * 0.4} ${mouthY + mh + 10} ${fx - mw / 2} ${mouthY} Z`} fill="#5b1d1a" stroke={INK} strokeWidth={sw - 2} />
          <ellipse cx={fx} cy={mouthY + mh * 0.75 + 6} rx={mw * 0.25} ry={mh * 0.22 + 2} fill="#e0736c" />
        </g>
      ) : (
        <path d={`M${fx - R * 0.2} ${mouthY} Q${fx} ${mouthY + R * 0.13} ${fx + R * 0.2} ${mouthY - R * 0.02}`} fill="none" stroke={INK} strokeWidth={sw - 1} strokeLinecap="round" />
      )}
      {!L.beard && <ellipse cx={fx + R * 0.55} cy={headCy + R * 0.42} rx={R * 0.14} ry={R * 0.08} fill="#e0705f" opacity={0.25} />}
    </g>
  );
  return (
    <g transform={`translate(${a.x} ${s.ground - a.hop}) scale(${a.facing * k} ${k})`}>
      <ellipse cx={0} cy={0} rx={230} ry={36} fill="rgba(40,25,15,0.22)" transform={`translate(0 ${a.hop / k})`} />
      <g transform={`rotate(${a.lean}) scale(1 ${1 + 0.006 * a.breathe})`}>
        {backArm}
        {legs}
        {torso}
        {head}
        {frontArm}
      </g>
    </g>
  );
};

function keyAt(keys: Key[], t: number): Key {
  if (t <= keys[0].t) return keys[0];
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1], b = keys[i];
    if (t <= b.t) {
      const q = ease((t - a.t) / Math.max(b.t - a.t, 1e-6));
      const L = (u?: number, v?: number, d = 0) => (u ?? d) + ((v ?? d) - (u ?? d)) * q;
      return { t, x: L(a.x, b.x), y: L(a.y, b.y), s: L(a.s, b.s, 1), r: L(a.r, b.r), o: L(a.o, b.o, 1) };
    }
  }
  return keys[keys.length - 1];
}

const CarArt: React.FC<{ brick?: boolean }> = ({ brick }) => (
  // side view, 200 units long, wheels on y=0, facing +x
  <g strokeLinejoin="round">
    <path d="M-98 -18 Q-100 -46 -70 -50 L-38 -54 Q-14 -84 22 -84 Q56 -84 76 -56 L92 -50 Q102 -46 100 -22 L98 -10 L-96 -10 Z" fill="#2f6fd6" stroke="#1b1a2a" strokeWidth={6} />
    <path d="M-26 -56 Q-8 -78 18 -78 L22 -56 Z" fill="#bfe3f7" stroke="#1b1a2a" strokeWidth={4} />
    <path d="M30 -56 L28 -78 Q52 -78 66 -58 Z" fill="#bfe3f7" stroke="#1b1a2a" strokeWidth={4} />
    <path d="M-92 -34 L-72 -36" stroke="#ffe9a8" strokeWidth={6} strokeLinecap="round" />
    <path d="M-60 -30 L84 -30" stroke="#5c93ea" strokeWidth={4} />
    {[-58, 60].map((wx) => (
      <g key={wx}>
        <circle cx={wx} cy={-6} r={22} fill="#2a2a2e" stroke="#151515" strokeWidth={5} />
        <circle cx={wx} cy={-6} r={9} fill="#b8bcc4" />
      </g>
    ))}
    {brick && (
      <g transform="translate(-34 -84)" stroke="#5a1410" strokeWidth={5}>
        {[0, 1, 2, 3].map((k) => (
          <rect key={k} x={4 + k * 18} y={-48} width={13} height={10} rx={3} fill="#e2483d" />
        ))}
        <rect x={-2} y={-40} width={82} height={40} rx={4} fill="#d93a30" />
      </g>
    )}
  </g>
);

const ItemView: React.FC<{ it: Item; t: number }> = ({ it, t }) => {
  if (it.kind === "track") {
    const w = it.width ?? 26;
    const op = it.keys ? keyAt(it.keys, t).o ?? 1 : 1;
    if (op <= 0.01) return null;
    return (
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" opacity={op}>
        <path d={it.path} stroke="rgba(40,25,15,0.18)" strokeWidth={w + 14} transform="translate(0 10)" />
        <path d={it.path} stroke="#3a1a10" strokeWidth={w + 10} />
        <path d={it.path} stroke="#f07d1a" strokeWidth={w} />
        <path d={it.path} stroke="#ffad5c" strokeWidth={w * 0.22} transform={`translate(0 ${-w * 0.2})`} />
      </g>
    );
  }
  if (!it.keys) return null;
  const k = keyAt(it.keys, t);
  if ((k.o ?? 1) <= 0.01) return null;
  if (it.kind === "books") {
    // stack of books from key y (top) down to base y; x is the stack centre
    const top = k.y, base = it.base ?? 862, h = 34, cols = ["#3f6fb5", "#d9534a", "#e8b33c", "#4f9a5a", "#8a5fb0", "#e0783a"];
    const n = Math.max(1, Math.round((base - top) / h));
    return (
      <g stroke="#2a1a14" strokeWidth={4} opacity={k.o ?? 1}>
        {Array.from({ length: n }).map((_, i) => (
          <g key={i}>
            <rect x={k.x - 70 + (i % 2) * 6} y={base - (i + 1) * h} width={140} height={h} rx={4} fill={cols[i % cols.length]} />
            <line x1={k.x - 58 + (i % 2) * 6} x2={k.x + 58 + (i % 2) * 6} y1={base - (i + 1) * h + h * 0.5} y2={base - (i + 1) * h + h * 0.5} stroke="#fff" strokeWidth={3} opacity={0.5} />
          </g>
        ))}
      </g>
    );
  }
  if (it.kind === "plaque") {
    return (
      <g opacity={k.o ?? 1} transform={`translate(${k.x} ${k.y}) rotate(${k.r ?? 0}) scale(${k.s ?? 1})`}>
        <rect x={-560} y={-110} width={1120} height={220} rx={26} fill="#b98d35" stroke="#5a3d12" strokeWidth={10} />
        <rect x={-530} y={-80} width={1060} height={160} rx={16} fill="none" stroke="#8a6420" strokeWidth={5} />
        {[-500, 500].map((cx) => <circle key={cx} cx={cx} cy={0} r={14} fill="#8a6420" />)}
        <text x={0} y={22} textAnchor="middle" fontFamily="Georgia, serif" fontSize={70} fontWeight={700} letterSpacing={6} fill="#5a3d12" style={{ textShadow: "0 2px 0 rgba(255,235,170,.6)" }}>{it.text}</text>
      </g>
    );
  }
  if (it.kind === "shade") {
    // a soft shadow sweeping in from the right (someone arriving off-screen)
    return (
      <g opacity={(k.o ?? 1) * 0.32}>
        <defs>
          <linearGradient id={`shade-${it.id}`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#000" stopOpacity={0} />
            <stop offset="0.35" stopColor="#000" stopOpacity={1} />
          </linearGradient>
        </defs>
        <rect x={k.x} y={0} width={2400} height={1080} fill={`url(#shade-${it.id})`} />
      </g>
    );
  }
  if (it.kind === "image") {
    return (
      <g opacity={k.o ?? 1} transform={`translate(${k.x} ${k.y}) rotate(${k.r ?? 0}) scale(${k.s ?? 1})`}>
        <SImg href={staticFile(it.src!)} x={-(it.w ?? 400) / 2} y={-(it.h ?? 300) / 2} width={it.w ?? 400} height={it.h ?? 300} style={it.filter ? { filter: it.filter } : undefined} />
      </g>
    );
  }
  if (it.kind === "box") {
    // wooden keepsake box; r tips it over (pivot at bottom-right corner); the lid swings open as it tips
    const tip = Math.min(Math.abs(k.r ?? 0) / 90, 1);
    return (
      <g opacity={k.o ?? 1} transform={`translate(${k.x} ${k.y}) rotate(${k.r ?? 0}) scale(${k.s ?? 1})`} stroke="#2a160c" strokeWidth={5} strokeLinejoin="round">
        <rect x={-150} y={-110} width={150} height={110} rx={6} fill="#8a5a33" />
        <line x1={-150} x2={0} y1={-70} y2={-70} stroke="#6b4325" strokeWidth={4} />
        <line x1={-150} x2={0} y1={-35} y2={-35} stroke="#6b4325" strokeWidth={4} />
        {[-150, -18].map((cx) => <rect key={cx} x={cx} y={-110} width={18} height={18} fill="#c9a24a" strokeWidth={3} />)}
        <g transform={`rotate(${-75 * tip} -150 -110)`}>
          <rect x={-156} y={-132} width={162} height={26} rx={6} fill="#9b6a3e" />
        </g>
      </g>
    );
  }
  if (it.kind === "glint") {
    const pulse = 0.6 + 0.4 * Math.abs(Math.sin(t * 6));
    return (
      <g opacity={(k.o ?? 1) * pulse} transform={`translate(${k.x} ${k.y}) rotate(${t * 40}) scale(${(k.s ?? 1) * pulse})`}>
        <path d="M0 -40 L8 -8 L40 0 L8 8 L0 40 L-8 8 L-40 0 L-8 -8 Z" fill="#fff6c8" stroke="#f2c94c" strokeWidth={3} />
      </g>
    );
  }
  if (it.kind === "key") {
    return (
      <g opacity={k.o ?? 1} transform={`translate(${k.x} ${k.y}) rotate(${k.r ?? 0}) scale(${k.s ?? 1})`} stroke="#4a3210" strokeWidth={5} strokeLinejoin="round">
        <path d="M-40 -48 Q0 -78 40 -48 Q70 0 40 48 Q0 78 -40 48 Q-70 0 -40 -48 Z" fill="#c9a24a" />
        <circle cx={0} cy={-28} r={14} fill="#f3e6c4" />
        <rect x={-10} y={48} width={20} height={190} rx={6} fill="#c9a24a" />
        <path d="M10 180 L44 180 L44 200 L28 200 L28 214 L44 214 L44 236 L10 236 Z" fill="#c9a24a" />
        {it.text && <text x={0} y={22} textAnchor="middle" fontFamily="Georgia, serif" fontSize={30} fontWeight={700} fill="#5a3d12" stroke="none">{it.text}</text>}
      </g>
    );
  }
  if (it.kind === "button") {
    const press = (k.r ?? 0) > 0 ? 1 : 0; // r>0 while pressed
    return (
      <g transform={`translate(${k.x} ${k.y}) scale(${k.s ?? 1})`} stroke="#1b1a1a" strokeWidth={5}>
        <path d="M-60 0 L-50 -40 L50 -40 L60 0 Z" fill="#8d9096" />
        <ellipse cx={0} cy={-40} rx={42} ry={12} fill="#2b2b2e" />
        <ellipse cx={0} cy={-46 + press * 8} rx={32} ry={10} fill="#e0423a" />
        <rect x={-32} y={-62 + press * 8} width={64} height={16} fill="#e0423a" stroke="none" />
        <ellipse cx={0} cy={-62 + press * 8} rx={32} ry={10} fill="#f0645b" />
      </g>
    );
  }
  if (it.kind === "bird") {
    // small muted songbird; wings flap only while it is moving between keys
    const prev = keyAt(it.keys, t - 1 / 30);
    const moving = Math.abs(prev.x - k.x) + Math.abs(prev.y - k.y) > 0.5;
    const wing = moving ? Math.sin(t * 48) * 0.9 : 0.15;
    const c = it.color ?? "#8a6a52";
    return (
      <g transform={`translate(${k.x} ${k.y}) scale(${(it.flip ? -1 : 1) * (k.s ?? 1)} ${k.s ?? 1})`} stroke="#2a1a14" strokeWidth={3}>
        <path d="M-26 0 Q-20 -22 4 -20 Q22 -20 24 -6 Q22 8 0 10 Q-18 10 -26 0 Z" fill={c} />
        <circle cx={18} cy={-14} r={11} fill={c} />
        <circle cx={21} cy={-16} r={2.5} fill="#1a1010" stroke="none" />
        <path d="M28 -14 L37 -11 L28 -9 Z" fill="#e7a43a" strokeWidth={2} />
        <path d="M-32 2 L-44 -6 L-42 6 Z" fill={c} />
        <path d={`M-6 -12 Q-14 ${-12 - 26 * wing} -30 ${-8 - 22 * wing} Q-16 -2 -6 -12 Z`} fill="#6f5442" />
        {!moving && <path d="M-4 10 L-4 18 M6 10 L6 18" strokeWidth={2.5} />}
      </g>
    );
  }
  const body = it.kind === "car" ? <CarArt brick={it.brick} /> : (
    <g stroke="#1b1a1a" strokeWidth={4}>
      <line x1={0} y1={0} x2={0} y2={-120} />
      {[0, 1, 2, 3].map((r) => [0, 1, 2, 3, 4].map((c) => <rect key={`${r}${c}`} x={c * 14} y={-120 + r * 12} width={14} height={12} fill={(r + c) % 2 ? "#fff" : "#1b1a1a"} strokeWidth={1} />))}
    </g>
  );
  return (
    <g opacity={k.o ?? 1} transform={`translate(${k.x} ${k.y}) rotate(${k.r ?? 0}) scale(${(it.flip ? -1 : 1) * (k.s ?? 1)} ${k.s ?? 1})`}>{body}</g>
  );
};

export const PuppetSample: React.FC<PuppetSampleProps> = (p) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const Char = p.style === "cutout" ? CutoutCharacter : VectorCharacter;
  // camera: hard cuts between framings of the one master stage (positions never change across cuts)
  let shot = p.shots[0];
  for (const s of p.shots) if (s.t0 <= t) shot = s;
  const q = shot.t1 ? ease((t - shot.t0) / (shot.t1 - shot.t0)) : 0;
  const lerp = (a: number, b: number | undefined) => (b === undefined ? a : a + (b - a) * q);
  const z = shot.t1 ? lerp(shot.zoom, shot.zoomTo) : shot.zoom * (1 + 0.004 * (t - shot.t0)); // push, or slow drift-in
  const cx = Math.min(Math.max(lerp(shot.cx, shot.cxTo), 960 / z), 1920 - 960 / z);
  const cy = Math.min(Math.max(lerp(shot.cy, shot.cyTo), 540 / z), 1080 - 540 / z);
  return (
    <AbsoluteFill style={{ backgroundColor: "#000", overflow: "hidden" }}>
      <AbsoluteFill style={{ transform: `translate(${960 - cx * z}px, ${540 - cy * z}px) scale(${z})`, transformOrigin: "0 0" }}>
        <Img src={staticFile(p.plate)} style={{ width: 1920, height: 1080 }} />
        <svg viewBox="0 0 1920 1080" width={1920} height={1080} style={{ position: "absolute", inset: 0 }}>
          {p.order.map((w) => {
            const it = (p.items || []).find((i) => i.id === w);
            return it ? <ItemView key={w} it={it} t={t} /> : <Char key={w} who={w} t={t} p={p} />;
          })}
        </svg>
      </AbsoluteFill>
      <Audio src={staticFile(p.audio)} />
    </AbsoluteFill>
  );
};
