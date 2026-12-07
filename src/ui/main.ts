/**
 * The dashboard's host wiring: pull one render, or follow the source's watch ticks and re-render.
 *
 * Why: a CLI or TUI needs exactly two calls — "draw now" and "draw again when durable state changes" — and neither
 * may know how the machine is opened. This file is the whole integration surface a future `pi-tui` app would use;
 * it builds no terminal UI itself, and it holds no verb, only the read-only `DashboardSource`.
 *
 * Depends on: `boundary.ts` (the source type) and `dashboard.ts` (the pure renderer). Consumers: the `index.ts`
 * barrel, and later the CLI/TUI entrypoint.
 */
import type { DashboardSource } from "./boundary.ts";
import { renderDashboard } from "./dashboard.ts";

/** Read the committed state once and render it. */
export async function currentDashboard(source: DashboardSource): Promise<string> {
  const snapshot = await source.snapshot();
  return renderDashboard(snapshot, source.verbs);
}

/**
 * Render now, then again after each watch tick until the returned detach is called. Renders are serialized: a tick
 * that lands mid-render marks the view dirty and repaints once, so a burst of commits cannot interleave snapshots.
 * A read that fails while the session is closing is dropped rather than thrown into the host's event loop.
 */
export function followDashboard(source: DashboardSource, onRender: (text: string) => void): () => void {
  let active = true;
  let painting = false;
  let dirty = false;

  const paint = (): void => {
    if (!active) return;
    if (painting) {
      dirty = true;
      return;
    }
    painting = true;
    void source
      .snapshot()
      .then(
        (snapshot) => {
          if (active) onRender(renderDashboard(snapshot, source.verbs));
        },
        () => undefined,
      )
      .finally(() => {
        painting = false;
        if (dirty && active) {
          dirty = false;
          paint();
        }
      });
  };

  const detach = source.subscribe(paint);
  paint();
  return () => {
    active = false;
    detach();
  };
}
