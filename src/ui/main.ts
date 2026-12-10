/**
 * The projection's host wiring: render the committed state once, or keep rendering as durable state changes without
 * polling.
 */
import type { DashboardSource } from "./boundary.ts";
import { renderDashboard } from "./dashboard.ts";

/** Read the committed state once and render it. */
export async function currentDashboard(source: DashboardSource): Promise<string> {
	return renderDashboard(await source.snapshot(), source.verbs);
}

/**
 * Render now, then again after each frame tick until the returned detach is called; a tick mid-render marks dirty and
 * repaints once, and the detach is idempotent.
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
