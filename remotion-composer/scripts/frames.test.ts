// Run: node --test scripts/frames.test.ts (node strips the types)
import assert from "node:assert/strict";
import test from "node:test";
import { span, toFrame } from "../src/frames.ts";

test("back-to-back segments meet exactly at fractional boundaries", () => {
  for (const fps of [24, 25, 30, 60]) {
    let t = 0;
    for (const len of [1.01, 44.44, 0.37, 2.333, 1.5]) {
      const a = span(t, len, fps);
      const b = span(t + len, 1, fps);
      assert.equal(a.from + a.durationInFrames, b.from, `fps ${fps} start ${t} len ${len}`);
      t += len;
    }
  }
  assert.equal(toFrame(44.44 + 1.01, 30), 1364); // the reviewer's case
});
