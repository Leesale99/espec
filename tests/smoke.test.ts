/**
 * The durable smoke test: a session opens on memory storage, one scripted answer settles the input `done`, and
 * nothing is left live when the Harness closes.
 *
 * Why: every later phase stands on exactly these 1.8.0 surfaces — `Harness.open` over `MemoryStorage`, a root
 * conversation with a model ref, a host submission that a background generation run answers, and a clean
 * close. If this is red, no phase above it is measurable; if it is green, the harness, the faux model, and the
 * task graph are the ones the rest of the plan builds against. The assertions read committed state (the answer
 * entry, the task graph, `inspect`), never elapsed time.
 *
 * Depends on: `tests/helpers/harness.ts` (`openMemory`), `tests/helpers/faux.ts` (`fauxModel`, `FAUX_MODEL`),
 * and the installed pi-durable/pi-ai/chord surfaces. Node runs this file directly (`node --test`).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { contentText, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createRegistry, type TaskGraph } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { openMemory } from "./helpers/harness.ts";

const INPUT = "one line in";
const ANSWER = "one line out";

test("a root conversation answers a submitted input and the session closes clean", async () => {
	const scripted = fauxModel([fauxAssistantMessage(ANSWER)]);
	const { harness, close } = await openMemory({ registry: createRegistry(), models: scripted.models });

	// Observation is attached before any write, so the last graph seen is the graph at close.
	let live: TaskGraph = { tasks: {} };
	const observation = await harness.observeTaskGraph(
		{
			advance(call) {
				if (call.kind === "value") live = call.value;
			},
			end() {},
		},
		BACKGROUND_CONTEXT,
	);

	try {
		const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
		const submission = await root.submit({ type: "input", content: INPUT }, BACKGROUND_CONTEXT);
		const record = await submission.wait(BACKGROUND_CONTEXT);

		assert.equal(record.status, "done", "the scripted answer should settle the input as done");
		if (record.status !== "done") return;
		assert.equal(record.conversationId, root.id, "the submission settled in the root conversation");

		// The answer entry is what the model said: exactly the scripted line, not a summary of it.
		const view = await root.context(BACKGROUND_CONTEXT);
		const answer = view.entries.find((entry) => entry.id === record.answer);
		assert.ok(answer !== undefined, "the settled record's answer entry is in the transcript");
		assert.equal(answer.kind, "pi.assistant", "the answer is an assistant entry");
		const text = (answer.model ?? []).map((message) => contentText(message.content)).join("");
		assert.equal(text, ANSWER, "the transcript holds exactly the scripted answer");

		// Nothing is live once the run is done, and closing changes nothing: no task, no submission.
		await harness.waitForIdle(BACKGROUND_CONTEXT);
		assert.deepEqual(live.tasks, {}, "no live task remains after the submission settled");
		const inspection = await harness.inspect(BACKGROUND_CONTEXT);
		assert.deepEqual(inspection.tasks, [], "inspect lists no live task");
		assert.deepEqual(inspection.submissions, [], "inspect lists no unsettled submission");

		await close();

		assert.deepEqual(live.tasks, {}, "no live task remains after close");
		assert.deepEqual(await harness.closed, { kind: "closed" }, "the session closed, it did not fail");
	} finally {
		observation.detach();
	}
});
