import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { Workspace, startServer } from "@vector/server";
import { cmyk, readVct } from "../../core/src/index";
import { pageContent } from "../../core/test/helpers/pdf-content";
import { HubBackend, LocalBackend, type Backend } from "../src/backend";
import { call, cleanups, connect, fonts, json, runCleanups, tmp } from "./helpers";

afterEach(runCleanups);

const fixture = (p: string) => fileURLToPath(new URL(`../../core/test/fixtures/${p}`, import.meta.url));
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Minimal fake browser editor speaking the hub protocol (see the docblock of server/src/hub.ts). */
async function fakeEditor(port: number, path: string) {
  const received: Array<{ op: string; path: string }> = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/hub`);
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  cleanups.push(async () => {
    ws.terminate();
  });
  const registered = new Promise<void>((res, rej) => {
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === "registered" && m.path === path) res();
      else if (m.type === "conflict" || m.type === "error") rej(new Error(`hub refused the editor: ${d.toString()}`));
      else if (m.type === "request") {
        received.push({ op: m.operation.op, path: m.operation.path });
        ws.send(JSON.stringify({ type: "response", id: m.id, ok: true, result: { fake: true } }));
      }
    });
  });
  ws.send(JSON.stringify({ type: "hello", role: "editor" }));
  ws.send(JSON.stringify({ type: "opened", path }));
  await registered;
  return { received };
}

describe.each(["local", "hub"] as const)("e2e: a box built only through MCP tools (%s backend)", (mode) => {
  it("builds, previews, saves, exports and undoes", async () => {
    const dir = await tmp();
    const path = join(dir, "caja.vct");
    const hubWorkspace = new Workspace({ systemFonts: fonts() });
    let backend: Backend;
    let hubPort = 0;
    if (mode === "local") {
      backend = new LocalBackend(hubWorkspace);
    } else {
      const hub = await startServer({ port: 0, workspace: hubWorkspace });
      cleanups.push(() => hub.close());
      hubPort = hub.port;
      backend = new HubBackend(`ws://127.0.0.1:${hub.port}/hub`);
    }
    const client = await connect(backend);
    const ok = async (name: string, args: Record<string, unknown>) => {
      const r = await call(client, name, { path, ...args });
      expect(r.isError, `${name}: ${r.text}`).toBe(false);
      return r;
    };

    // 1. CMYK document 160x140 mm.
    const created = json(await ok("create_document", { name: "Caja", width: 160, height: 140, colorMode: "cmyk" }));
    expect(created.summary.page).toEqual({ width: 160, height: 140 });
    expect(created.summary.colorMode).toBe("cmyk");
    // In hub mode the operations really ran inside the hub's workspace.
    if (mode === "hub") expect(hubWorkspace.isOpen(path)).toBe(true);

    // 2. Die-cut: 0.25 mm black stroke, no fill.
    const die = json(
      await ok("create_node", {
        node: {
          type: "rect",
          name: "troquel",
          width: 160,
          height: 140,
          style: { fill: null, stroke: { color: cmyk(0, 0, 0, 100), width: 0.25, cap: "butt", join: "miter", dash: [] } },
        },
      }),
    );
    expect(die.ids).toHaveLength(1);
    const dieNode = json(await ok("get_node", { id: die.ids[0] })).node;
    expect(dieNode.style.fill ?? null).toBeNull();
    expect(dieNode.style.stroke.width).toBe(0.25);
    expect(dieNode.style.stroke.color).toEqual(cmyk(0, 0, 0, 100));

    // 3. Variables. The image asset enters through import_image; `foto` then points to it.
    await ok("add_variable", { variable: { name: "numero", type: "text", value: "07" } });
    await ok("add_variable", { variable: { name: "nombre", type: "text", value: "TETE" } });
    await ok("add_variable", { variable: { name: "fondo", type: "color", value: cmyk(55, 0, 90, 20) } });
    const imported = json(await ok("import_image", { imagePath: fixture("images/red-4x2.png"), x: 10, y: 10, width: 40 }));
    expect(imported.ids).toHaveLength(1);
    const imageId: string = imported.ids[0];
    const assets: Array<{ id: string; kind: string }> = imported.summary.assets;
    const imageAsset = assets.filter((a) => a.kind === "image");
    expect(imageAsset).toHaveLength(1);
    await ok("add_variable", { variable: { name: "foto", type: "image", value: imageAsset[0]!.id } });
    const vars = json(await ok("list_variables", {})).variables as Array<{ name: string }>;
    expect(vars.map((v) => v.name)).toEqual(["numero", "nombre", "fondo", "foto"]);
    const byName = Object.fromEntries((vars as Array<{ name: string; value: unknown }>).map((v) => [v.name, v.value]));
    expect(byName["numero"]).toBe("07");
    expect(byName["fondo"]).toEqual(cmyk(55, 0, 90, 20));
    expect(byName["foto"]).toBe(imageAsset[0]!.id);

    // 4. Background rect bound to `fondo`.
    const bg = json(await ok("create_node", { node: { type: "rect", name: "fondo", width: 160, height: 140 } }));
    const bound = json(await ok("bind_variable", { id: bg.ids[0], property: "style.fill", variable: "fondo" }));
    expect(bound.summary).toBeDefined();
    const bgNode = json(await ok("get_node", { id: bg.ids[0] }));
    expect(bgNode.node.bindings).toEqual([{ property: "style.fill", variable: "fondo" }]);

    // 5. Clip group: mask rect + the imported image, image bound to `foto`.
    const mask = json(await ok("create_node", { node: { type: "rect", name: "mascara", width: 40, height: 60, transform: { x: 10, y: 10 } } }));
    const group = json(await ok("group_nodes", { ids: [mask.ids[0], imageId], clip: true }));
    expect(group.ids).toHaveLength(1);
    await ok("bind_variable", { id: imageId, property: "asset", variable: "foto" });
    const groupNode = json(await ok("get_node", { id: group.ids[0] }));
    const imgNode = json(await ok("get_node", { id: imageId })).node;
    expect(imgNode.bindings).toEqual([{ property: "asset", variable: "foto" }]);
    expect(groupNode.node.type).toBe("group");
    expect(groupNode.node.clip).toBe(true);
    expect(groupNode.node.children.map((c: { id: string }) => c.id).sort()).toEqual([mask.ids[0], imageId].sort());

    // 6. Text {{nombre}} in a 56x12 box. Noto Sans 400, not 700: the test fixtures only have
    // Regular and tests must not depend on system fonts.
    const text = json(
      await ok("create_node", {
        node: {
          type: "text",
          content: "{{nombre}}",
          mode: "box",
          width: 56,
          height: 12,
          font: { family: "Noto Sans", weight: 400 },
          transform: { x: 60, y: 20 },
        },
      }),
    );
    expect(text.ids).toHaveLength(1);
    const textNode = json(await ok("get_node", { id: text.ids[0] }));
    expect(textNode.node).toMatchObject({ mode: "box", width: 56, height: 12, content: "{{nombre}}" });
    expect(textNode.resolved.text).toBe("TETE");

    // 7. set_variable, then the preview is a PNG image.
    await ok("set_variable", { name: "nombre", value: "BARTOLOMEO" });
    const resolved = json(await ok("get_node", { id: text.ids[0] }));
    expect(resolved.resolved.text).toBe("BARTOLOMEO");
    const preview = await ok("render_preview", { dpi: 72 });
    const img = preview.content.find((c) => c.type === "image")!;
    expect(img.mimeType).toBe("image/png");
    expect([...Buffer.from(img.data!, "base64").subarray(0, 8)]).toEqual(PNG_SIGNATURE);

    // 8. Save: the .vct exists and reopens with the font asset embedded.
    await ok("save_document", {});
    expect((await stat(path)).size).toBeGreaterThan(0);
    const vct = readVct(new Uint8Array(await readFile(path)));
    const fontAsset = Object.values(vct.document.assets).find((a) => a.kind === "font");
    expect(fontAsset).toMatchObject({ family: "Noto Sans", weight: 400 });
    expect(vct.assets.get(fontAsset!.id)!.byteLength).toBeGreaterThan(1000);
    expect(vct.assets.get(imageAsset[0]!.id)!.byteLength).toBe(readFileSync(fixture("images/red-4x2.png")).byteLength);

    // 9. PDF export: the CMYK fill reaches the page content.
    const outPath = join(dir, "caja.pdf");
    await ok("export", { format: "pdf", outPath });
    expect(await pageContent(new Uint8Array(await readFile(outPath)))).toContain("0.55 0 0.9 0.2 k");

    // 10. Undo brings `nombre` back to its previous value.
    const nombre = (s: { variables: Array<{ name: string; value: unknown }> }) => s.variables.find((v) => v.name === "nombre")?.value;
    expect(nombre(json(await ok("get_document_summary", {})).summary)).toBe("BARTOLOMEO");
    const undone = json(await ok("undo", {}));
    expect(nombre(undone.summary)).toBe("TETE");
    expect(nombre(json(await ok("get_document_summary", {})).summary)).toBe("TETE");

    // 11. Hub only: once an editor registers the path, reads are answered by the editor.
    if (mode === "hub") {
      await ok("save_document", {}); // a clean workspace session lets the editor register
      const editor = await fakeEditor(hubPort, path);
      const r = await ok("get_document_summary", {});
      expect(r.text).toContain('"fake":true');
      expect(editor.received).toEqual([{ op: "summary", path }]);
    }
  });
});
