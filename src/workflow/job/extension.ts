/**
 * The one pi-durable extension this package installs (`MVP.md` §1). It must be
 * registered before the harness opens so resumed job and stage tasks can run.
 */
import { defineExtension, type Extension } from "@earendil-works/pi-durable";

import { AgentTask } from "../../execution/agent/index.ts";
import { GreenStageTask } from "./stages/green.ts";
import { RedStageTask } from "./stages/red.ts";
import { JobTask } from "./task.ts";

/** The generic durable agent task kind (MVP.md §2); the lifecycle never scans it. */
export const AGENT_TASK_KIND = "espec.agent";

/** Install before the harness opens so resumed job/stage tasks can run. */
export const especTasks: Extension = defineExtension({
  name: "espec",
  tasks: [JobTask, RedStageTask, GreenStageTask, AgentTask],
});
