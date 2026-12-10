/**
 * The live harness-settings holder — one mutable value a host tunes mid-session, read at every engine use.
 *
 * What: `createLiveSettings(initial?)` returns `{ current, update(next) }`. `current` is a getter returning the
 * current `HarnessSettings`; `update(next)` shallow-merges a partial into it.
 * Why: `Harness.open` accepts settings as a value or as a getter and reads them at each use, so handing it
 * `() => holder.current` is what lets retry, compaction, progress, and `restartLimit` change without a reopen — the
 * operational need being a flaky long run whose restart limit must be tuned while it is running. The holder is part of
 * the returned machine (`machine.settings.update(...)`), the same object whose getter went to the engine.
 * Depends on: pi-durable's `HarnessSettings` type only. Consumers: `composition/main.ts` (creates or accepts one and
 * passes its getter to `Harness.open`), and hosts that tune a running machine.
 */
import type { HarnessSettings } from "@earendil-works/pi-durable";

/** The live settings holder: a getter the engine reads and the host's one mutator. */
export type LiveSettings = {
	/** The settings as they are right now; read by the engine at each use, never copied. */
	readonly current: HarnessSettings;
	/** Shallow-merge `next` over the current settings, in place. */
	update(next: Partial<HarnessSettings>): void;
};

/** Build a holder over `initial` (empty by default), so an unconfigured session still has one live value. */
export function createLiveSettings(initial: Partial<HarnessSettings> = {}): LiveSettings {
	let settings: HarnessSettings = { ...initial };
	return {
		get current(): HarnessSettings {
			return settings;
		},
		update(next: Partial<HarnessSettings>): void {
			settings = { ...settings, ...next };
		},
	};
}
