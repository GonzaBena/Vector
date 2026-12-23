import { contextBridge, ipcRenderer } from "electron";

export type VectorDesktopBridge = {
  readonly isDesktop: true;
  readonly platform: NodeJS.Platform;
  /** Subscribes to `.vct`/`.vctt` paths opened via OS file association or second-instance CLI args. */
  onOpenFile(cb: (filePath: string) => void): () => void;
  /** Subscribes to native menu / system tray requests to open an editor dialog (e.g. `"cloud"`). */
  onOpenDialog(cb: (dialog: "cloud") => void): () => void;
};

const bridge: VectorDesktopBridge = {
  isDesktop: true,
  platform: process.platform,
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
};

contextBridge.exposeInMainWorld("vectorDesktop", bridge);
