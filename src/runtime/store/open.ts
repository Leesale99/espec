/**
 * Open the project store: create `.espec/`, open the SQLite harness read-write,
 * or open the same file read-only as a viewer beside the live writer. This is
 * the only file that touches the harness storage adapter and the only caller of
 * `Harness.open`; it also configures the workflow task registry and wires the
 * durable agent runner, which is why it reaches `execution/` and `workflow/job/`.
 * The store barrel exports `openStore` and `openStoreReadOnly` from here.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import {
  SqliteStorage,
  type SqliteDatabase,
  type SqliteExecutor,
  type SqliteValue,
} from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase, openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

import { AGENT_TIMEOUT_MS } from "../../config.ts";
import { ERROR_CODES, EspecError } from "../../domain/errors.ts";
import { createDurableAgentRunner } from "../../execution/agent/index.ts";
import {
  configureWorkflow,
  currentWorkflowConfiguration,
  especTasks,
  type WorkflowConfiguration,
} from "../../workflow/job/index.ts";
import { ESPEC_DIR, STATE_FILE } from "./docs.ts";
import { listHistory, listJobEntries, listPlans, readPlan, readProof } from "./queries.ts";
import type { OpenStoreOptions, ReadStore, Store } from "./types.ts";

/** Open the project store read-write. Creates `.espec/` (and the store) when absent. */
export async function openStore(options: OpenStoreOptions = {}): Promise<Store> {
  const projectDir = resolve(options.projectDir ?? process.cwd());
  const dir = join(projectDir, ESPEC_DIR);
  mkdirSync(dir, { recursive: true });
  return openAt(projectDir, dir, false, options);
}

/**
 * Open the project store as a viewer of the live writer (`Harness.open(...,
 * { readOnly: true })`). Never creates the store, never calls `resume()`.
 */
export async function openStoreReadOnly(options: OpenStoreOptions = {}): Promise<ReadStore> {
  const projectDir = resolve(options.projectDir ?? process.cwd());
  const dir = join(projectDir, ESPEC_DIR);
  const statePath = join(dir, STATE_FILE);

  if (!existsSync(statePath)) {
    throw new EspecError(ERROR_CODES.notFound, `no espec store at ${statePath}`);
  }

  return openAt(projectDir, dir, true, options);
}

async function openAt(
  projectDir: string,
  dir: string,
  readOnly: boolean,
  options: OpenStoreOptions,
): Promise<Store> {
  const statePath = join(dir, STATE_FILE);
  const storage = readOnly
    ? await openReadOnlyStorage(statePath)
    : await openNodeSqliteStorage(statePath);

  const registry = createRegistry();
  registry.install(especTasks);
  if (!readOnly) {
    // pi-durable task definitions and their agents are process-global. Keep the
    // installed workflow when this is another open of the same project, so a
    // test-injected agent or hook is not silently replaced by the default; only
    // a first open (or explicit overrides) configures it. One process can drive
    // only one project's workflow at a time.
    const current = currentWorkflowConfiguration();
    const sameProject = current?.projectDir === projectDir ? current : undefined;
    const next: WorkflowConfiguration = {
      projectDir,
      agents:
        options.agents ??
        sameProject?.agents ??
        createDurableAgentRunner({
          agentTimeoutMs: options.config?.timeouts?.agent ?? AGENT_TIMEOUT_MS,
        }),
      ...(sameProject?.hooks === undefined ? {} : { hooks: sameProject.hooks }),
      ...(options.config === undefined
        ? sameProject?.config === undefined
          ? {}
          : { config: sameProject.config }
        : { config: options.config }),
    };
    if (
      current === undefined ||
      current.projectDir !== projectDir ||
      current.agents !== next.agents ||
      current.hooks !== next.hooks ||
      current.config !== next.config
    ) {
      configureWorkflow(next);
    }
  }

  let harness: Harness;
  try {
    harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry,
        readOnly,
      },
      BACKGROUND_CONTEXT,
    );
  } catch (error) {
    await storage.close(BACKGROUND_CONTEXT).catch(() => undefined);
    throw error;
  }

  let closed = false;
  const store: Store = {
    projectDir,
    dir,
    statePath,
    storage,
    harness,
    resume() {
      harness.resume();
    },
    async listJobs() {
      return (await store.listJobRows()).map((row) => row.job);
    },
    async listJobRows() {
      return (await listJobEntries(harness, storage)).map(({ taskId: _taskId, status: _status, ...row }) => row);
    },
    async listJobEntries() {
      return listJobEntries(harness, storage);
    },
    async listHistory() {
      return listHistory(harness, storage);
    },
    async currentJob() {
      const entries = await listJobEntries(harness, storage);
      return entries.at(-1);
    },
    async getPlan(planId: string) {
      return readPlan(harness, planId);
    },
    async getProof(jobId: string) {
      return readProof(harness, jobId);
    },
    async listPlans() {
      return listPlans(harness, storage);
    },
    async latestPlan() {
      const plans = await listPlans(harness, storage);
      return plans.at(-1);
    },
    async close() {
      if (closed) return;
      // `Session.close()` seals admission and closes storage as well. Mark this
      // facade closed only once that succeeded, so a throwing close can be retried.
      await harness.close(BACKGROUND_CONTEXT);
      closed = true;
    },
  };

  return store;
}

/**
 * Open the viewer connection with SQLite's real `read-only` mode, so it neither
 * configures WAL/synchronous PRAGMAs nor checkpoints on close against the live
 * writer. pi-durable's `SqliteStorage.open()` always runs its schema migration
 * transaction; on an already-migrated store the only write it attempts there is
 * the idempotent `INSERT OR IGNORE INTO durable_schema`, which read-only SQLite
 * refuses. Swallow exactly that no-op during open; a genuinely stale schema still
 * needs its real migration writes and fails loudly instead of pretending to read.
 */
async function openReadOnlyStorage(statePath: string): Promise<SqliteStorage> {
  const database = await openNodeSqliteDatabase(statePath, { mode: "read-only" });
  return SqliteStorage.open(readOnlyOpenFacade(database));
}

function readOnlyOpenFacade(database: SqliteDatabase): SqliteDatabase {
  return new Proxy(database, {
    get(target, property, receiver) {
      if (property === "transaction") {
        return (callback: (transaction: SqliteExecutor) => Promise<unknown>) =>
          target.transaction((transaction) => callback(readOnlyOpenTransaction(transaction)));
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function readOnlyOpenTransaction(transaction: SqliteExecutor): SqliteExecutor {
  return new Proxy(transaction, {
    get(target, property, receiver) {
      if (property === "run") {
        return (sql: string, ...params: SqliteValue[]) =>
          isIdempotentSchemaInsert(sql) ? Promise.resolve() : target.run(sql, ...params);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The one migration write that is a no-op once the writer created the schema. */
function isIdempotentSchemaInsert(sql: string): boolean {
  return /^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+durable_schema\b/i.test(sql);
}
