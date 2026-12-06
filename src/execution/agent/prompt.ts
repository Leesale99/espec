/**
 * Prompt assembly: read a configured prompt file and render the RED, GREEN, and
 * plan prompts for one turn. Prompt files are config and contained by the
 * project, so a path that escapes the root (lexically or through a symlink) is
 * `CONFIG_INVALID`. Knows plan contents, not phases, jobs, or Git. The plan view
 * and the workflow's RED/GREEN steps call it through the module barrel.
 */
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { ERROR_CODES, EspecError } from "../../domain/errors.ts";

export interface PromptContext {
  readonly planId: string;
  readonly rev: number;
  readonly goal: string;
  readonly body: string;
  readonly baselineOid: string;
  readonly specPaths: readonly string[];
}

/** Read a configured prompt file, relative to the project root and contained by it. */
export function loadPrompt(projectDir: string, path: string): string {
  const full = containedPromptPath(projectDir, path);
  try {
    return readFileSync(full, "utf8");
  } catch (error) {
    throw new EspecError(
      ERROR_CODES.configInvalid,
      `cannot read prompt ${full}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

/**
 * Resolve a config-supplied prompt path and refuse one that leaves the project.
 * The lexical check covers `..` and absolute paths; the realpath check covers a
 * symlink inside the project that points outside it. Either way the violation is
 * `CONFIG_INVALID`, because a prompt is config, not a traversal vector.
 */
function containedPromptPath(projectDir: string, path: string): string {
  const root = resolve(projectDir);
  const full = resolve(root, path);
  if (escapes(root, full)) {
    throw new EspecError(
      ERROR_CODES.configInvalid,
      `prompt ${JSON.stringify(path)} escapes the project directory ${root}`,
    );
  }

  const realRoot = canonical(root) ?? root;
  const realFull = canonical(full);
  if (realFull !== undefined && escapes(realRoot, realFull)) {
    throw new EspecError(
      ERROR_CODES.configInvalid,
      `prompt ${JSON.stringify(path)} resolves to ${realFull}, outside the project directory ${realRoot}`,
    );
  }
  return full;
}

/** True when `target` is `root` or below it; `root` must already be absolute. */
function escapes(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function canonical(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    // A missing path is readFileSync's error to report, with the path in it.
    return undefined;
  }
}

/** Replace `{{name}}` placeholders; unknown placeholders are left untouched. */
export function renderPrompt(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name: string) => values[name] ?? match);
}

function promptValues(context: PromptContext, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return {
    planId: context.planId,
    rev: String(context.rev),
    goal: context.goal,
    body: context.body,
    baselineOid: context.baselineOid,
    specPaths: context.specPaths.join(", "),
    ...extra,
  };
}

export function buildRedPrompt(template: string, context: PromptContext, stageDir?: string): string {
  return renderPrompt(template, promptValues(context, stageDir === undefined ? {} : { stageDir }));
}

/** The GREEN template renders from the same values; the stage holds no spec files. */
export function buildGreenPrompt(template: string, context: PromptContext, stageDir?: string): string {
  return renderPrompt(template, promptValues(context, stageDir === undefined ? {} : { stageDir }));
}

export interface PlanPromptTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** Render the plan template with the transcript so far and the new operator message. */
export function buildPlanPrompt(
  template: string,
  turns: readonly PlanPromptTurn[],
  message: string,
): string {
  const transcript =
    turns.length === 0 ? "(no earlier turns)" : turns.map((turn) => `${turn.role}: ${turn.text}`).join("\n\n");
  return renderPrompt(template, { transcript, message });
}
