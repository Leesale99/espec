/**
 * The test clock: one mutable epoch-milliseconds value a suite reads and moves by hand.
 *
 * Why: the engine's clock (receipt timestamps, and any engine-owned sleep deadline) and a test's receipt timestamps
 * must agree, so the same instance is passed as `HarnessOptions.now` and read wherever a test stamps or compares a
 * time. A hard-coded `Date.now` would make a bounded wait unwritable and a receipt unassertable. `now()` is a bound
 * closure, not a method: pass `clock.now` straight into `HarnessOptions.now` without losing `this`. Depends on
 * nothing. Used by: `tests/helpers/harness.ts` callers and every phase suite that stamps or compares a receipt time.
 */
export type Clock = {
	/** The current epoch-ms value. */
	now(): number;
	/** Move forward by `ms` and return the new value. */
	advance(ms: number): number;
	/** Set an absolute epoch-ms value and return it. */
	at(ms: number): number;
};

/** A clock starting at `start` (epoch ms). */
export function createClock(start: number): Clock {
	let current = start;
	return {
		now: () => current,
		advance: (ms) => {
			current += ms;
			return current;
		},
		at: (ms) => {
			current = ms;
			return current;
		},
	};
}
