/**
 * Live harness settings: one holder the Harness reads through a getter at every use.
 *
 * Why: run policy belongs to the host process and is never stored in a conversation, so changing it must take
 * effect without reopening a Harness. The holder is deliberately empty of policy: this change adds no retry,
 * compaction, or steering values the engine does not require, only the live-getter seam a later change fills.
 *
 * Depends on: pi-durable's `HarnessSettings` type only. Consumer: `main.ts`, which passes `current` to
 * `Harness.open`.
 */
import type { HarnessSettings } from "@earendil-works/pi-durable";

/** A settings value read at each use, with a setter for the owning host. */
export type LiveSettings = {
  /** The getter handed to `Harness.open`; returns the current value. */
  readonly current: () => HarnessSettings;
  update(next: HarnessSettings): void;
};

/** Hold `initial` (empty by default) as the current settings. */
export function createLiveSettings(initial: HarnessSettings = {}): LiveSettings {
  let value = initial;
  return {
    current: () => value,
    update: (next) => {
      value = next;
    },
  };
}
