/**
 * The projection's host wiring: render the committed state once, or keep rendering as durable state changes.
 *
 * What: `currentDashboard(source)` reads one snapshot and renders it; `followDashboard(source, render)` renders now and
 * again after every frame tick, and returns the detach that stops following and releases every observation the source
 * holds.
 * Why: a CLI or TUI needs exactly two calls — "draw now" and "draw again when something committed" — and neither may know
 * how the machine is opened. `followDashboard` is what makes an `amendPlan` visible without polling: the source ticks on
 * the commit that rewrote the plan, the frame re-reads it, and the amended summary is what renders next (R-8.4). Renders
 * are serialized so a burst of commits cannot interleave snapshots, and a read that fails while the session closes is
 * dropped rather than thrown into the host's event loop.
 * Depends on: `boundary.ts` (the source type) and `dashboard.ts` (the pure renderer). Consumers: the `index.ts` barrel and
 * the ui suite; a terminal client is an adapter over these two calls.
 */
import type { DashboardSource } from "./boundary.ts";
import { renderDashboard } from "./dashboard.ts";

/** Read the committed state once and render it. */
export async function currentDashboard(source: DashboardSource): Promise<string> {
	return renderDashboard(await source.snapshot(), source.verbs);
}

/**
 * Render now, then again after each frame tick until the returned detach is called.
 *
 * A tick that lands mid-render marks the view dirty and repaints once after the running render settles, so a burst of
 * commits folds into one further paint instead of a queue of stale ones. The detach is idempotent and also unsubscribes
 * the source's observations, so nothing keeps ticking after a host stops following.
 */
export function followDashboard(source: DashboardSource, render: (text: string) => void): () => void {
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
					if (active) render(renderDashboard(snapshot, source.verbs));
				},
				// A snapshot read can only fail while the session is closing; the next tick or the host's close decides.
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
