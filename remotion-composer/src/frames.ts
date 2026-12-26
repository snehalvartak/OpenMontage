// Seconds -> frames for timed segments. Snap the product to 6 decimals before rounding, so float noise
// (44.44 + 1.01 = 45.449999…) cannot push a boundary down a frame and leave a gap between segments.
export const toFrame = (t: number, fps: number) => Math.round(Number((t * fps).toFixed(6)));

// A segment from absolute start and end frames: back-to-back segments neither gap nor overlap.
export const span = (start: number, len: number, fps: number) => {
  const from = toFrame(start, fps);
  return { from, durationInFrames: Math.max(1, toFrame(start + len, fps) - from) };
};
