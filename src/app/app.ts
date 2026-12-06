/**
 * The open app (MVP.md §6, §9, §11): load config → take the writer lock → open
 * the store read-write → resume → run the plan view as the main screen, with the
 * dashboard one key away. The lock is released and the UI is stopped in `finally`
 * on every exit path.
 *
 * The editor's submit callback is the only path text reaches a model. Host
 * commands go through `commands.ts` and return before any model submit; plain
 * text in the plan view is the one conversation turn that calls the agent seam.
 */
import { resolve } from "node:path";

import {
  Container,
  Editor,
  Key,
  matchesKey,
  ProcessTerminal,
  TuiAltScreen,
  type EditorTheme,
  type TUI,
} from "@earendil-works/pi-tui";

import { CONFIG_FILE, loadConfig, type EspecConfig } from "../config.ts";
import {
  buildPlanPrompt,
  createConversationAgent,
  loadPrompt,
  parseModel,
  type AgentRunner,
  type ConversationAgent,
} from "../execution/agent.ts";
import { acquireLock, type StoreLock } from "../runtime/lock.ts";
import { openStore, type Store } from "../runtime/store.ts";
import {
  describeError,
  dispatchCommand,
  routeEditorText,
  type CommandRuntime,
  type HostCommand,
} from "./commands.ts";
import { DashboardView } from "./views/dashboard.ts";
import { PlanView, planGate, type PlanTurn } from "./views/plan.ts";

const REFRESH_MS = 1_000;

/** No colours in Phase 2; the themes are structural and can be replaced with a palette later. */
const EDITOR_THEME: EditorTheme = {
  borderColor: (text) => text,
  selectList: {
    selectedPrefix: (text) => text,
    selectedText: (text) => text,
    description: (text) => text,
    scrollInfo: (text) => text,
    noMatch: (text) => text,
  },
};

export interface AppSession {
  readonly projectDir: string;
  readonly config: EspecConfig;
  readonly store: Store;
  readonly lock: StoreLock;
  /** Injected stage runner; undefined uses the workflow's configured default. */
  readonly agents?: AgentRunner;
  /** Injected plan-conversation runner; undefined uses the durable root conversation. */
  readonly planResponder?: ConversationAgent;
  readonly newPlanId?: () => string;
  readonly now?: () => Date;
}

export interface RunAppOptions {
  /** Project root containing `espec.json` and `.espec/`; defaults to the process cwd. */
  readonly projectDir?: string;
  /** Override the config path; defaults to `<projectDir>/espec.json`. */
  readonly configPath?: string;
  /** Staleness window for the writer lock. */
  readonly staleMs?: number;
  /** Fake stage agents for tests; production uses the default durable runner. */
  readonly agents?: AgentRunner;
  /** Fake plan conversation for tests; production uses the durable root conversation. */
  readonly planResponder?: ConversationAgent;
  /** Deterministic plan ids for tests; production uses `plan-<uuid>`. */
  readonly newPlanId?: () => string;
  /** Deterministic clock for tests; production uses `Date`. */
  readonly now?: () => Date;
  /**
   * Runs while the lock and store are open. The default is the TUI; tests use
   * this hook to exercise teardown and the command workflow without a terminal.
   */
  readonly run?: (session: AppSession) => Promise<void>;
}

/**
 * Boot the app and run until the operator quits. Whatever the runner does —
 * return, throw an `EspecError`, or fail to open the store — the lock is released
 * before this promise settles.
 */
export async function runApp(options: RunAppOptions = {}): Promise<void> {
  const projectDir = resolve(options.projectDir ?? process.cwd());
  const config = loadConfig(options.configPath ?? resolve(projectDir, CONFIG_FILE));
  const lock = await acquireLock({ projectDir, staleMs: options.staleMs });

  let store: Store | undefined;
  try {
    store = await openStore({ projectDir });
    store.resume();
    const session: AppSession = {
      projectDir,
      config,
      store,
      lock,
      ...(options.agents === undefined ? {} : { agents: options.agents }),
      ...(options.planResponder === undefined ? {} : { planResponder: options.planResponder }),
      ...(options.newPlanId === undefined ? {} : { newPlanId: options.newPlanId }),
      ...(options.now === undefined ? {} : { now: options.now }),
    };
    await (options.run ?? runDashboard)(session);
  } finally {
    try {
      await store?.close();
    } finally {
      await lock.release();
    }
  }
}

/** Main screen choosing: `ctrl+t` toggles the plan view and the dashboard. */
export async function runDashboard(session: AppSession): Promise<void> {
  const terminal = new ProcessTerminal();
  const tui: TUI = new TuiAltScreen(terminal);

  const [rows, plans, entries, history] = await Promise.all([
    session.store.listJobRows(),
    session.store.listPlans(),
    session.store.listJobEntries(),
    session.store.listHistory(),
  ]);
  const current = entries.at(-1);
  const planView = new PlanView({
    initialPlan: current?.plan ?? plans.at(-1),
    initialGate: planGate(current?.job, session.config.specPaths),
    title: `espec · ${session.config.branch} · plan (ctrl+t dashboard)`,
  });
  const dashboard = new DashboardView({
    initialRows: rows,
    initialHistory: history,
    bell: () => terminal.write("\u0007"),
    title: `espec · ${session.config.branch} · dashboard (ctrl+t plan)`,
  });

  const turns: PlanTurn[] = [];
  const respond = session.planResponder ?? createConversationAgent(session.store.harness);

  const commandRuntime = (): CommandRuntime => ({
    projectDir: session.projectDir,
    store: session.store,
    config: session.config,
    ...(session.agents === undefined ? {} : { agents: session.agents }),
    turns: turns.slice(),
    ...(session.newPlanId === undefined ? {} : { newPlanId: session.newPlanId }),
    ...(session.now === undefined ? {} : { now: session.now }),
  });

  const submitPlan = async (text: string): Promise<string> => {
    const prior = turns.slice();
    turns.push({ role: "user", text });
    planView.setTurns(turns);
    planView.setNotice("planning…");
    tui.requestRender();

    const template = loadPrompt(session.projectDir, session.config.prompts.plan);
    const prompt = buildPlanPrompt(template, prior, text);
    const result = await respond({
      prompt,
      cwd: session.projectDir,
      model: parseModel(session.config.model),
    });

    turns.push({ role: "assistant", text: result.output });
    planView.setTurns(turns);
    planView.setNotice(undefined);
    tui.requestRender();
    return result.output;
  };

  const refresh = async (): Promise<void> => {
    const [nextRows, nextEntries, nextPlans, nextHistory] = await Promise.all([
      session.store.listJobRows(),
      session.store.listJobEntries(),
      session.store.listPlans(),
      session.store.listHistory(),
    ]);
    dashboard.setRows(nextRows);
    dashboard.setHistory(nextHistory);
    const live = nextEntries.at(-1);
    planView.setPlan(live?.plan ?? nextPlans.at(-1));
    planView.setGate(planGate(live?.job, session.config.specPaths));
    tui.requestRender();
  };

  const handleSubmit = async (text: string): Promise<void> => {
    try {
      const route = await routeEditorText(text, {
        dispatch: (command: HostCommand) => dispatchCommand(command, commandRuntime()),
        submitPlan,
      });

      if (route.kind === "empty") {
        planView.setNotice("type a plan message or /command");
        tui.requestRender();
        return;
      }
      if (route.kind === "command") {
        planView.setNotice(route.result.notice);
        if (route.result.plan !== undefined) planView.setPlan(route.result.plan);
        await refresh();
      }
    } catch (error) {
      planView.setNotice(`error: ${describeError(error)}`);
      tui.requestRender();
    }
  };

  const editor = new Editor(tui, EDITOR_THEME);
  editor.onSubmit = (text: string) => {
    // Never await here: the TUI callback is synchronous, and commands must not block input.
    void handleSubmit(text);
  };

  const viewHost = new Container();
  let mainView: "plan" | "dashboard" = "plan";
  viewHost.addChild(planView);

  const toggleView = (): void => {
    mainView = mainView === "plan" ? "dashboard" : "plan";
    viewHost.clear();
    viewHost.addChild(mainView === "plan" ? planView : dashboard);
    tui.requestRender();
  };

  tui.addChild(viewHost);
  tui.addChild(editor);
  tui.setFocus(editor);

  await new Promise<void>((resolveRun) => {
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    let removeInputListener: (() => void) | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) clearInterval(timer);
      removeInputListener?.();
      try {
        tui.stop();
      } catch {
        // The terminal may already be gone; the app still has to release its lock.
      }
    };

    const finish = (): void => {
      if (finished) return;
      finished = true;
      try {
        cleanup();
      } finally {
        resolveRun();
      }
    };

    timer = setInterval(() => {
      void refresh().catch((error: unknown) => {
        const notice = `refresh failed: ${describeError(error)}`;
        dashboard.setNotice(notice);
        planView.setNotice(notice);
        tui.requestRender();
      });
    }, REFRESH_MS);

    removeInputListener = tui.addInputListener((data) => {
      if (matchesKey(data, Key.ctrl("c")) || matchesKey(data, Key.ctrl("d"))) {
        finish();
        return { consume: true };
      }
      if (matchesKey(data, Key.ctrl("t"))) {
        toggleView();
        return { consume: true };
      }
      return undefined;
    });

    try {
      tui.start();
    } catch (error) {
      cleanup();
      throw error;
    }
  });
}
