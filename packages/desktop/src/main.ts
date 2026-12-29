import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, shell, Tray } from "electron";
import type { CloudServiceManager, CloudServiceMode, CloudSyncManager } from "@vector/server";
import {
  APP_BG_COLOR,
  buildInitialUrl,
  clampWindowState,
  extractDocArgs,
  resolveDesktopPort,
  type WindowState,
} from "./helpers";
import { buildMacMenuTemplate, sanitizeNativeMenuSpecs, type NativeMenuActionPayload } from "./menu";

const tStart = performance.now();
const benchmark = process.env.VECTOR_BENCHMARK === "1";
const benchLog = (stage: string) => {
  if (benchmark) process.stderr.write(`[vector-bench] ${stage}: ${(performance.now() - tStart).toFixed(1)}ms\n`);
};

app.setName("Vector");
if (process.platform === "linux") {
  // Prefer native Wayland on Hyprland/Omarchy while keeping X11 fallback.
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("class", "Vector");
  // Wayland Ozone + Vulkan logs an error on some Linux GPUs and slows first paint; GL/ANGLE works cleanly.
  app.commandLine.appendSwitch("disable-features", "Vulkan");
}

// Single-instance lock: opening Vector again or double-clicking a .vct focuses the existing window.
const gotLock = process.env.VECTOR_ALLOW_MULTI_INSTANCE === "1" ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const isPackaged = app.isPackaged;
const runtimeRoot = isPackaged ? process.resourcesPath : repoRoot;

function resolveServerEntry(): string {
  const candidates = isPackaged
    ? [join(process.resourcesPath, "server", "dist", "index.mjs")]
    : [
        join(repoRoot, "packages", "server", "dist", "index.mjs"),
        join(process.resourcesPath ?? repoRoot, "server", "dist", "index.mjs"),
      ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0]!;
}

function resolveEditorDir(): string {
  if (process.env.VECTOR_EDITOR_DIR && existsSync(join(process.env.VECTOR_EDITOR_DIR, "index.html"))) {
    return resolve(process.env.VECTOR_EDITOR_DIR);
  }
  const candidates = isPackaged
    ? [join(process.resourcesPath, "editor")]
    : [
        join(repoRoot, "packages", "editor", "dist"),
        join(process.resourcesPath ?? repoRoot, "editor"),
      ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) return dir;
  }
  return candidates[0]!;
}

function resolveAppIcon(): string | undefined {
  const candidates = isPackaged
    ? [join(process.resourcesPath, "icon.png")]
    : [
        join(repoRoot, "packages", "editor", "public", "icon-512.png"),
        join(repoRoot, "packages", "editor", "public", "icon-192.png"),
        join(process.resourcesPath ?? repoRoot, "icon.png"),
      ];
  return candidates.find((p) => existsSync(p));
}

function resolveTrayIcon(): string | undefined {
  const candidates = isPackaged
    ? [join(process.resourcesPath, "tray-icon.png"), join(process.resourcesPath, "icon.png")]
    : [
        join(repoRoot, "packages", "editor", "public", "icon-192.png"),
        join(repoRoot, "packages", "editor", "public", "favicon-32.png"),
        join(process.resourcesPath ?? repoRoot, "icon.png"),
      ];
  return candidates.find((p) => existsSync(p));
}

type DesktopSettings = {
  keepInTrayOnClose: boolean;
};

function desktopSettingsPath(): string {
  return join(app.getPath("userData"), "desktop-settings.json");
}

function loadDesktopSettings(): DesktopSettings {
  try {
    const raw = JSON.parse(readFileSync(desktopSettingsPath(), "utf8")) as Partial<DesktopSettings>;
    return { keepInTrayOnClose: raw.keepInTrayOnClose === true };
  } catch {
    return { keepInTrayOnClose: false };
  }
}

function saveDesktopSettings(next: DesktopSettings): void {
  try {
    const file = desktopSettingsPath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next, null, 2) + "\n", "utf8");
  } catch {
    // non-fatal
  }
}

type ServerModule = typeof import("@vector/server");

type BootedServer = {
  url: string;
  port: number;
  cloudSync: CloudSyncManager;
  cloudService: CloudServiceManager;
  shutdown(): Promise<void>;
};

async function startEmbeddedServer(): Promise<BootedServer> {
  if (isPackaged) {
    process.env.VECTOR_PROJECT_DIR ??= process.resourcesPath;
    process.env.VECTOR_SERVER_ASSETS_DIR ??= join(process.resourcesPath, "server", "assets");
    process.env.VECTOR_PTY_HELPER ??= join(process.resourcesPath, "server", "dist", "pty-helper.py");
  }
  const distUrl = pathToFileURL(resolveServerEntry()).href;
  const serverMod = (await import(distUrl)) as ServerModule;
  benchLog("server-module-imported");

  const systemFonts = serverMod.SystemFonts.createDeferred({
    onWarn: (msg) => process.stderr.write(`aviso: ${msg}\n`),
  });
  const workspace = new serverMod.Workspace({ systemFonts });
  const effectPresets = new serverMod.EffectPresetStore();
  const cloudSync = new serverMod.CloudSyncManager({ systemFonts, effectPresets });
  const cloudService = new serverMod.CloudServiceManager({ projectDir: runtimeRoot });
  const editorDir = resolveEditorDir();
  const hubFile = serverMod.hubDiscoveryPath();
  const preferredPort = resolveDesktopPort();

  const listen = (port: number) =>
    serverMod.startServer({
      port,
      host: "127.0.0.1",
      workspace,
      cloudSync,
      cloudService,
      effectPresets,
      hubFile,
      ...(existsSync(join(editorDir, "index.html")) ? { editorDir } : {}),
    });

  let server: Awaited<ReturnType<ServerModule["startServer"]>>;
  try {
    server = await listen(preferredPort);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE" && preferredPort !== 0) {
      server = await listen(0);
    } else {
      throw e;
    }
  }

  cloudSync.start();
  // Start local Vector Cloud child only if user chose "app" mode (non-blocking).
  void cloudService.startForApp();
  await serverMod.writeHubDiscovery(server.port, { file: hubFile }).catch(() => undefined);
  benchLog(`server-listening(${server.url})`);

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = () =>
    (shutdownPromise ??= (async () => {
      cloudSync.stop();
      await cloudService.dispose().catch(() => undefined);
      await server.close().catch(() => undefined);
      await serverMod.removeHubDiscovery({ file: hubFile }).catch(() => undefined);
    })());

  return { url: server.url, port: server.port, cloudSync, cloudService, shutdown };
}

// Kick off server startup immediately in parallel with Electron/Chromium initialization.
const serverPromise = startEmbeddedServer();

const pendingFiles: string[] = extractDocArgs(process.argv.slice(1));
let mainWindow: BrowserWindow | null = null;
let bootedServer: BootedServer | null = null;
let tray: Tray | null = null;
let trayTimer: NodeJS.Timeout | null = null;
let rendererReady = false;
let forceQuit = false;
let desktopSettings: DesktopSettings = { keepInTrayOnClose: false };

function dispatchPendingFiles(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !rendererReady) return;
  while (pendingFiles.length > 0) {
    const file = pendingFiles.shift()!;
    mainWindow.webContents.send("vector:open-file", file);
  }
}

function enqueueFiles(files: readonly string[]): void {
  for (const f of files) {
    if (!pendingFiles.includes(f)) pendingFiles.push(f);
  }
  dispatchPendingFiles();
}

function ensureAndFocusWindow(): BrowserWindow | null {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }
  if (bootedServer) {
    mainWindow = createWindow(bootedServer.url);
    return mainWindow;
  }
  return null;
}

function openDialogInWindow(kind: "cloud"): void {
  const win = ensureAndFocusWindow();
  if (!win) return;
  if (rendererReady) {
    win.webContents.send("vector:open-dialog", kind);
  } else {
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) win.webContents.send("vector:open-dialog", kind);
    });
  }
}

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  if (/\.vctt?$/i.test(filePath)) {
    enqueueFiles([resolve(filePath)]);
    ensureAndFocusWindow();
  }
});

app.on("second-instance", (_event, argv, workingDirectory) => {
  const files = extractDocArgs(argv.slice(1), workingDirectory);
  if (files.length > 0) enqueueFiles(files);
  ensureAndFocusWindow();
});

function dispatchMenuAction(payload: NativeMenuActionPayload): void {
  const win = ensureAndFocusWindow();
  if (!win) return;
  if (rendererReady) {
    win.webContents.send("vector:menu-action", payload);
  } else {
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) win.webContents.send("vector:menu-action", payload);
    });
  }
}

ipcMain.on("vector:renderer-ready", () => {
  rendererReady = true;
  dispatchPendingFiles();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("vector:fullscreen-change", mainWindow.isFullScreen());
  }
});

ipcMain.on("vector:set-native-menu", (_event, raw) => {
  if (process.platform !== "darwin") return;
  const specs = sanitizeNativeMenuSpecs(raw);
  if (!specs) return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMacMenuTemplate(specs, dispatchMenuAction)));
});

function windowStatePath(): string {
  return join(app.getPath("userData"), "window-state.json");
}

function loadWindowState(): WindowState {
  const displays = screen.getAllDisplays().map((d) => d.workArea);
  try {
    const raw = JSON.parse(readFileSync(windowStatePath(), "utf8")) as unknown;
    return clampWindowState(raw, displays);
  } catch {
    return clampWindowState(null, displays);
  }
}

function saveWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const maximized = win.isMaximized();
  const bounds = maximized ? win.getNormalBounds() : win.getBounds();
  const state: WindowState = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    maximized,
  };
  try {
    const file = windowStatePath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state) + "\n", "utf8");
  } catch {
    // non-fatal
  }
}

function configureAppMenu(): void {
  if (process.platform === "darwin") {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: "appMenu" },
        {
          label: "Edit",
          submenu: [
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
          ],
        },
      ]),
    );
  } else {
    // Null menu prevents Chromium from intercepting Ctrl+W, Ctrl+N, Ctrl+T, Ctrl+R, etc.
    Menu.setApplicationMenu(null);
  }
}

async function refreshTrayMenu(): Promise<void> {
  if (!tray || tray.isDestroyed() || !bootedServer) return;
  const { cloudService, cloudSync } = bootedServer;
  const [svc, sync] = await Promise.all([
    cloudService.getStatus().catch(() => null),
    cloudSync.getStatus().catch(() => null),
  ]);

  const serviceLine = svc
    ? svc.running
      ? svc.managedBy === "system"
        ? `Vector Cloud: Activo · segundo plano (:${svc.port})`
        : svc.managedBy === "app"
          ? `Vector Cloud: Activo · con la app (:${svc.port})`
          : `Vector Cloud: Activo (:${svc.port})`
      : "Vector Cloud: Detenido"
    : "Vector Cloud: —";

  const syncLine =
    sync && sync.enabled
      ? sync.syncing
        ? "Sincronización: Sincronizando…"
        : !sync.online
          ? "Sincronización: Sin conexión"
          : sync.conflictCount > 0
            ? `Sincronización: ${sync.conflictCount} conflicto(s)`
            : sync.pendingCount > 0
              ? `Sincronización: ${sync.pendingCount} pendiente(s)`
              : "Sincronización: Todo al día"
      : null;

  const setMode = (mode: CloudServiceMode) => {
    void cloudService
      .updateConfig({ mode })
      .then(() => cloudSync.syncNow().catch(() => undefined))
      .finally(() => void refreshTrayMenu());
  };

  const windowVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: windowVisible ? "Enfocar Vector" : "Abrir Vector",
      click: () => ensureAndFocusWindow(),
    },
    { type: "separator" },
    { label: serviceLine, enabled: false },
    ...(syncLine ? [{ label: syncLine, enabled: false }] : []),
    ...(sync && sync.enabled
      ? [
          {
            label: "Sincronizar ahora",
            click: () => {
              void cloudSync.syncNow().finally(() => void refreshTrayMenu());
            },
          },
        ]
      : []),
    ...(svc
      ? [
          {
            label: "Modo de Vector Cloud",
            submenu: [
              {
                label: "Con el sistema (segundo plano)",
                type: "radio" as const,
                checked: svc.mode === "system",
                enabled: svc.systemServiceSupported,
                click: () => setMode("system"),
              },
              {
                label: "Con la app (al abrir Vector)",
                type: "radio" as const,
                checked: svc.mode === "app",
                click: () => setMode("app"),
              },
              {
                label: "Desactivado",
                type: "radio" as const,
                checked: svc.mode === "off",
                click: () => setMode("off"),
              },
            ],
          },
        ]
      : []),
    {
      label: "Configurar Vector Cloud…",
      click: () => openDialogInWindow("cloud"),
    },
    { type: "separator" },
    {
      label: "Mantener en bandeja al cerrar",
      type: "checkbox",
      checked: desktopSettings.keepInTrayOnClose,
      click: (item) => {
        desktopSettings = { ...desktopSettings, keepInTrayOnClose: item.checked };
        saveDesktopSettings(desktopSettings);
        void refreshTrayMenu();
      },
    },
    {
      label: "Salir de Vector",
      click: () => {
        forceQuit = true;
        void gracefulExit(0);
      },
    },
  ];

  tray.setToolTip(syncLine ? `Vector — ${serviceLine} · ${syncLine}` : `Vector — ${serviceLine}`);
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function setupTray(srv: BootedServer): void {
  if (process.env.VECTOR_BENCHMARK_EXIT === "1" || process.env.VECTOR_NO_TRAY === "1") return;
  const iconPath = resolveTrayIcon();
  if (!iconPath) return;
  try {
    const icon = nativeImage.createFromPath(iconPath).resize({ width: 22, height: 22 });
    tray = new Tray(icon);
    tray.setToolTip("Vector");
    tray.on("click", () => ensureAndFocusWindow());
    srv.cloudService.onChange(() => void refreshTrayMenu());
    void refreshTrayMenu();
    trayTimer = setInterval(() => void refreshTrayMenu(), 20_000);
    trayTimer.unref();
  } catch (e) {
    process.stderr.write(`aviso: no se pudo inicializar el icono en la bandeja: ${e instanceof Error ? e.message : String(e)}\n`);
  }
}

function createWindow(baseUrl: string): BrowserWindow {
  const state = loadWindowState();
  const iconPath = resolveAppIcon();
  const preloadPath = join(here, "preload.cjs");

  const win = new BrowserWindow({
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    width: state.width,
    height: state.height,
    minWidth: 800,
    minHeight: 560,
    title: "Vector",
    backgroundColor: APP_BG_COLOR,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 13 },
        }
      : {}),
    ...(iconPath ? { icon: nativeImage.createFromPath(iconPath) } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  benchLog("window-created");

  let shown = false;
  const showNow = (reason: string) => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    if (state.maximized) win.maximize();
    win.show();
    benchLog(`window-shown(${reason})`);
    void refreshTrayMenu();
  };

  win.once("ready-to-show", () => showNow("ready-to-show"));
  const fallbackShow = setTimeout(() => showNow("timeout"), 700);
  win.once("closed", () => clearTimeout(fallbackShow));

  // Native confirmation when the editor's `beforeunload` blocks closing due to unsaved changes.
  win.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["Cancelar", "Salir sin guardar"],
      defaultId: 0,
      cancelId: 0,
      title: "Cambios sin guardar",
      message: "Hay documentos con cambios sin guardar.",
      detail: "Si cerrás Vector ahora, se perderán los cambios no guardados.",
    });
    if (choice === 1) {
      // In Electron, preventing `will-prevent-unload` overrides `beforeunload` and allows closing.
      event.preventDefault();
    }
  });

  // Allow F12 / Ctrl+Shift+Alt+I to toggle DevTools without hijacking editor shortcuts.
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const isF12 = input.key === "F12";
    const isDevCombo =
      (input.control || input.meta) && input.shift && input.alt && input.key.toLowerCase() === "i";
    if (isF12 || isDevCombo) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    }
  });

  // Open external links in the system browser instead of spawning empty Electron windows.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(baseUrl)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.on("close", (event) => {
    saveWindowState(win);
    if (desktopSettings.keepInTrayOnClose && !forceQuit && tray && !tray.isDestroyed()) {
      event.preventDefault();
      win.hide();
      void refreshTrayMenu();
    }
  });

  win.on("show", () => void refreshTrayMenu());
  win.on("hide", () => void refreshTrayMenu());
  win.on("enter-full-screen", () => {
    if (!win.isDestroyed()) win.webContents.send("vector:fullscreen-change", true);
  });
  win.on("leave-full-screen", () => {
    if (!win.isDestroyed()) win.webContents.send("vector:fullscreen-change", false);
  });
  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
      rendererReady = false;
    }
    void refreshTrayMenu();
  });

  const firstFile = pendingFiles.shift();
  const initialUrl = buildInitialUrl(baseUrl, firstFile);
  void win.loadURL(initialUrl);

  win.webContents.once("did-finish-load", () => {
    benchLog("did-finish-load");
    if (process.env.VECTOR_DEVTOOLS === "1") win.webContents.openDevTools({ mode: "detach" });
    if (process.env.VECTOR_BENCHMARK_EXIT === "1") {
      forceQuit = true;
      setTimeout(() => app.quit(), 150);
    }
  });

  return win;
}

let shuttingDown = false;
async function gracefulExit(code: number = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  if (trayTimer) {
    clearInterval(trayTimer);
    trayTimer = null;
  }
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  try {
    const srv = await serverPromise.catch(() => null);
    if (srv) await srv.shutdown();
  } finally {
    app.exit(code);
  }
}

app.on("window-all-closed", () => {
  if (desktopSettings.keepInTrayOnClose && !forceQuit && tray && !tray.isDestroyed()) return;
  void gracefulExit(0);
});

app.on("before-quit", (event) => {
  forceQuit = true;
  if (shuttingDown) return;
  event.preventDefault();
  void gracefulExit(0);
});

process.on("SIGINT", () => {
  forceQuit = true;
  void gracefulExit(0);
});
process.on("SIGTERM", () => {
  forceQuit = true;
  void gracefulExit(0);
});
process.on("SIGHUP", () => {
  forceQuit = true;
  void gracefulExit(0);
});

void Promise.all([app.whenReady(), serverPromise])
  .then(([, srv]) => {
    benchLog("electron-and-server-ready");
    bootedServer = srv;
    desktopSettings = loadDesktopSettings();
    configureAppMenu();
    mainWindow = createWindow(srv.url);
    setupTray(srv);
  })
  .catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Vector no pudo iniciar: ${msg}\n`);
    if (app.isReady()) {
      dialog.showErrorBox("Vector no pudo iniciar", msg);
    }
    app.exit(1);
  });
