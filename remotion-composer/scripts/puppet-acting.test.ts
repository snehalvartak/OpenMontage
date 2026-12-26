// Run: node --test scripts/puppet-acting.test.ts (node strips the types)
import assert from "node:assert/strict";
import test from "node:test";
import { acting, type PuppetSampleProps } from "../src/puppet/acting.ts";

test("consecutive moves: the active move sets x, a later one does not overwrite it", () => {
  const p = {
    cast: { a: { x: 0, ground: 900, height: 400, facing: 1, phase: 0 } },
    moves: [
      { who: "a", t0: 0, t1: 2, fromX: 0, toX: 100, gait: "slowmo" },
      { who: "a", t0: 3, t1: 5, fromX: 100, toX: 200, gait: "slowmo" },
    ],
    lines: [], beats: [], blinks: {},
  } as unknown as PuppetSampleProps;
  const x = (t: number) => acting("a", t, p).x;
  assert.equal(x(0), 0);
  assert.equal(x(1), 50);
  assert.equal(x(2), 100);
  assert.equal(x(2.5), 100); // between moves
  assert.equal(x(4), 150);
  assert.equal(x(6), 200);
});
