// Kids' quiz segment (16:9): question, three illustrated answer cards that pop in as the narrator reads them,
// a 3-2-1 countdown ring, then a green reveal of the right card plus a one-line explanation. Audio is mixed outside.
import React from "react";
import { AbsoluteFill, Img, Sequence, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { loadFont } from "@remotion/google-fonts/Fredoka";
const { fontFamily } = loadFont("normal", { weights: ["600", "700"], subsets: ["latin"] });

export interface QuizOption { letter: string; text: string; img: string; at: number }
export interface QuizQuestion { n: number; of: number; question: string; options: QuizOption[]; correct: number; why: string;
  start: number; len: number; countdownAt: number; revealAt: number; whyAt: number;
  figure?: string }   // figure: optional picture strip (96 px high) under the question (E02 challenge cards); absent = E01 layout
// lines: optional extra text lines under the pill (launch-reel end card); absent = unchanged series card.
export interface QuizCard { title: string; accent: string; subtitle: string; bg: string; start: number; len: number; medal?: string; lines?: string[]; titleSize?: number }   // titleSize: px, default 150 (long titles overflow at 150)
// countdown = first number of the ring (3 = E01, 5 for E02 challenge cards); reveal=false stops the card before the green reveal/banner; badge replaces "CHALLENGE n of N".
export interface QuizProps { total: number; bg: string; questions: QuizQuestion[]; intro?: QuizCard; award?: QuizCard; countdown?: number; reveal?: boolean; badge?: string }

// Round absolute start and end frames, not start and length, so back-to-back segments never gap or overlap by a frame.
const span = (start: number, len: number, fps: number) => {
  const from = Math.round(start * fps);
  return { from, durationInFrames: Math.max(1, Math.round((start + len) * fps) - from) };
};

const INK = "#1B1A2A"; const BADGE = ["#2F7DE1", "#FF8A1F", "#8E5BD8"]; const GREEN = "#2BB673";

const Card: React.FC<{ o: QuizOption; i: number; q: QuizQuestion; reveal: boolean }> = ({ o, i, q, reveal }) => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig(); const t = f / fps;
  const pop = spring({ frame: f - Math.round(o.at * fps), fps, config: { damping: 11, stiffness: 170 } });
  const rv = spring({ frame: f - Math.round(q.revealAt * fps), fps, config: { damping: 12, stiffness: 140 } });
  const right = i === q.correct; const revealed = reveal && t >= q.revealAt;
  const scale = interpolate(pop, [0, 1], [0.3, 1]) * (revealed && right ? interpolate(rv, [0, 1], [1, 1.07]) : 1);
  const bob = (revealed && !right ? 0 : 7) * Math.sin(t * 2.2 + i * 2.1);   // idle float so the frame never sits still
  return (
    <div style={{ width: 540, height: 540, borderRadius: 40, background: "#FFF6E5", border: `${revealed && right ? 12 : 6}px solid ${revealed && right ? GREEN : INK}`,
                  opacity: (t >= o.at ? 1 : 0) * (revealed && !right ? interpolate(rv, [0, 1], [1, 0.35]) : 1),
                  filter: revealed && !right ? `grayscale(${rv})` : "none", transform: `translateY(${bob}px) scale(${scale}) rotate(${bob * 0.12}deg)`, position: "relative",
                  boxShadow: revealed && right ? `0 0 ${60 * rv}px ${GREEN}` : "0 14px 0 rgba(0,0,0,.28)", display: "flex", flexDirection: "column", alignItems: "center", overflow: "visible" }}>
      {o.img && <Img src={staticFile(o.img)} style={{ width: 360, height: 360, marginTop: 14, borderRadius: 24, objectFit: "cover" }} />}
      <div style={{ fontFamily, fontWeight: 600, fontSize: 40, lineHeight: 1.1, color: INK, textAlign: "center", padding: "10px 26px 0" }}>{o.text}</div>
      <div style={{ position: "absolute", top: -34, left: -30, width: 96, height: 96, borderRadius: 48, background: BADGE[i], border: `6px solid ${INK}`,
                    color: "#fff", fontFamily, fontWeight: 700, fontSize: 58, display: "flex", alignItems: "center", justifyContent: "center" }}>{o.letter}</div>
      {revealed && right && (
        <div style={{ position: "absolute", top: -40, right: -34, width: 110, height: 110, borderRadius: 55, background: GREEN, border: `6px solid ${INK}`,
                      color: "#fff", fontSize: 72, fontWeight: 700, fontFamily, display: "flex", alignItems: "center", justifyContent: "center", transform: `scale(${rv})` }}>✓</div>
      )}
    </div>
  );
};

const Countdown: React.FC<{ q: QuizQuestion; from: number }> = ({ q, from }) => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig(); const t = f / fps - q.countdownAt;
  if (t < 0 || f / fps >= q.revealAt) return null;
  const n = Math.max(1, from - Math.floor(t)); const frac = 1 - t / (q.revealAt - q.countdownAt);
  const pulse = spring({ frame: Math.round((t % 1) * fps), fps, config: { damping: 9, stiffness: 220 } });
  const R = 74, C = 2 * Math.PI * R;
  return (
    <div style={{ position: "absolute", top: 36, right: 60, width: 190, height: 190 }}>
      <svg width={190} height={190}><circle cx={95} cy={95} r={R} fill="#FFF6E5" stroke={INK} strokeWidth={6} />
        <circle cx={95} cy={95} r={R} fill="none" stroke="#FF8A1F" strokeWidth={16} strokeDasharray={C} strokeDashoffset={C * (1 - frac)} transform="rotate(-90 95 95)" strokeLinecap="round" /></svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontFamily, fontWeight: 700, fontSize: 96, color: INK,
                    transform: `scale(${interpolate(pulse, [0, 1], [1.4, 1])})` }}>{n}</div>
    </div>
  );
};

const Question: React.FC<{ q: QuizQuestion; countdown: number; reveal: boolean; badge?: string }> = ({ q, countdown, reveal, badge }) => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig(); const t = f / fps;
  const enter = spring({ frame: f, fps, config: { damping: 14, stiffness: 120 } });
  const why = spring({ frame: f - Math.round(q.whyAt * fps), fps, config: { damping: 12, stiffness: 150 } });
  return (
    <AbsoluteFill style={{ transform: `translateX(${interpolate(enter, [0, 1], [400, 0])}px)`, opacity: enter }}>
      <div style={{ position: "absolute", top: 40, left: 0, right: 0, display: "flex", justifyContent: "center" }}>
        <div style={{ background: "#FF8A1F", color: "#fff", border: `5px solid ${INK}`, borderRadius: 40, padding: "6px 34px", fontFamily, fontWeight: 700, fontSize: 40 }}>
          {badge ?? <>CHALLENGE {q.n} of {q.of}</>}</div>
      </div>
      <div style={{ position: "absolute", top: 128, left: 250, right: 250, textAlign: "center", fontFamily, fontWeight: 700, fontSize: 68, lineHeight: 1.08, color: "#fff",
                    textShadow: `0 5px 0 ${INK}, 0 0 22px rgba(0,0,0,.6)`, transform: `scale(${1 + 0.015 * Math.sin(t * 2.6)})` }}>{q.question}</div>
      {q.figure && <Img src={staticFile(q.figure)} style={{ position: "absolute", top: 198, left: "50%", height: 96, transform: "translateX(-50%)" }} />}
      <div style={{ position: "absolute", top: 330, left: 0, right: 0, display: "flex", justifyContent: "center", gap: 70 }}>
        {q.options.map((o, i) => <Card key={i} o={o} i={i} q={q} reveal={reveal} />)}
      </div>
      <Countdown q={q} from={countdown} />
      {reveal && t >= q.whyAt && (
        <div style={{ position: "absolute", bottom: 34, left: 0, right: 0, display: "flex", justifyContent: "center" }}>
          <div style={{ background: GREEN, color: "#fff", border: `5px solid ${INK}`, borderRadius: 34, padding: "10px 40px", fontFamily, fontWeight: 700, fontSize: 46,
                        transform: `scale(${why})` }}>{q.why}</div>
        </div>
      )}
    </AbsoluteFill>
  );
};

const TitleCard: React.FC<{ c: QuizCard }> = ({ c }) => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig(); const t = f / fps;
  const pop = spring({ frame: f - 6, fps, config: { damping: 10, stiffness: 120 } }); const sub = spring({ frame: f - 24, fps, config: { damping: 14 } });
  const medal = c.medal ? spring({ frame: f - 2, fps, config: { damping: 8, stiffness: 110 } }) : 0;
  return (
    <AbsoluteFill>
      {c.bg && <Img src={staticFile(c.bg)} style={{ width: "100%", height: "100%", objectFit: "cover", transform: `scale(${1 + 0.05 * t / c.len})` }} />}
      <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 50%, rgba(27,26,42,.25), rgba(27,26,42,.7))" }} />
      {c.medal && Array.from({ length: 60 }).map((_, i) => {   // confetti: deterministic pseudo-random flakes
        const x = (i * 197) % 1920, sp = 160 + (i * 53) % 220, y = -60 + ((t * sp + (i * 89) % 1100) % 1200), col = ["#FF8A1F", "#2BB673", "#2F7DE1", "#F5C542", "#8E5BD8"][i % 5];
        return <div key={i} style={{ position: "absolute", left: x + 30 * Math.sin(t * 2 + i), top: y, width: 18, height: 10, background: col, borderRadius: 3, transform: `rotate(${t * 200 + i * 40}deg)` }} />;
      })}
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", flexDirection: "column" }}>
        {c.medal && (
          <div style={{ width: 300, height: 300, borderRadius: 150, background: "radial-gradient(circle at 35% 30%, #FFF3B0, #F5C542 45%, #C98F10)", border: `8px solid ${INK}`,
                        display: "flex", alignItems: "center", justifyContent: "center", transform: `scale(${medal}) rotate(${(1 - medal) * -40}deg)`, marginBottom: 30, boxShadow: "0 14px 0 rgba(0,0,0,.3)" }}>
            <Img src={staticFile(c.medal)} style={{ width: 210, height: 210, borderRadius: 105, border: `6px solid ${INK}` }} />
          </div>
        )}
        <div style={{ fontFamily, fontWeight: 700, fontSize: c.titleSize ?? 150, lineHeight: 1, color: "#fff", textAlign: "center", textShadow: `0 8px 0 ${INK}, 0 0 30px rgba(0,0,0,.5)`, transform: `scale(${pop})` }}>
          <span style={{ color: c.accent }}>{c.title.split(" ")[0]}</span> {c.title.split(" ").slice(1).join(" ")}</div>
        <div style={{ marginTop: 34, background: "#FFF6E5", color: INK, border: `6px solid ${INK}`, borderRadius: 40, padding: "12px 44px", maxWidth: "86%", textAlign: "center", fontFamily, fontWeight: 600, fontSize: 52,
                      opacity: sub, transform: `translateY(${(1 - sub) * 40}px)` }}>{c.subtitle}</div>
        {(c.lines ?? []).map((ln, i) => {
          const s = spring({ frame: f - 34 - i * 8, fps, config: { damping: 14 } });
          return <div key={i} style={{ marginTop: i ? 10 : 40, fontFamily, fontWeight: 700, fontSize: 58, lineHeight: 1.15, color: "#fff", textAlign: "center",
                                       textShadow: `0 5px 0 ${INK}, 0 0 20px rgba(0,0,0,.5)`, opacity: s, transform: `translateY(${(1 - s) * 30}px)` }}>{ln}</div>;
        })}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const Quiz: React.FC<QuizProps> = ({ bg, questions, total, intro, award, countdown = 3, reveal = true, badge }) => {
  const { fps } = useVideoConfig(); const f = useCurrentFrame();
  const pan = 28 * Math.sin((f / fps) * 0.45);   // slow continuous pan: the quiz never sits on a frozen frame
  return (
    <AbsoluteFill style={{ background: INK }}>
      {bg && <Img src={staticFile(bg)} style={{ width: "100%", height: "100%", objectFit: "cover", transform: `scale(1.07) translateX(${pan}px)` }} />}
      <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 45%, rgba(27,26,42,.35), rgba(27,26,42,.75))" }} />
      {questions.map((q, i) => (
        <Sequence key={i} {...span(q.start, q.len, fps)}><Question q={q} countdown={countdown} reveal={reveal} badge={badge} /></Sequence>
      ))}
      {[intro, award].filter(Boolean).map((c, i) => (
        <Sequence key={`c${i}`} {...span(c!.start, c!.len, fps)}><TitleCard c={c!} /></Sequence>
      ))}
    </AbsoluteFill>
  );
};
