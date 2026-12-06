/**
 * Small shared helpers for the agent module: it is internal plumbing, not part
 * of the public surface, and nothing outside `execution/agent/` imports it (the
 * barrel in `index.ts` deliberately does not re-export it).
 */
import type { EntryRecord } from "@earendil-works/pi-durable";

/** The assistant text of a transcript entry; an agent answer is its text blocks. */
export function assistantText(entry: EntryRecord | undefined): string {
  if (entry?.model === undefined) return "";
  const parts: string[] = [];
  for (const message of entry.model) {
    if (message.role !== "assistant") continue;
    for (const content of message.content) {
      if (content.type === "text") parts.push(content.text);
    }
  }
  return parts.join("\n").trim();
}

/**
 * Reject with a one-line error once `timeoutMs` elapses, leaving the underlying
 * wait to its own lifecycle (the invocation's signal still ends it). A model turn
 * that never settles therefore fails the stage instead of parking the job.
 */
export function withDeadline<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolveWork, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolveWork(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Collapse whitespace so every failure reason this module raises is one line. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
