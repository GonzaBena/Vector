import { contextBridge, ipcRenderer } from "electron";
import type { NativeMenuActionPayload, NativeMenuSpec } from "./menu";

export type VectorDesktopBridge = {
  readonly isDesktop: true;
  readonly platform: NodeJS.Platform;
  /** True when the OS owns the top-level menu bar (macOS) and the window integrates the titlebar. */
  readonly hasNativeMenu: boolean;
  /** Subscribes to `.vct`/`.vctt` paths opened via OS file association or second-instance CLI args. */
  onOpenFile(cb: (filePath: string) => void): () => void;
  /** Subscribes to native menu / system tray requests to open an editor dialog (e.g. `"cloud"`). */
  onOpenDialog(cb: (dialog: "cloud") => void): () => void;
  /** Pushes the current editor menus (enabled/checked/submenus) to the native macOS menu bar. */
  setNativeMenu(menus: readonly NativeMenuSpec[]): void;
  /** Subscribes to actions invoked from the native macOS menu bar. */
  onMenuAction(cb: (payload: NativeMenuActionPayload) => void): () => void;
  /** Subscribes to native macOS fullscreen transitions (to adjust traffic-light inset padding). */
  onFullscreenChange(cb: (fullscreen: boolean) => void): () => void;
};

const bridge: VectorDesktopBridge = {
  isDesktop: true,
  platform: process.platform,
  hasNativeMenu: process.platform === "darwin",
  onOpenFile(cb: (filePath: string) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, filePath: unknown) => {
      if (typeof filePath === "string" && filePath.length > 0) cb(filePath);
    };
    ipcRenderer.on("vector:open-file", handler);
    ipcRenderer.send("vector:renderer-ready");
    return () => {
      ipcRenderer.off("vector:open-file", handler);
    };
  },
  onOpenDialog(cb: (dialog: "cloud") => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, kind: unknown) => {
      if (kind === "cloud") cb(kind);
    };
    ipcRenderer.on("vector:open-dialog", handler);
    return () => {
      ipcRenderer.off("vector:open-dialog", handler);
    };
  },
  setNativeMenu(menus: readonly NativeMenuSpec[]): void {
    ipcRenderer.send("vector:set-native-menu", menus);
  },
  onMenuAction(cb: (payload: NativeMenuActionPayload) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload === "object" && payload !== null && typeof (payload as { actionId?: unknown }).actionId === "string") {
        cb(payload as NativeMenuActionPayload);
      }
    };
    ipcRenderer.on("vector:menu-action", handler);
    return () => {
      ipcRenderer.off("vector:menu-action", handler);
    };
  },
  onFullscreenChange(cb: (fullscreen: boolean) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, fullscreen: unknown) => {
      if (typeof fullscreen === "boolean") cb(fullscreen);
    };
    ipcRenderer.on("vector:fullscreen-change", handler);
    return () => {
      ipcRenderer.off("vector:fullscreen-change", handler);
    };
  },
};

contextBridge.exposeInMainWorld("vectorDesktop", bridge);
