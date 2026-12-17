// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRect, readVct, type Command, type SceneNode, type VectorDocument } from "@vector/core";
import { HubClient, HubError } from "../src/net/hub-client";
import { DocStore, type Notice } from "../src/doc/doc-store";
import { cleanup, hubUrl, McpClient, onCleanup, serve, tmp, until, type Server } from "./hub-support";
import { fakeStore } from "./fake-hub";

afterEach(cleanup);

async function setup(server: Server, opts?: { minDelayMs?: number; maxDelayMs?: number }) {
  const hub = new HubClient(hubUrl(server), opts);
  const store = new DocStore(hub);
  onCleanup(() => {
    store.dispose();
    hub.close();
  });
  const notices: Notice[] = [];
  store.onNotice((n) => notices.push(n));
  await until(() => store.getSnapshot().connection === "open", 3000, "connection");
  const path = join(await realpath(await tmp()), "caja.vct");
  return { hub, store, notices, path };
}

const createArgs = (path: string) => ({ path, name: "Caja", width: 300, height: 200, colorMode: "cmyk" as const });

const children = (doc: VectorDocument | null): SceneNode[] => doc?.layers[0]?.children ?? [];

const at = (x: number) => ({ x, y: 10, rotation: 0, scaleX: 1, scaleY: 1 });

function rectCmd(doc: VectorDocument, id: string, x = 10): Command {
  return { type: "createNode", parentId: doc.layers[0]!.id, node: { ...createRect({ transform: at(x) }, "cmyk"), id } };
}

describe("DocStore", () => {
  it("create then exec: the snapshot has the rect, version 1, dirty", async () => {
    const server = await serve();
    const { store, notices, path } = await setup(server);
    await store.create(createArgs(path));
    const s0 = store.getSnapshot();
    expect(s0).toMatchObject({ path, version: 0, dirty: false, canUndo: false, preview: null });
    expect(s0.document?.name).toBe("Caja");

    let calls = 0;
    store.subscribe(() => calls++);
    await store.exec([rectCmd(s0.document!, "r1")], "Rectángulo");
    const s1 = store.getSnapshot();
    expect(children(s1.document).map((n) => n.id)).toEqual(["r1"]);
    expect(s1).toMatchObject({ version: 1, dirty: true, canUndo: true, canRedo: false });
    expect(calls).toBeGreaterThan(0);
    expect(s1).not.toBe(s0); // a new snapshot object per change (useSyncExternalStore)
    // Our own edit is no AI edit.
    expect(notices.filter((n) => n.kind === "ai-edit")).toEqual([]);

    await store.undo();
    expect(children(store.getSnapshot().document)).toEqual([]);
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: true });
    await store.redo();
    expect(children(store.getSnapshot().document).map((n) => n.id)).toEqual(["r1"]);
  });

  it("op sends any operation bound to the open document, refreshes it and rejects with the error", async () => {
    const server = await serve();
    const { store, notices, path } = await setup(server);
    await expect(store.op({ op: "summary" })).rejects.toMatchObject({ code: "NOT_OPEN" });
    await store.create(createArgs(path));
    const node = { ...createRect({ transform: at(10) }, "cmyk"), id: "r2" };
    const r = await store.op<{ ids?: string[] }>({ op: "createNode", node });
    expect(r.ids).toEqual(["r2"]);
    expect(children(store.getSnapshot().document).map((n) => n.id)).toEqual(["r2"]);
    expect(store.getSnapshot()).toMatchObject({ version: 1, dirty: true });
    await expect(store.op({ op: "getNode", id: "nope" })).rejects.toMatchObject({ code: "NODE_NOT_FOUND" });
    expect(notices.filter((n) => n.kind === "error")).toEqual([]);
  });

  it("an MCP edit on the same path updates the store by itself and emits ai-edit", async () => {
    const server = await serve();
    const { store, notices, path } = await setup(server);
    await store.create(createArgs(path));
    const mcp = await McpClient.connect(server);
    const layer = store.getSnapshot().document!.layers[0]!.id;
    const r = await mcp.request({
      op: "commands",
      path,
      label: "Agregar badge #07",
      commands: [{ type: "createNode", parentId: layer, node: { ...createRect({}, "cmyk"), id: "badge" } }],
    });
    expect(r.ok).toBe(true);
    await until(() => children(store.getSnapshot().document).length === 1, 3000, "the MCP edit");
    expect(store.getSnapshot()).toMatchObject({ version: 1, dirty: true });
    expect(notices.filter((n) => n.kind === "ai-edit")).toEqual([
      { kind: "ai-edit", label: "Agregar badge #07", op: "commands" },
    ]);
  });

  it("setPreview shows in displayDocument only; exec of the preview clears it", async () => {
    const server = await serve();
    const { store, path } = await setup(server);
    await store.create(createArgs(path));
    await store.exec([rectCmd(store.getSnapshot().document!, "r1", 10)], "Rectángulo");

    const move: Command[] = [{ type: "updateNode", id: "r1", patch: { transform: at(50) } }];
    store.setPreview(move);
    expect(store.getSnapshot().preview).toEqual(move);
    expect(children(store.displayDocument)[0]).toMatchObject({ id: "r1", transform: { x: 50 } });
    expect(children(store.getSnapshot().document)[0]).toMatchObject({ id: "r1", transform: { x: 10 } });

    await store.exec(move, "Mover");
    expect(store.getSnapshot().preview).toBeNull();
    expect(children(store.getSnapshot().document)[0]).toMatchObject({ id: "r1", transform: { x: 50 } });
    expect(store.displayDocument).toBe(store.getSnapshot().document);
  });

  it("a preview that no longer applies is dropped and reported", async () => {
    const server = await serve();
    const { store, path } = await setup(server);
    await store.create(createArgs(path));
    let invalid = 0;
    store.onPreviewInvalid(() => invalid++);
    store.setPreview([{ type: "updateNode", id: "missing", patch: { opacity: 0.5 } }]);
    expect(store.displayDocument).toBe(store.getSnapshot().document);
    expect(store.getSnapshot().preview).toBeNull();
    expect(invalid).toBe(1);
  });

  it("an exec whose document moves (Save As elsewhere) while in flight still clears the preview", async () => {
    const { hub, store } = fakeStore();
    hub.setStatus("open");
    await store.open(hub.path);
    const move: Command[] = [{ type: "updateDocument", patch: { name: "Arrastre" } }];
    store.setPreview(move);
    let answer!: (r: unknown) => void;
    const plain = hub.request.bind(hub);
    hub.request = <T,>(op: Record<string, unknown>) =>
      op.op === "commands" ? new Promise<T>((r) => (answer = r as (v: unknown) => void)) : plain<T>(op);
    const done = store.exec(move, "Mover");
    hub.emit({ type: "moved", from: hub.path, to: "/tmp/otra.vct" });
    answer({ version: 1 });
    await done;
    expect(store.getSnapshot()).toMatchObject({ path: "/tmp/otra.vct", preview: null });
  });

  it("a failed exec clears the preview, keeps the document and throws", async () => {
    const server = await serve();
    const { store, path } = await setup(server);
    await store.create(createArgs(path));
    const before = store.getSnapshot().document;
    store.setPreview([rectCmd(before!, "p1")]);
    const err = await store.exec([{ type: "updateNode", id: "missing", patch: { opacity: 0.5 } }], "Mal").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect((err as HubError).code).toBe("NODE_NOT_FOUND");
    expect(store.getSnapshot()).toMatchObject({ preview: null, version: 0 });
    expect(store.getSnapshot().document).toBe(before);
  });

  it("(Review Focus 1) server dies with a request in flight, comes back on the same port: recovery is offered, nothing is applied twice", async () => {
    const server = await serve();
    const { store, path } = await setup(server, { minDelayMs: 20, maxDelayMs: 100 });
    await store.create(createArgs(path));
    await store.exec([rectCmd(store.getSnapshot().document!, "a")], "A");
    const doc = store.getSnapshot().document!;

    const inFlight = store.exec([rectCmd(doc, "b")], "B");
    void server.close();
    const err = await inFlight.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect((err as HubError).code).toBe("HUB_UNAVAILABLE");
    await until(() => store.getSnapshot().connection === "closed");
    expect(store.getSnapshot().path).toBe(path);

    const again = await serve(server.port);
    await until(() => store.getSnapshot().connection === "open", 3000, "reconnection");
    await until(() => store.getSnapshot().pendingRecovery === path, 3000, "pendingRecovery");

    // The subscription was renewed: once recovered, an MCP edit reaches the store.
    await store.open(path, true);
    expect(store.getSnapshot().pendingRecovery).toBeNull();
    const ids = children(store.getSnapshot().document).map((n) => n.id);
    expect(ids.filter((id) => id === "a")).toHaveLength(1);
    expect(ids.filter((id) => id === "b").length).toBeLessThanOrEqual(1);
    expect(store.getSnapshot().dirty).toBe(true);

    const mcp = await McpClient.connect(again);
    await mcp.request({ op: "createNode", path, node: { type: "ellipse" } });
    await until(() => children(store.getSnapshot().document).length === ids.length + 1, 3000, "MCP edit after reconnection");
  });

  it("save over a file rewritten by another process throws FILE_CHANGED; force saves", async () => {
    const server = await serve();
    const { store, notices, path } = await setup(server);
    await store.create(createArgs(path));
    await store.exec([rectCmd(store.getSnapshot().document!, "r1")], "Rectángulo");
    const original = await readFile(path);
    await writeFile(path, original); // another process rewrote it (new mtime)
    // make sure the stamp differs even on coarse clocks
    await utimes(path, new Date(), new Date(Date.now() + 5000));

    const err = await store.save().catch((e: unknown) => e);
    expect((err as HubError).code).toBe("FILE_CHANGED");
    expect(store.getSnapshot().dirty).toBe(true);

    await store.save({ force: true });
    await until(() => !store.getSnapshot().dirty, 3000, "dirty cleared by the save event");
    expect(store.getSnapshot().version).toBe(1);
    const saved = notices.find((n) => n.kind === "saved");
    expect(saved).toMatchObject({ kind: "saved", path });
    expect(readVct(new Uint8Array(await readFile(path))).document.layers[0]!.children.map((n) => n.id)).toEqual(["r1"]);
  });

  it("save as moves the store to the new path", async () => {
    const server = await serve();
    const { store, path } = await setup(server);
    await store.create(createArgs(path));
    const target = join(path, "..", "otra.vct");
    await store.save({ saveAs: target });
    expect(store.getSnapshot().path).toBe(target);
  });

  it("open of a file with an autosave sets pendingRecovery; recover opens it", async () => {
    const server = await serve();
    const { store, path } = await setup(server);
    await store.create(createArgs(path));
    await store.exec([rectCmd(store.getSnapshot().document!, "r1")], "Rectángulo");
    const port = server.port;
    await server.close(); // keeps the autosave
    await until(() => store.getSnapshot().connection === "closed");
    store.dispose();

    const again = await serve(port);
    const { store: fresh } = await setup(again);
    await fresh.open(path);
    expect(fresh.getSnapshot()).toMatchObject({ pendingRecovery: path, document: null, path: null });
    await fresh.open(path, true);
    expect(fresh.getSnapshot()).toMatchObject({ pendingRecovery: null, path, dirty: true });
    expect(children(fresh.getSnapshot().document).map((n) => n.id)).toEqual(["r1"]);
  });

  it("fromTemplate creates a document from a template", async () => {
    const server = await serve();
    const { store, path } = await setup(server);
    await store.create(createArgs(path));
    await store.exec([rectCmd(store.getSnapshot().document!, "r1")], "Rectángulo");
    await store.save();
    const copy = join(path, "..", "nueva.vct");
    await store.fromTemplate(path, copy, "Nueva");
    expect(store.getSnapshot()).toMatchObject({ path: copy, version: 0, dirty: false });
    expect(store.getSnapshot().document?.name).toBe("Nueva");
    expect(children(store.getSnapshot().document)).toHaveLength(1);
  });

  it("close empties the store without a notice; a close by someone else notifies", async () => {
    const server = await serve();
    const { store, notices, path } = await setup(server);
    await store.create(createArgs(path));
    await store.close();
    expect(store.getSnapshot()).toMatchObject({ path: null, document: null });
    expect(notices.filter((n) => n.kind === "closed")).toEqual([]);

    await store.open(path);
    const mcp = await McpClient.connect(server);
    await mcp.request({ op: "close", path });
    await until(() => store.getSnapshot().path === null, 3000, "the close event");
    expect(notices.filter((n) => n.kind === "closed")).toEqual([{ kind: "closed", path }]);
  });

  it("supports multiple open tabs simultaneously, background MCP updates, and promoting an in-RAM doc on Save As", async () => {
    const server = await serve();
    const { store, path } = await setup(server);
    const pathB = join(path, "..", "segundo.vct");

    // 1. Create a disk doc + a second disk doc + an in-RAM untitled doc (3 open tabs).
    await store.create(createArgs(path));
    await store.create({ path: pathB, name: "Segundo", width: 200, height: 150, colorMode: "rgb" });
    await store.create({ name: "Sin título 1", width: 297, height: 210, colorMode: "cmyk" });

    const snap3 = store.getSnapshot();
    expect(snap3.tabs).toHaveLength(3);
    expect(snap3.persisted).toBe(false);
    expect(snap3.dirty).toBe(true);
    expect(snap3.path?.startsWith("untitled:")).toBe(true);
    expect(store.hasUnsavedChanges()).toBe(true);
    const untitledTabId = snap3.activeTabId!;

    // 2. Switch to first tab; background MCP edit on second tab updates its dirty flag while staying on tab 1.
    const tab1 = snap3.tabs[0]!;
    const tab2 = snap3.tabs[1]!;
    store.activateTab(tab1.id);
    expect(store.getSnapshot().path).toBe(path);

    const mcp = await McpClient.connect(server);
    const stB = await mcp.request({ op: "state", path: pathB });
    const layerB = (stB.result as { document: VectorDocument }).document.layers[0]!.id;
    await mcp.request({
      op: "commands",
      path: pathB,
      label: "Fondo MCP",
      commands: [{ type: "createNode", parentId: layerB, node: { ...createRect({}, "rgb"), id: "bg-rect" } }],
    });
    await until(() => store.getSnapshot().tabs.find((t) => t.id === tab2.id)?.dirty === true, 3000, "background tab dirty");
    expect(store.getSnapshot().activeTabId).toBe(tab1.id);

    // 3. Switch back to untitled tab and save it to disk: tab id stays stable while path & persisted update.
    store.activateTab(untitledTabId);
    const savedTarget = join(path, "..", "guardado.vct");
    await store.save({ saveAs: savedTarget });
    const afterSave = store.getSnapshot();
    expect(afterSave.activeTabId).toBe(untitledTabId);
    expect(afterSave.path).toBe(savedTarget);
    expect(afterSave.persisted).toBe(true);
    expect(afterSave.dirty).toBe(false);

    // 4. Closing an inactive tab leaves the active tab focused.
    await store.close(false, path);
    expect(store.getSnapshot().tabs).toHaveLength(2);
    expect(store.getSnapshot().activeTabId).toBe(untitledTabId);
  });
});
