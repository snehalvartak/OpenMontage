// 9:16 social reel: base video + chunky word-pop captions (kept above the Reels UI zone) + timed sticker texts.
import React from "react";
import { AbsoluteFill, OffthreadVideo, Sequence, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { toFrame } from "./frames";
import { loadFont } from "@remotion/google-fonts/LuckiestGuy";
const { fontFamily } = loadFont();

export interface ReelWord { word: string; startMs: number; endMs: number; pageBreakAfter?: boolean; top?: number }  // top: per-page override (e.g. below a face in a close-up)
export interface ReelText { text: string; in: number; out: number; top: number; size?: number; bg?: string; color?: string; tilt?: number }
export interface ReelProps { videoSrc: string; total: number; words: ReelWord[]; texts: ReelText[]; captionTop?: number }

const stroke = (px: number, c = "#000") => `${px}px ${px}px 0 ${c}, -${px}px ${px}px 0 ${c}, ${px}px -${px}px 0 ${c}, -${px}px -${px}px 0 ${c}, 0 ${px + 4}px 10px rgba(0,0,0,.45)`;

const Sticker: React.FC<{ t: ReelText }> = ({ t }) => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig();
  const s = spring({ frame: f, fps, config: { damping: 9, stiffness: 180 } });
  return (
    <AbsoluteFill style={{ alignItems: "center" }}>
      <div style={{ position: "absolute", top: t.top, maxWidth: 900, padding: "18px 34px", borderRadius: 26, background: t.bg ?? "#FFFFFF",
                    color: t.color ?? "#111", fontFamily, fontSize: t.size ?? 64, lineHeight: 1.12, textAlign: "center",
                    transform: `scale(${s}) rotate(${t.tilt ?? -2}deg)`, boxShadow: "0 10px 0 rgba(0,0,0,.25)" }}>{t.text}</div>
    </AbsoluteFill>
  );
};

const Caption: React.FC<{ words: ReelWord[]; top?: number }> = ({ words, top = 1400 }) => {
  const f = useCurrentFrame(); const { fps } = useVideoConfig(); const ms = (f / fps) * 1000;
  return (
    <AbsoluteFill style={{ alignItems: "center" }}>
      <div style={{ position: "absolute", top, width: 960, textAlign: "center", fontFamily, fontSize: 104, lineHeight: 1.08, textTransform: "uppercase" }}>
        {words.map((w, i) => {
          const on = w.startMs <= ms; const active = on && ms < w.endMs + 80;
          // Active word is highlighted by colour only. A scale pop does not change layout width, so popped words
          // overlapped their neighbours; unspoken words keep their slot (opacity 0) so the line never reflows.
          return <span key={i} style={{ display: "inline-block", margin: "0 14px", color: active ? "#FFE14D" : "#FFFFFF", opacity: on ? 1 : 0,
                                       whiteSpace: "nowrap", textShadow: stroke(6) }}>{w.word}</span>;
        })}
      </div>
    </AbsoluteFill>
  );
};

export const Reel: React.FC<ReelProps> = ({ videoSrc, words, texts, captionTop }) => {
  const { fps } = useVideoConfig();
  const pages: ReelWord[][] = []; let cur: ReelWord[] = [];
  words.forEach((w) => { cur.push(w); if (w.pageBreakAfter || cur.length === 3) { pages.push(cur); cur = []; } });
  if (cur.length) pages.push(cur);
  return (
    <AbsoluteFill style={{ background: "#000" }}>
      {videoSrc && <OffthreadVideo src={staticFile(videoSrc)} />}
      {pages.map((p, i) => {
        const a = Math.round((p[0].startMs / 1000) * fps);
        const end = Math.min(pages[i + 1] ? (pages[i + 1][0].startMs / 1000) * fps : Infinity, ((p[p.length - 1].endMs + 350) / 1000) * fps);
        return <Sequence key={`c${i}`} from={a} durationInFrames={Math.max(1, Math.round(end) - a)}><Caption words={p.map((w) => ({ ...w, startMs: w.startMs - p[0].startMs, endMs: w.endMs - p[0].startMs }))} top={p[0].top ?? captionTop} /></Sequence>;
      })}
      {texts.map((t, i) => (
        <Sequence key={`t${i}`} from={toFrame(t.in, fps)} durationInFrames={Math.max(1, toFrame(t.out, fps) - toFrame(t.in, fps))}><Sticker t={t} /></Sequence>
      ))}
    </AbsoluteFill>
  );
};
