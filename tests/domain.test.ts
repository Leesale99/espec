import assert from "node:assert/strict";
import { test } from "node:test";

import { PHASES, isTerminal, needsHuman } from "../src/domain/phase.ts";

const ATTENTION = ["awaiting_spec", "proved", "needs_human"];
const TERMINAL = ["done", "aborted"];

test("attention set is exactly awaiting_spec, needs_human, proved", () => {
  assert.deepEqual(
    PHASES.filter((phase) => needsHuman(phase)),
    ATTENTION,
  );
});

test("terminal set is exactly done and aborted", () => {
  assert.deepEqual(
    PHASES.filter((phase) => isTerminal(phase)),
    TERMINAL,
  );
});

test("both predicates are pure functions of the phase", () => {
  for (const phase of PHASES) {
    assert.equal(typeof needsHuman(phase), "boolean");
    assert.equal(typeof isTerminal(phase), "boolean");
    assert.equal(needsHuman(phase), needsHuman(phase));
    assert.equal(isTerminal(phase), isTerminal(phase));
  }
  assert.deepEqual(PHASES, [
    "red",
    "awaiting_spec",
    "green",
    "proving",
    "proved",
    "done",
    "needs_human",
    "aborted",
  ]);
});
