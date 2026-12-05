/**
 * The open app (MVP.md §9, §11): load config → take the writer lock → open the
 * store read-write → resume → run the dashboard in the alternate screen. The
 * lock is released and the UI is stopped in `finally` on every exit path.
 *
 * Phase 1 has no plan view yet: the editor submit hook acknowledges only. The
 * bell slot is wired to the dashboard's debounced attention transition.
 */
import { resolve } from "node:path";

import {
  Editor,
  Key,
  matchesKey,
  ProcessTerminal,
  TuiAltScreen,
  type EditorTheme,
  type TUI,
} from "@earendil-works/pi-tui";

import { CONFIG_FILE, loadConfig, type EspecConfig } from "../config.ts";
import { acquireLock, type StoreLock } from "../runtime/lock.ts";
import { openStore, type Store } from "../runtime/store.ts";
import { DashboardView } from "./views/dashboard.ts";

const REFRESH_MS = 1_000;

/** No colours in Phase 1; the themes are structural and can be replaced with a palette later. */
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
}

export interface RunAppOptions {
  /** Project root containing `espec.json` and `.espec/`; defaults to the process cwd. */
  readonly projectDir?: string;
  /** Override the config path; defaults to `<projectDir>/espec.json`. */
  readonly configPath?: string;
  /** Staleness window for the writer lock. */
  readonly staleMs?: number;
  /**
   * Runs while the lock and store are open. The default is the TUI dashboard;
   * tests use this hook to exercise teardown without a terminal.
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
    const session: AppSession = { projectDir, config, store, lock };
    await (options.run ?? runDashboard)(session);
  } finally {
    try {
      await store?.close();
    } finally {
      await lock.release();
    }
  }
}

/** The Phase 1 screen: dashboard as the main view plus the host-owned editor. */
export async function runDashboard(session: AppSession): Promise<void> {
  const terminal = new ProcessTerminal();
  const tui: TUI = new TuiAltScreen(terminal);
  const dashboard = new DashboardView({
    initialRows: await session.store.listJobRows(),
    bell: () => terminal.write("\u0007"),
    title: `espec · ${session.config.branch} · dashboard`,
  });

  const editor = new Editor(tui, EDITOR_THEME);
  editor.onSubmit = (text: string) => {
    // Phase 2 replaces this with the plan view. Nothing is submitted to a model here.
    dashboard.setNotice(
      text.trim().length === 0
        ? "plan view: not available until Phase 2"
        : `plan view: not available until Phase 2 (ignored: ${text.trim()})`,
    );
    tui.requestRender();
  };

  tui.addChild(dashboard);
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

    const refresh = async (): Promise<void> => {
      dashboard.setRows(await session.store.listJobRows());
      tui.requestRender();
    };

    timer = setInterval(() => {
      void refresh().catch((error: unknown) => {
        dashboard.setNotice(`refresh failed: ${error instanceof Error ? error.message : String(error)}`);
        tui.requestRender();
      });
    }, REFRESH_MS);

    removeInputListener = tui.addInputListener((data) => {
      if (matchesKey(data, Key.ctrl("c")) || matchesKey(data, Key.ctrl("d"))) {
        finish();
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
