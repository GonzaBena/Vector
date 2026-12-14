// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { HubClient, HubError } from "../src/net/hub-client";
import { cleanup, hubUrl, McpClient, onCleanup, serve, tmp, until } from "./hub-support";

afterEach(cleanup);

function client(url: string, opts?: { minDelayMs?: number; maxDelayMs?: number }): HubClient {
  const hub = new HubClient(url, opts);
  onCleanup(() => hub.close());
  return hub;
}

const createOp = (path: string) =>
  ({ op: "create", path, name: "Caja", width: 300, height: 200, colorMode: "cmyk" }) as const;

describe("HubClient", () => {
  it("connects, answers requests and reports the server's error code", async () => {
    const server = await serve();
    const hub = client(hubUrl(server));
    const statuses: string[] = [];
    hub.onStatus((s) => statuses.push(s));
    expect(hub.status).toBe("connecting");
    await until(() => hub.status === "open");
    expect(statuses).toEqual(["open"]);

    const path = join(await realpath(await tmp()), "a.vct");
    const r = await hub.request<{ recoveredAvailable: boolean }>(createOp(path));
    expect(r.recoveredAvailable).toBe(false);

    const err = await hub.request(createOp(path)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect((err as HubError).code).toBe("FILE_EXISTS");
  });

  it("subscribe resolves with the canonical path and forwards events as an editor", async () => {
    const server = await serve();
    const hub = client(hubUrl(server));
    const dir = await tmp();
    const path = join(dir, "a.vct");
    const canonical = await hub.subscribe(join(dir, ".", "a.vct"));
    expect(canonical).toBe(join(await realpath(dir), "a.vct"));

    const events: { type: string; source?: string }[] = [];
    hub.onEvent((e) => events.push(e));
    await hub.request(createOp(path));
    const mcp = await McpClient.connect(server);
    await mcp.request({ op: "createNode", path, node: { type: "rect" } });
    await until(() => events.some((e) => e.type === "changed" && e.source === "mcp"));

    // The editor said hello as an editor: its own edits are tagged so.
    await hub.request({ op: "createNode", path, node: { type: "rect" } });
    await until(() => events.some((e) => e.type === "changed" && e.source === "editor"));

    hub.unsubscribe(canonical);
    await hub.request({ op: "createNode", path, node: { type: "rect" } });
    const n = events.length;
    await mcp.request({ op: "createNode", path, node: { type: "rect" } });
    // A later subscriber's event proves the hub already handled ours (messages are in order).
    const other = client(hubUrl(server));
    const seen: unknown[] = [];
    other.onEvent((e) => seen.push(e));
    await other.subscribe(path);
    await mcp.request({ op: "createNode", path, node: { type: "rect" } });
    await until(() => seen.length > 0);
    expect(events.length).toBe(n);
  });

  it("rejects an invalid path locally with INVALID_PATH", async () => {
    const server = await serve();
    const hub = client(hubUrl(server));
    const err = await hub.subscribe("relative/a.vct").catch((e: unknown) => e);
    expect((err as HubError).code).toBe("INVALID_PATH");
  });

  it("fails a pending request with HUB_UNAVAILABLE when the socket drops, reconnects and renews subscriptions", async () => {
    const server = await serve();
    const hub = client(hubUrl(server), { minDelayMs: 20, maxDelayMs: 100 });
    const path = join(await realpath(await tmp()), "a.vct");
    await hub.subscribe(path);
    await hub.request(createOp(path));

    const pending = hub.request({ op: "createNode", path, node: { type: "rect" } });
    void server.close();
    const err = await pending.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect((err as HubError).code).toBe("HUB_UNAVAILABLE");
    await until(() => hub.status === "closed");

    // While down, requests fail at once.
    expect(((await hub.request({ op: "state", path }).catch((e: unknown) => e)) as HubError).code).toBe("HUB_UNAVAILABLE");

    const again = await serve(server.port);
    await until(() => hub.status === "open", 3000, "reconnection");
    const events: unknown[] = [];
    hub.onEvent((e) => events.push(e));
    // The subscription was renewed: an MCP edit on a new document at that path reaches us.
    const mcp = await McpClient.connect(again);
    await mcp.request({ op: "open", path, recover: false });
    await mcp.request({ op: "createNode", path, node: { type: "rect" } });
    await until(() => events.length > 0, 3000, "event after reconnection");
  });

  it("close() stops reconnecting", async () => {
    const server = await serve();
    const hub = new HubClient(hubUrl(server), { minDelayMs: 20, maxDelayMs: 20 });
    await until(() => hub.status === "open");
    hub.close();
    expect(hub.status).toBe("closed");
    const port = server.port;
    await server.close();
    const again = await serve(port);
    const mcp = await McpClient.connect(again); // the server is up and taking clients
    expect(mcp).toBeDefined();
    const statuses: string[] = [];
    hub.onStatus((s) => statuses.push(s));
    await new Promise((r) => setTimeout(r, 100)); // several retry periods: none must happen
    expect(statuses).toEqual([]);
    expect(hub.status).toBe("closed");
  });

  it("renewal acks after a reconnect match in order: unsubscribing the second before its ack drops it for good", async () => {
    /** A socket the test drives: records what is sent, opens, answers and drops on demand. */
    class FakeSocket {
      static all: FakeSocket[] = [];
      sent: Record<string, unknown>[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        FakeSocket.all.push(this);
      }
      send(text: string) {
        this.sent.push(JSON.parse(text) as Record<string, unknown>);
      }
      close() {}
      receive(msg: object) {
        this.onmessage?.({ data: JSON.stringify(msg) });
      }
      subscribes = () => this.sent.filter((m) => m.type === "subscribe").map((m) => m.path);
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    onCleanup(() => void vi.unstubAllGlobals());
    const hub = client("ws://fake", { minDelayMs: 1, maxDelayMs: 1 });
    const a = "/docs/a.vct";
    const b = "/docs/b.vct";

    let ws = FakeSocket.all.at(-1)!;
    ws.onopen!();
    const subs = [hub.subscribe(a), hub.subscribe(b)];
    ws.receive({ type: "subscribed", path: a });
    ws.receive({ type: "subscribed", path: b });
    await Promise.all(subs);

    // Drop and reconnect: both are renewed, in order.
    ws.onclose!();
    await until(() => FakeSocket.all.length === 2);
    ws = FakeSocket.all.at(-1)!;
    ws.onopen!();
    expect(ws.subscribes()).toEqual([a, b]);
    // The second is closed before the hub acknowledges the renewals.
    hub.unsubscribe(b);
    ws.receive({ type: "subscribed", path: a });
    ws.receive({ type: "subscribed", path: b });

    // At the next reconnection only `a` is renewed.
    ws.onclose!();
    await until(() => FakeSocket.all.length === 3);
    ws = FakeSocket.all.at(-1)!;
    ws.onopen!();
    expect(ws.subscribes()).toEqual([a]);
  });
});
