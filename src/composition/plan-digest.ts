/** The plan digest — sha-256 over canonical JSON of plan content, the one hasher in the tree: every `GateDecision`
 * carries the digest of the plan read in its commit, so a decision always names the bytes it decided about (Z3). */
import { createHash } from "node:crypto";
import type { PlanContent } from "../state/index.ts";

/**
 * The canonical JSON of a plan value: keys sorted, arrays in order, no whitespace, `undefined` dropped exactly as
 * `JSON.stringify` drops it.
 */
function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const members = Object.entries(value as Record<string, unknown>)
		.filter(([, member]) => member !== undefined)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
	return `{${members.map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`).join(",")}}`;
}

/** The sha-256 hex digest of one plan's content, in the canonical form defined above. */
export function planDigest(content: PlanContent): string {
	return createHash("sha256").update(canonicalJson(content)).digest("hex");
}
