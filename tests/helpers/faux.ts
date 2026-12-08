/**
 * The scripted faux model every suite drives: one factory that builds a pi-ai `Models` collection around a
 * `fauxProvider()` and hands back the model ref to store in an agent.
 *
 * Why: a durable suite must never touch a network or a real provider, and the 1.8.0 faux factory (a root
 * export; `registerFauxProvider` lives only on the compat entry and is not used) is the seam that keeps a run
 * deterministic — one queued `fauxAssistantMessage` is the model's whole script, so an assertion is about the
 * engine, not the model. Depends on pi-ai's root exports only. Used by: `tests/helpers/harness.ts` (as its
 * default `models`) and every suite that needs an answer, starting with `tests/smoke.test.ts`.
 */
import { createModels, fauxProvider, type FauxResponseStep, type Models } from "@earendil-works/pi-ai";

/** The one model the faux provider registers by default, in the shape an agent stores (`ModelRef`). */
export type FauxModelRef = { readonly provider: "faux"; readonly modelId: "faux-1" };

/** The shared ref, so a suite never re-spells `{ provider: "faux", modelId: "faux-1" }`. */
export const FAUX_MODEL: FauxModelRef = { provider: "faux", modelId: "faux-1" };

/** A scripted model: the `Models` to open a Harness with, its ref, and the handle that scripts later steps. */
export type FauxModel = {
	readonly models: Models;
	readonly model: FauxModelRef;
	readonly faux: ReturnType<typeof fauxProvider>;
};

/**
 * Build a `Models` collection backed by a faux provider, scripted with `steps` and then extended by
 * `faux.setResponses()`/`faux.appendResponses()` as a test needs. An empty script is legal: a suite that only
 * needs a Harness to open never asks the model anything.
 */
export function fauxModel(steps: readonly FauxResponseStep[] = []): FauxModel {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	faux.setResponses([...steps]);
	return { models, model: FAUX_MODEL, faux };
}
