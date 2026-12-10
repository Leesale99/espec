/**
 * The live harness-settings holder — one mutable value a host tunes mid-session, handed to `Harness.open` as a getter
 * so retry budgets and limits change without a reopen.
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
