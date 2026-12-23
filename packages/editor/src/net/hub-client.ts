/**
 * The editor's connection to the hub (`ws://<host>/hub`, see packages/server/src/hub.ts). It says
 * `hello` as an `editor`, matches responses to requests by id and forwards the events of the
 * paths it subscribed to. When the socket drops it reconnects (500 ms, doubling up to 5 s) and
 * renews the subscriptions. A request pending when the socket drops fails with HUB_UNAVAILABLE and
 * is never sent again: the caller decides whether to retry (an edit may or may not have run).
 */

export type HubStatus = "connecting" | "open" | "closed";

/** What the Workspace broadcasts to the subscribers of a path (packages/server/src/workspace.ts). */
export type WorkspaceEvent =
  | {
      type: "changed";
      path: string;
      version: number;
      dirty: boolean;
      op: string;
      label?: string;
      source?: "mcp" | "editor";
      clientName?: string;
    }
  | {
      type: "selection";
      path: string;
      ids: string[];
      scope: string | null;
      layers: string[];
      source?: "mcp" | "editor";
    }
  /** An autosave was written or, with `warning`, could not be. */
  | { type: "autosaved"; path: string; version: number; warning?: string }
  | { type: "moved"; from: string; to: string }
  | { type: "closed"; path: string };

export type EditorStatePayload = {
  activePath: string | null;
  selection: {
    ids: readonly string[];
    scope: string | null;
    layers: readonly string[];
  };
};

/** A failed request: the server's `code` (or HUB_UNAVAILABLE/INVALID_PATH from the client). */
export class HubError extends Error {
  constructor(
    readonly code: string,
    readonly detail?: string,
  ) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "HubError";
  }
}

type Waiter<T> = { resolve: (v: T) => void; reject: (e: unknown) => void };
/** `cancelled`: unsubscribed before the hub answered, so the answer must not re-add it. */
type PendingSubscribe = Waiter<string> & { path: string; cancelled?: boolean };

const unavailable = () => new HubError("HUB_UNAVAILABLE", "sin conexión con el servidor");

/** True for an in-RAM unsaved document key (`untitled:<id>`). */
export const isUntitledPath = (p: string): boolean => /^untitled:[A-Za-z0-9_-]{1,64}$/.test(p);

/** What the hub accepts as a document or template path (it canonicalizes disk paths). */
const isVctPath = (p: string) => (/^([A-Za-z]:)?[\\/]/.test(p) && /\.vctt?$/i.test(p)) || isUntitledPath(p);

export class HubClient {
  status: HubStatus = "connecting";

  private ws: WebSocket | null = null;
  private seq = 0;
  /** Requests sent on the current socket, or waiting for it to open. */
  private readonly pending = new Map<number, Waiter<unknown>>();
  /** Messages waiting for the socket to open. */
  private outbox: string[] = [];
  /** Subscribe calls awaiting `subscribed`, in the order sent (the hub answers in that order). */
  private subscribeQueue: PendingSubscribe[] = [];
  /** Canonical paths subscribed to: renewed after a reconnection. */
  private readonly subscriptions = new Set<string>();
  private lastEditorStateJson: string | null = null;
  private lastEditorState: EditorStatePayload | null = null;
  private readonly eventListeners = new Set<(e: WorkspaceEvent) => void>();
  private readonly statusListeners = new Set<(s: HubStatus) => void>();
  private readonly minDelay: number;
  private readonly maxDelay: number;
  private delay: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly url: string,
    opts: { minDelayMs?: number; maxDelayMs?: number } = {},
  ) {
    this.minDelay = opts.minDelayMs ?? 500;
    this.maxDelay = opts.maxDelayMs ?? 5000;
    this.delay = this.minDelay;
    this.connect();
  }

  /** Runs `op` on the hub. Rejects with a HubError carrying the server's code. */
  request<T>(op: object): Promise<T> {
    if (this.status === "closed") return Promise.reject(unavailable());
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.send({ type: "request", id, operation: op });
    });
  }

  /** Subscribes to the events of `path`; resolves with its canonical path (use that one). */
  subscribe(path: string): Promise<string> {
    if (!isVctPath(path)) return Promise.reject(new HubError("INVALID_PATH", path));
    if (this.status === "closed") return Promise.reject(unavailable());
    return new Promise<string>((resolve, reject) => {
      this.subscribeQueue.push({ path, resolve, reject });
      this.send({ type: "subscribe", path });
    });
  }

  unsubscribe(path: string): void {
    this.subscriptions.delete(path);
    for (const s of this.subscribeQueue) if (s.path === path) s.cancelled = true;
    if (this.status !== "closed") this.send({ type: "unsubscribe", path });
  }

  /** Publishes the editor's active document and selection to the hub (deduplicated & re-sent on reconnect). */
  sendEditorState(payload: EditorStatePayload): void {
    const normalized: EditorStatePayload = {
      activePath: payload.activePath,
      selection: {
        ids: [...payload.selection.ids],
        scope: payload.selection.scope,
        layers: [...payload.selection.layers],
      },
    };
    const json = JSON.stringify({ type: "editorState", ...normalized });
    if (json === this.lastEditorStateJson) return;
    this.lastEditorStateJson = json;
    this.lastEditorState = normalized;
    if (this.status === "open" && this.ws !== null) {
      this.ws.send(json);
    }
  }

  onEvent(fn: (e: WorkspaceEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => void this.eventListeners.delete(fn);
  }

  onStatus(fn: (s: HubStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => void this.statusListeners.delete(fn);
  }

  /** Closes the connection for good (no reconnection). */
  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    if (ws !== null) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
    }
    this.dropped();
  }

  // ---------- connection ----------

  private connect(): void {
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.dropped();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.delay = this.minDelay;
      ws.send(JSON.stringify({ type: "hello", role: "editor" }));
      // Renewals go first, in the order they are sent: the outbox goes after them.
      this.subscribeQueue.unshift(...[...this.subscriptions].map((path) => ({ path, resolve() {}, reject() {} })));
      const renew = [...this.subscriptions].map((path) => JSON.stringify({ type: "subscribe", path }));
      for (const m of [...renew, ...this.outbox]) ws.send(m);
      this.outbox = [];
      if (this.lastEditorState !== null) {
        ws.send(JSON.stringify({ type: "editorState", ...this.lastEditorState }));
      }
      this.setStatus("open");
    };
    ws.onmessage = (e) => this.onMessage(e.data);
    ws.onerror = () => {};
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.dropped();
    };
  }

  /** The socket is gone: fail everything in flight and schedule a reconnection. */
  private dropped(): void {
    const pending = [...this.pending.values()];
    const subscribes = this.subscribeQueue;
    this.pending.clear();
    this.subscribeQueue = [];
    this.outbox = [];
    this.setStatus("closed");
    for (const w of pending) w.reject(unavailable());
    for (const w of subscribes) w.reject(unavailable());
    if (this.stopped) return;
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, this.maxDelay);
    this.timer = setTimeout(() => this.connect(), wait);
  }

  private setStatus(s: HubStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const fn of [...this.statusListeners]) fn(s);
  }

  private send(msg: object): void {
    const text = JSON.stringify(msg);
    if (this.status === "open" && this.ws !== null) this.ws.send(text);
    else this.outbox.push(text);
  }

  // ---------- messages ----------

  private onMessage(data: unknown): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(data)) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (msg.type) {
      case "response": {
        const id = typeof msg.id === "number" ? msg.id : Number.NaN;
        const w = this.pending.get(id);
        if (w === undefined) return;
        this.pending.delete(id);
        if (msg.ok === true) {
          w.resolve(msg.result);
        } else {
          const err = (msg.error ?? {}) as { code?: unknown; detail?: unknown };
          w.reject(
            new HubError(
              typeof err.code === "string" ? err.code : "HUB_UNKNOWN",
              typeof err.detail === "string" ? err.detail : undefined,
            ),
          );
        }
        return;
      }
      case "subscribed": {
        const w = this.subscribeQueue.shift();
        if (typeof msg.path !== "string") return;
        if (w?.cancelled !== true) this.subscriptions.add(msg.path);
        w?.resolve(msg.path);
        return;
      }
      case "error": {
        // A subscribe the hub refused (INVALID_PATH): it carries the path as sent.
        if (typeof msg.path !== "string") return;
        const i = this.subscribeQueue.findIndex((s) => s.path === msg.path);
        if (i < 0) return;
        const [w] = this.subscribeQueue.splice(i, 1);
        w!.reject(new HubError(typeof msg.code === "string" ? msg.code : "INVALID_PATH", msg.path));
        return;
      }
      case "event": {
        const event = msg.event as WorkspaceEvent;
        // The hub moved our subscription: renew the new path next time.
        if (event.type === "moved" && this.subscriptions.delete(event.from)) this.subscriptions.add(event.to);
        for (const fn of [...this.eventListeners]) fn(event);
        return;
      }
    }
  }
}
