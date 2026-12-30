/// <reference types="node" />
/**
 * The editor end to end, in the system's Chromium: build the editor, serve it on a free port, create
 * a CMYK document with *Nuevo*, draw a rectangle, move it 10 mm, set its fill's M to 80 and save
 * with Ctrl+S; the `.vct` on disk has it. Then an MCP client creates an ellipse that the editor
 * shows (layers panel, "Claude editó") and Ctrl+Z in the editor takes it out for the MCP too.
 *
 * A second test builds a box with the rest of the editor: an imported PNG under a rectangle in a
 * clipping mask, a text with a variable, a closed path drawn with the pen and pasted, saved and
 * exported to PDF.
 */
import { execFileSync } from "node:child_process";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import {
  createDocument,
  exportPdf,
  FontLibrary,
  readVct,
  type GroupNode,
  type PathNode,
  type RectNode,
  type SceneNode,
  type TextNode,
  type VectorDocument,
} from "@vector/core";
import { cleanup, McpClient, serve, tmp, type Server } from "../test/hub-support";

const editorRoot = fileURLToPath(new URL("..", import.meta.url));
const MM = 0.01;

let server: Server;

test.beforeAll(async () => {
  // Built into a temp folder, not dist/: a `pnpm dev` (vite build --watch) may be writing there, and
  // its lock is why the build bypasses Vite's one-build-per-project check.
  const outDir = await tmp();
  execFileSync("pnpm", ["exec", "vite", "build", "--logLevel", "warn", "--bypass-lock", "--outDir", outDir, "--emptyOutDir"], {
    cwd: editorRoot,
    stdio: "inherit",
  });
  server = await serve(0, outDir);
});

test.afterAll(async () => {
  // Close the server (its Workspace flushes and closes the documents) before the temp folders go:
  // cleanup runs last-in first-out, and the test's document folder was made after serve().
  await server?.close();
  await cleanup();
});

const layerNodes = (doc: VectorDocument): SceneNode[] => doc.layers.flatMap((l) => l.children);

/** The open document as the server's Workspace has it, asked by an MCP client. */
async function serverState(mcp: McpClient, path: string): Promise<{ document: VectorDocument; dirty: boolean }> {
  const res = await mcp.request({ op: "state", path });
  expect(res.ok).toBe(true);
  return res.result as { document: VectorDocument; dirty: boolean };
}

async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function createAndSave(
  page: import("@playwright/test").Page,
  dir: string,
  name: string,
  opts: { width?: string; height?: string; mode?: "CMYK" | "RGB" } = {},
): Promise<void> {
  await page.getByRole("button", { name: "Nuevo…" }).click();
  const dialog = page.getByRole("dialog", { name: "Nuevo documento" });
  await dialog.getByRole("textbox", { name: "Nombre", exact: true }).fill(name);
  await dialog.getByRole("textbox", { name: "Ancho", exact: true }).fill(opts.width ?? "297");
  await dialog.getByRole("textbox", { name: "Alto", exact: true }).fill(opts.height ?? "210");
  if (opts.mode) await dialog.getByRole("button", { name: opts.mode }).click();
  await dialog.getByRole("button", { name: "Crear" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveTitle(`• ${name} (sin guardar) — Vector`);

  // First Ctrl+S opens Guardar como… to persist the in-RAM document to disk.
  await page.keyboard.press("Control+s");
  const saveAs = page.getByRole("dialog", { name: "Guardar como" });
  const carpeta = saveAs.getByRole("textbox", { name: "Carpeta", exact: true });
  await expect(carpeta).not.toHaveValue("");
  await carpeta.fill(dir);
  await carpeta.press("Enter");
  await saveAs.getByRole("textbox", { name: "Nombre", exact: true }).fill(name);
  await expect(saveAs.getByText(`Se guarda en ${join(dir, `${name}.vct`)}`)).toBeVisible();
  await saveAs.getByRole("button", { name: "Guardar" }).click();
  await expect(saveAs).toBeHidden();
  await expect(page).toHaveTitle(`${name}.vct — Vector`);
}

test("draw, move, color and save a rectangle; Claude's edit shows up and Ctrl+Z takes it out", async ({ page }) => {
  const dir = await tmp();
  const path = join(dir, "caja.vct");
  await page.goto(server.url);

  // 1. Nuevo (en RAM) + primer Ctrl+S (Guardar como) en la carpeta temporal.
  await createAndSave(page, dir, "caja", { width: "297", height: "210", mode: "CMYK" });

  const mcp = await McpClient.connect(server);
  const created = await serverState(mcp, path);
  expect(created.document.colorMode).toBe("cmyk");
  expect(created.document.page).toEqual({ width: 297, height: 210 });

  // 2. A rectangle: M and a drag.
  const canvas = page.getByRole("img", { name: "Lienzo" });
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.keyboard.press("m");
  await page.mouse.move(cx - 100, cy - 60);
  await page.mouse.down();
  await page.mouse.move(cx, cy, { steps: 5 });
  await page.mouse.move(cx + 100, cy + 60, { steps: 5 });
  await page.mouse.up();

  let rect: RectNode | undefined;
  await expect
    .poll(async () => {
      rect = layerNodes((await serverState(mcp, path)).document).find((n): n is RectNode => n.type === "rect");
      return rect !== undefined;
    })
    .toBe(true);
  const drawn = rect!;
  // Screen px per mm at the current zoom: the drag was 200 px wide.
  const pxPerMm = 200 / drawn.width;

  // The editor has it too (it asks for the state after the server's event).
  const layers = page.getByRole("tree", { name: "Capas" });
  await expect(layers.getByRole("treeitem").filter({ hasText: "rect" })).toBeVisible();

  // 3. Move it 10 mm right with Seleccionar (V), dragging from its middle.
  await page.keyboard.press("v");
  await expect(page.getByRole("button", { name: "Seleccionar (V)" })).toHaveAttribute("aria-pressed", "true");
  const dx = 10 * pxPerMm;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx / 2, cy, { steps: 5 });
  await page.mouse.move(cx + dx, cy, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const r = layerNodes((await serverState(mcp, path)).document).find((n) => n.id === drawn.id);
      return r?.transform.x;
    })
    .not.toBe(drawn.transform.x);

  // 4. M = 80 in the fill.
  const m = page.getByRole("group", { name: "Relleno" }).getByLabel("M", { exact: true });
  await m.fill("80");
  await m.press("Enter");
  await expect(m).toHaveValue("80");

  // 5. Ctrl+S.
  await blur(page);
  await expect(page).toHaveTitle("• caja.vct — Vector");
  await page.keyboard.press("Control+s");
  await expect(page).toHaveTitle("caja.vct — Vector");

  const saved = readVct(new Uint8Array(await readFile(path))).document;
  const rects = layerNodes(saved).filter((n): n is RectNode => n.type === "rect");
  expect(rects).toHaveLength(1);
  const r = rects[0]!;
  expect(r.id).toBe(drawn.id);
  expect(Math.abs(r.transform.x - (drawn.transform.x + 10))).toBeLessThanOrEqual(MM);
  expect(Math.abs(r.transform.y - drawn.transform.y)).toBeLessThanOrEqual(MM);
  expect(Math.abs(r.width - drawn.width)).toBeLessThanOrEqual(MM);
  expect(Math.abs(r.height - drawn.height)).toBeLessThanOrEqual(MM);
  expect(r.style.fill).toMatchObject({ space: "cmyk", c: 0, m: 80 });

  // 6. MCP AI creates an ellipse: the layers panel shows it, with the AI edit notice.
  const res = await mcp.request({
    op: "createNode",
    path,
    node: { type: "ellipse", name: "óvalo", transform: { x: 20, y: 20 }, width: 40, height: 25 },
  });
  expect(res.ok).toBe(true);
  const ellipseId = (res.result as { ids: string[] }).ids[0]!;
  await expect(layers.getByRole("treeitem").filter({ hasText: "óvalo" })).toBeVisible();
  await expect(page.locator(".ai-pill")).toContainText("IA (MCP) editó");

  // 7. Ctrl+Z in the editor takes it out; the MCP sees it gone.
  await blur(page);
  await page.keyboard.press("Control+z");
  await expect(layers.getByRole("treeitem").filter({ hasText: "óvalo" })).toHaveCount(0);
  const after = await mcp.request({ op: "summary", path });
  expect(after.ok).toBe(true);
  expect(JSON.stringify(after.result)).not.toContain(ellipseId);
  expect(JSON.stringify(after.result)).toContain(drawn.id);
});

const redPng = fileURLToPath(new URL("../../core/test/fixtures/images/red-4x2.png", import.meta.url));

/** Every node of the document, groups' children included. */
function allNodes(nodes: SceneNode[]): SceneNode[] {
  return nodes.flatMap((n) => [n, ...(n.type === "group" ? allNodes(n.children) : [])]);
}

test("import, clip mask, text with variable, pen path, copy/paste, save and export to PDF", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const dir = await tmp();
  const path = join(dir, "caja2.vct");
  await copyFile(redPng, join(dir, "rojo.png"));
  await page.goto(server.url);

  await createAndSave(page, dir, "caja2", { width: "297", height: "210" });
  const mcp = await McpClient.connect(server);

  // 1. Archivo › Importar: the PNG from the temp folder.
  await page.getByRole("button", { name: "Archivo" }).click();
  await page.getByRole("menuitem", { name: /Importar/ }).click();
  const importDialog = page.getByRole("dialog", { name: "Importar" });
  const folder = importDialog.getByRole("textbox", { name: "Carpeta", exact: true });
  await folder.fill(dir);
  await folder.press("Enter");
  await importDialog.getByRole("option", { name: /rojo\.png/ }).click();
  await importDialog.getByRole("button", { name: "Importar", exact: true }).click();
  await expect(importDialog).toBeHidden();
  await expect
    .poll(async () => allNodes(layerNodes((await serverState(mcp, path)).document)).some((n) => n.type === "image"))
    .toBe(true);

  // 2. A rectangle on top, both selected, Ctrl+7.
  const canvas = page.getByRole("img", { name: "Lienzo" });
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.keyboard.press("m");
  await page.mouse.move(cx - 100, cy - 60);
  await page.mouse.down();
  await page.mouse.move(cx, cy, { steps: 5 });
  await page.mouse.move(cx + 100, cy + 60, { steps: 5 });
  await page.mouse.up();
  // The drawn rectangle is selected once the server's event comes back: wait for it, then select all.
  const layers = page.getByRole("tree", { name: "Capas" });
  await expect(layers.getByRole("treeitem", { name: /rect/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("v");
  await blur(page);
  await page.keyboard.press("Control+a");
  await expect(layers.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(2);
  await page.keyboard.press("Control+7");
  await expect
    .poll(async () => layerNodes((await serverState(mcp, path)).document).some((n) => n.type === "group" && n.clip))
    .toBe(true);

  // 3. Text: T, a click away from the mask, type, Esc.
  await page.keyboard.press("t");
  await page.mouse.click(cx + 250, cy - 200);
  await page.keyboard.type("#{{numero}}");
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => allNodes(layerNodes((await serverState(mcp, path)).document)).some((n) => n.type === "text" && n.content === "#{{numero}}"))
    .toBe(true);

  // 4. Variables › + Variable: numero (texto, 07).
  await page.getByRole("button", { name: "Variables", exact: true }).click();
  await page.getByRole("button", { name: "+ Variable" }).click();
  const form = page.getByRole("dialog", { name: "Nueva variable" });
  await form.getByRole("textbox", { name: "Nombre de la variable" }).fill("numero");
  const value = form.getByLabel("Valor inicial");
  await value.fill("07");
  await value.press("Enter");
  await form.getByRole("button", { name: "Agregar" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole("button", { name: "Editar variable numero" })).toBeVisible();
  await page.getByRole("button", { name: "Editar variable numero" }).click();
  const editVar = page.getByRole("dialog", { name: "Editar variable" });
  await expect(editVar.getByLabel("Valor de numero")).toHaveValue("07");
  await editVar.getByRole("button", { name: "Cancelar" }).click();
  await expect(editVar).toBeHidden();
  await blur(page);

  // 5. Pen: three points and a click on the first one closes the path.
  await page.keyboard.press("p");
  const pts = [
    [cx - 400, cy + 150],
    [cx - 300, cy + 150],
    [cx - 350, cy + 250],
  ] as const;
  for (const [x, y] of pts) await page.mouse.click(x, y);
  await page.mouse.click(pts[0][0], pts[0][1]);
  const pathsIn = async () =>
    allNodes(layerNodes((await serverState(mcp, path)).document)).filter((n): n is PathNode => n.type === "path");
  await expect.poll(async () => (await pathsIn()).length).toBe(1);

  // 6. Copy and paste the path (it stays selected after drawing).
  await expect(layers.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press("v");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect.poll(async () => (await pathsIn()).length).toBe(2);

  // 7. Ctrl+S, then Ctrl+E to PDF.
  await expect(page).toHaveTitle("• caja2.vct — Vector");
  await page.keyboard.press("Control+s");
  await expect(page).toHaveTitle("caja2.vct — Vector");
  await page.keyboard.press("Control+e");
  const exportDialog = page.getByRole("dialog", { name: "Exportar" });
  const outFolder = exportDialog.getByRole("textbox", { name: "Carpeta", exact: true });
  await outFolder.fill(dir);
  await outFolder.press("Enter");
  await expect(exportDialog.getByText(/Se exporta a .*caja2\.pdf/)).toBeVisible();
  await exportDialog.getByRole("button", { name: "Exportar", exact: true }).click();
  await expect(exportDialog).toBeHidden();

  const saved = readVct(new Uint8Array(await readFile(path))).document;
  const nodes = allNodes(layerNodes(saved));
  const clip = nodes.find((n): n is GroupNode => n.type === "group" && n.clip);
  expect(clip).toBeDefined();
  expect(clip!.children.some((c) => c.type === "image")).toBe(true);
  expect(clip!.children.some((c) => c.type === "rect")).toBe(true);
  const text = nodes.find((n): n is TextNode => n.type === "text");
  expect(text?.content).toBe("#{{numero}}");
  expect(saved.variables.find((v) => v.name === "numero")).toMatchObject({ type: "text", value: "07" });
  const paths = nodes.filter((n): n is PathNode => n.type === "path");
  expect(paths).toHaveLength(2);
  expect(new Set(paths.map((p) => p.id)).size).toBe(2);
  for (const p of paths) {
    expect(p.subpaths.length).toBeGreaterThanOrEqual(1);
    expect(p.subpaths.every((s) => s.closed)).toBe(true);
  }

  // The PDF exists and its page is the document's (±0.01 mm).
  const info = (await (await fetch(`${server.url}/api/pdf/info?path=${encodeURIComponent(join(dir, "caja2.pdf"))}`)).json()) as {
    pageCount: number;
    pages: { width: number; height: number }[];
  };
  expect(info.pageCount).toBe(1);
  expect(Math.abs(info.pages[0]!.width - saved.page.width)).toBeLessThanOrEqual(MM);
  expect(Math.abs(info.pages[0]!.height - saved.page.height)).toBeLessThanOrEqual(MM);
});

test("3c polish: preferences, context menu, layer drag reorder, continue open pen path and drop PDF", async ({ page }) => {
  const dir = await tmp();
  const path = join(dir, "polish.vct");
  await page.goto(server.url);

  // Create and save a new document.
  await createAndSave(page, dir, "polish", { width: "297", height: "210" });
  const mcp = await McpClient.connect(server);

  // 1. Preferences (Ctrl+,): set arrow step to 2 mm and verify nudge moves by 2 mm.
  await blur(page);
  await page.keyboard.press("Control+,");
  const prefsDlg = page.getByRole("dialog", { name: "Preferencias" });
  await expect(prefsDlg).toBeVisible();
  const nudge = prefsDlg.getByRole("textbox", { name: "Paso de flechas" });
  await nudge.fill("2");
  await nudge.press("Enter");
  await prefsDlg.getByRole("button", { name: "Cerrar" }).click();
  await expect(prefsDlg).toBeHidden();

  // Draw a rectangle in the middle of the canvas.
  const canvas = page.getByRole("img", { name: "Lienzo" });
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.keyboard.press("m");
  await page.mouse.move(cx - 80, cy - 50);
  await page.mouse.down();
  await page.mouse.move(cx + 80, cy + 50, { steps: 5 });
  await page.mouse.up();
  let rect!: RectNode;
  await expect
    .poll(async () => {
      const found = layerNodes((await serverState(mcp, path)).document).find((n): n is RectNode => n.type === "rect");
      if (found) rect = found;
      return found !== undefined;
    })
    .toBe(true);

  const layers = page.getByRole("tree", { name: "Capas" });
  await expect(layers.getByRole("treeitem", { name: /rect/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("v");
  await blur(page);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => {
      const r = layerNodes((await serverState(mcp, path)).document).find((n) => n.id === rect.id);
      return r ? Math.round((r.transform.x - rect.transform.x) * 100) / 100 : 0;
    })
    .toBe(2);

  // 2. Canvas context menu: right-click on the rect and click Duplicar.
  await page.mouse.click(cx, cy, { button: "right" });
  const menu = page.getByRole("menu", { name: "Menú contextual" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: /Duplicar/ }).click();
  await expect
    .poll(async () => layerNodes((await serverState(mcp, path)).document).filter((n) => n.type === "rect").length)
    .toBe(2);

  // 3. Drag-and-drop reorder in LayersPanel: add Capa 2, then drag Capa 1 above Capa 2.
  await page.getByRole("button", { name: "+ Capa" }).click();
  const capa1 = layers.getByRole("treeitem").filter({ hasText: "Capa 1" }).first();
  const capa2 = layers.getByRole("treeitem").filter({ hasText: "Capa 2" }).first();
  await expect(capa2).toBeVisible();
  // By its name: a press on the row's buttons (fold, label color) does not start a drag.
  const b1 = (await capa1.getByText("Capa 1", { exact: true }).boundingBox())!;
  const b2 = (await capa2.boundingBox())!;
  await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height / 2);
  await page.mouse.down();
  await page.mouse.move(b1.x + b1.width / 2, b2.y + 4, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => (await serverState(mcp, path)).document.layers.map((l) => l.name))
    .toEqual(["Capa 2", "Capa 1"]);

  // 4. Pen: draw a 2-point open path + Enter, then continue from its endpoint and close it.
  await page.keyboard.press("p");
  const p1 = [cx - 260, cy - 120] as const;
  const p2 = [cx - 180, cy - 120] as const;
  const p3 = [cx - 220, cy - 40] as const;
  await page.mouse.click(p1[0], p1[1]);
  await page.mouse.click(p2[0], p2[1]);
  await page.keyboard.press("Enter");
  let openPathId = "";
  await expect
    .poll(async () => {
      const p = layerNodes((await serverState(mcp, path)).document).find((n): n is PathNode => n.type === "path");
      if (p) openPathId = p.id;
      return p !== undefined && p.subpaths[0]!.closed === false && p.subpaths[0]!.points.length === 2;
    })
    .toBe(true);

  // Click last point p2 to continue, add p3, then click p1 to close.
  await page.mouse.click(p2[0], p2[1]);
  await page.mouse.click(p3[0], p3[1]);
  await page.mouse.click(p1[0], p1[1]);
  await expect
    .poll(async () => {
      const p = layerNodes((await serverState(mcp, path)).document).find((n): n is PathNode => n.id === openPathId);
      return p !== undefined && p.subpaths[0]!.closed === true && p.subpaths[0]!.points.length === 3;
    })
    .toBe(true);

  // 5. Drop a 1-page PDF onto the canvas: imports directly as a reference node.
  const pdfBytes = Array.from(await exportPdf(createDocument({ width: 100, height: 80 }), { fonts: new FontLibrary(), assets: new Map() }));
  await canvas.evaluate((el, bytes) => {
    const file = new File([new Uint8Array(bytes)], "molde.pdf", { type: "application/pdf" });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 400, clientY: 300 });
    el.parentElement!.dispatchEvent(ev);
  }, pdfBytes);
  await expect
    .poll(async () => layerNodes((await serverState(mcp, path)).document).some((n) => n.type === "reference" && n.name === "molde.pdf"))
    .toBe(true);
});

test("plan 4: hide a panel section, drag a guide from the ruler and change the canvas size", async ({ page }) => {
  const dir = await tmp();
  const path = join(dir, "plan4.vct");
  await page.goto(server.url);
  await createAndSave(page, dir, "plan4", { width: "297", height: "210" });
  const mcp = await McpClient.connect(server);
  const menus = page.getByRole("navigation", { name: "Menú principal" });

  // Ventana: hide Capas; its section header leaves the panel.
  const capas = page.getByRole("button", { name: "Capas", exact: true });
  await expect(capas).toBeVisible();
  await menus.getByRole("button", { name: "Ventana" }).click();
  await page.getByRole("menuitem", { name: /Capas/ }).click();
  await expect(capas).toHaveCount(0);

  // Drag a vertical guide out of the left ruler: it is saved with the document.
  const box = (await page.getByLabel("Lienzo").boundingBox())!;
  const ruler = (await page.locator(".ruler-left").boundingBox())!;
  await page.mouse.move(ruler.x + ruler.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + 200, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await serverState(mcp, path)).document.guides?.length ?? 0).toBe(1);
  expect((await serverState(mcp, path)).document.guides![0]).toMatchObject({ axis: "x" });

  // Imagen › Tamaño del lienzo: 200 x 100.
  await menus.getByRole("button", { name: "Imagen" }).click();
  await page.getByRole("menuitem", { name: /Tamaño del lienzo/ }).click();
  const size = page.getByRole("dialog", { name: "Tamaño del lienzo" });
  await size.getByRole("textbox", { name: "Ancho", exact: true }).fill("200");
  await size.getByRole("textbox", { name: "Alto", exact: true }).fill("100");
  await size.getByRole("textbox", { name: "Alto", exact: true }).blur();
  await size.getByRole("button", { name: "Aceptar" }).click();
  await expect.poll(async () => (await serverState(mcp, path)).document.page).toMatchObject({ width: 200, height: 100 });
});

test("in-RAM new documents, unsaved close prompt, and multi-tab bar above the top ruler", async ({ page }) => {
  const dir = await tmp();
  await page.goto(server.url);

  // 1. Create first document in RAM (no folder picker, marked unsaved).
  await page.getByRole("button", { name: "Nuevo…" }).click();
  const dlg1 = page.getByRole("dialog", { name: "Nuevo documento" });
  await expect(dlg1.getByRole("textbox", { name: "Carpeta", exact: true })).toHaveCount(0);
  await dlg1.getByRole("button", { name: "Crear" }).click();
  await expect(dlg1).toBeHidden();
  await expect(page).toHaveTitle("• Sin título 1 (sin guardar) — Vector");

  // Tab bar sits directly above the top ruler.
  const tabBar = page.getByRole("tablist", { name: "Documentos abiertos" });
  await expect(tabBar).toBeVisible();
  const tabBox = (await tabBar.boundingBox())!;
  const topRulerBox = (await page.locator(".ruler-top").boundingBox())!;
  expect(tabBox.y + tabBox.height).toBeLessThanOrEqual(topRulerBox.y + 1);

  // 2. Create a second in-RAM document via the `+` button in the tab bar (both stay open).
  await tabBar.getByRole("button", { name: "Nuevo documento" }).click();
  const dlg2 = page.getByRole("dialog", { name: "Nuevo documento" });
  await expect(dlg2.getByRole("textbox", { name: "Nombre", exact: true })).toHaveValue("Sin título 2");
  await dlg2.getByRole("button", { name: "Crear" }).click();
  await expect(dlg2).toBeHidden();
  await expect(tabBar.getByRole("tab")).toHaveCount(2);

  // 3. Switch back to Tab 1 and save it to disk via Ctrl+S -> Guardar como.
  await tabBar.getByRole("tab", { name: /Sin título 1/ }).click();
  await expect(page).toHaveTitle("• Sin título 1 (sin guardar) — Vector");
  await page.keyboard.press("Control+s");
  const saveAs = page.getByRole("dialog", { name: "Guardar como" });
  await saveAs.getByRole("textbox", { name: "Carpeta", exact: true }).fill(dir);
  await saveAs.getByRole("textbox", { name: "Carpeta", exact: true }).press("Enter");
  await saveAs.getByRole("textbox", { name: "Nombre", exact: true }).fill("primero");
  await expect(saveAs.getByText(`Se guarda en ${join(dir, "primero.vct")}`)).toBeVisible();
  await saveAs.getByRole("button", { name: "Guardar" }).click();
  await expect(saveAs).toBeHidden();
  await expect(page).toHaveTitle("primero.vct — Vector");

  // 4. Close the unsaved second tab -> prompts "¿Guardar antes de cerrar?" -> No guardar discards it.
  await tabBar.getByRole("button", { name: "Cerrar Sin título 2" }).click();
  const ask = page.getByRole("dialog", { name: "¿Guardar antes de cerrar?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "No guardar" }).click();
  await expect(ask).toBeHidden();
  await expect(tabBar.getByRole("tab")).toHaveCount(1);
  await expect(page).toHaveTitle("primero.vct — Vector");
});

test("a dialog that is leaving lets the page be used, and opens afresh", async ({ page }) => {
  await page.goto(server.url);
  await page.getByRole("button", { name: "Nuevo…" }).click();
  const dialog = page.getByRole("dialog", { name: "Nuevo documento" });
  const name = dialog.getByRole("textbox", { name: "Nombre", exact: true });
  const initial = await name.inputValue();
  await name.fill("escrito y cancelado");

  // Within one task, so that the exit animation is surely running.
  const during = await page.evaluate(async () => {
    const el = document.querySelector<HTMLDialogElement>("dialog.dlg")!;
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Cancelar")!.click();
    while (!el.hasAttribute("data-closing")) await new Promise(requestAnimationFrame);
    const animating = el.getAnimations().length > 0;
    const modal = el.matches(":modal");
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith("Nuevo…"))!.click();
    return { animating, modal };
  });
  expect(during).toEqual({ animating: true, modal: false });
  await expect(name).toHaveValue(initial);
  await expect(page.locator("dialog.dlg")).toHaveCount(1);
  expect(await page.locator("dialog.dlg").evaluate((el) => el.matches(":modal"))).toBe(true);
});

test("floating toolbar: image → Calcar…, follows the view, hides under a dialog", async ({ page }) => {
  const dir = await tmp();
  const path = join(dir, "barra.vct");
  await copyFile(redPng, join(dir, "rojo.png"));
  await page.goto(server.url);
  await createAndSave(page, dir, "barra", { width: "297", height: "210" });
  const mcp = await McpClient.connect(server);

  await page.keyboard.press("Control+i");
  const importDialog = page.getByRole("dialog", { name: "Importar" });
  const folder = importDialog.getByRole("textbox", { name: "Carpeta", exact: true });
  await folder.fill(dir);
  await folder.press("Enter");
  await importDialog.getByRole("option", { name: /rojo\.png/ }).click();
  await importDialog.getByRole("button", { name: "Importar", exact: true }).click();
  await expect(importDialog).toBeHidden();
  const imageNode = async () =>
    allNodes(layerNodes((await serverState(mcp, path)).document)).find((n) => n.type === "image") as
      | (SceneNode & { width: number; height: number })
      | undefined;
  await expect.poll(async () => (await imageNode()) !== undefined).toBe(true);
  const image = (await imageNode())!;
  // Big enough to see, away from the page's edges.
  const sized = await mcp.request({ op: "updateNode", path, id: image.id, patch: { width: 80, height: 40, transform: { x: 100, y: 60 } } });
  expect(sized.ok).toBe(true);

  const canvas = page.getByRole("img", { name: "Lienzo" });
  const stage = (await canvas.boundingBox())!;
  await page.keyboard.press("v");
  await page.keyboard.press("Control+1");
  await page.mouse.click(stage.x + 5, stage.y + stage.height - 5);
  await blur(page);
  await page.keyboard.press("Control+a");

  const bar = page.getByRole("toolbar", { name: "Acciones del objeto" });
  await expect(bar).toBeVisible();
  const at = (await bar.boundingBox())!;
  expect(at.x).toBeGreaterThanOrEqual(stage.x);
  expect(at.x + at.width).toBeLessThanOrEqual(stage.x + stage.width);
  expect(at.y + at.height).toBeLessThanOrEqual(stage.y + stage.height);

  // Its middle, 12 px up, is the image's bottom edge: a click just above it picks the image.
  await page.mouse.click(stage.x + 5, stage.y + stage.height - 5);
  await expect(bar).toBeHidden();
  await page.mouse.click(at.x + at.width / 2, at.y - 12 - 6);
  await expect(bar).toBeVisible();

  // It follows the view.
  await page.mouse.move(stage.x + 60, stage.y + 60);
  await page.mouse.wheel(0, 50);
  await expect.poll(async () => Math.round(at.y - (await bar.boundingBox())!.y)).toBe(50);

  // One click opens the dialog, and nothing is left over it.
  await bar.getByRole("button", { name: "Calcar…" }).click();
  const dialog = page.getByRole("dialog", { name: "Calco de imagen" });
  await expect(dialog).toBeVisible();
  await expect(bar).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toBeHidden();
  await expect(bar).toBeVisible();

  // Opened with the keyboard, the dialog gives the focus back to its button.
  await bar.getByRole("button", { name: "Calcar…" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(bar.getByRole("button", { name: "Calcar…" })).toBeFocused();
  await blur(page);

  // Dragged by its handle, it stays there.
  const grip = (await bar.getByRole("button", { name: "Mover la barra" }).boundingBox())!;
  await page.mouse.move(grip.x + 8, grip.y + 14);
  await page.mouse.down();
  await page.mouse.move(grip.x + 108, grip.y + 94, { steps: 4 });
  await page.mouse.up();
  const pinned = (await bar.boundingBox())!;
  await page.mouse.move(stage.x + 60, stage.y + 60);
  await page.mouse.wheel(0, 50);
  await page.waitForTimeout(100);
  expect((await bar.boundingBox())!.y).toBeCloseTo(pinned.y, 0);
  await bar.getByRole("button", { name: "Mover la barra" }).dblclick();
  await expect.poll(async () => Math.round((await bar.boundingBox())!.y - pinned.y)).not.toBe(0);
});

test("floating toolbar: a text's bold, size and colour are saved, and undo one by one", async ({ page }) => {
  const dir = await tmp();
  const path = join(dir, "texto.vct");
  await page.goto(server.url);
  await createAndSave(page, dir, "texto", { width: "297", height: "210", mode: "RGB" });
  const mcp = await McpClient.connect(server);
  const canvas = page.getByRole("img", { name: "Lienzo" });
  const stage = (await canvas.boundingBox())!;
  const at = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
  const textNode = async () =>
    allNodes(layerNodes((await serverState(mcp, path)).document)).find((n): n is TextNode => n.type === "text");

  await page.keyboard.press("t");
  await page.mouse.click(at.x, at.y);
  await page.keyboard.type("Hola");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await textNode())?.content).toBe("Hola");
  const before = (await textNode())!;

  // Touch it with Seleccionar.
  await page.keyboard.press("v");
  await page.mouse.click(stage.x + 5, stage.y + stage.height - 5);
  const bar = page.getByRole("toolbar", { name: "Acciones del objeto" });
  await expect(bar).toHaveCount(0);
  await page.keyboard.press("Control+a");
  await expect(bar).toBeVisible();

  await bar.getByRole("button", { name: "Negrita" }).click();
  await expect(bar.getByRole("button", { name: "Negrita" })).toHaveAttribute("aria-pressed", "true");
  await bar.getByRole("button", { name: "Aumentar tamaño" }).click();
  await expect(bar.getByRole("textbox", { name: "Tamaño" })).toHaveValue(String(before.font.size + 1));
  await bar.getByRole("button", { name: "Color del texto" }).click();
  const picker = page.getByRole("dialog", { name: "Color de relleno" });
  await expect(bar).toHaveCount(0);
  const hex = picker.getByRole("textbox", { name: /hex/i });
  await hex.fill("#cc2200");
  await hex.press("Tab");
  await picker.getByRole("button", { name: "Aplicar" }).click();
  await expect(bar).toBeVisible();
  await expect.poll(async () => (await textNode())!.style.fill).toMatchObject({ space: "rgb", r: 204, g: 34, b: 0 });

  await page.keyboard.press("Control+s");
  await expect(page).toHaveTitle("texto.vct — Vector");
  const saved = allNodes(layerNodes(readVct(new Uint8Array(await readFile(path))).document)).find((n): n is TextNode => n.type === "text")!;
  expect(saved.font.weight).toBeGreaterThanOrEqual(600);
  expect(saved.font.size).toBe(before.font.size + 1);
  expect(saved.style.fill).toMatchObject({ r: 204, g: 34, b: 0 });

  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z");
  await expect.poll(async () => { const t = (await textNode())!; return { font: t.font, style: t.style }; }).toEqual({ font: before.font, style: before.style });

  // A size typed and not confirmed is kept when the user clicks away on the canvas.
  await bar.getByRole("textbox", { name: "Tamaño" }).fill("40");
  await page.mouse.click(stage.x + 5, stage.y + stage.height - 5);
  await expect(bar).toHaveCount(0);
  await expect.poll(async () => (await textNode())!.font.size).toBe(40);
});

test("volume: draw, give it a height, create the linked isometric view; editing the original redraws it", async ({ page }, info) => {
  const dir = await tmp();
  const path = join(dir, "pieza.vct");
  await page.goto(server.url);
  await createAndSave(page, dir, "pieza");
  const mcp = await McpClient.connect(server);
  const nodes = async () => layerNodes((await serverState(mcp, path)).document);
  const view = async () => (await nodes()).find((n): n is GroupNode => n.type === "group" && n.isoView !== undefined);
  const wall = async () => {
    const solid = (await view())?.children[0] as GroupNode | undefined;
    const face = solid?.children.find((c) => c.name === "Cara") as PathNode | undefined;
    const ys = face?.subpaths.flatMap((s) => s.points.map((p) => p.y)) ?? [0];
    return Math.max(...ys) - Math.min(...ys);
  };

  const canvas = page.getByRole("img", { name: "Lienzo" });
  const box = (await canvas.boundingBox())!;
  const at = { x: box.x + box.width / 2 - 200, y: box.y + box.height / 2 };
  await page.keyboard.press("m");
  await page.mouse.move(at.x - 60, at.y - 60);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await nodes()).length).toBe(1);

  await page.getByRole("button", { name: "Volumen", exact: true }).first().click();
  const height = page.getByRole("textbox", { name: "Altura", exact: true });
  await height.fill("20");
  await height.press("Enter");
  await expect.poll(async () => ((await nodes())[0] as RectNode).extrude?.height).toBe(20);
  await page.getByRole("button", { name: "Crear vista isométrica" }).click();
  await expect.poll(async () => (await view()) !== undefined).toBe(true);
  const before = await wall();

  // The new view is selected: its controls show, and they redraw it.
  await page.getByRole("button", { name: "Ver desde abajo a la izquierda" }).click();
  await expect.poll(async () => (await view())!.isoView!.corner).toBe("sw");
  await info.attach("vista", { body: await page.screenshot(), contentType: "image/png" });

  const rect = (await nodes()).find((n) => n.type === "rect")!;
  await mcp.request({ op: "updateNode", path, id: rect.id, patch: { extrude: { height: 35, base: 0 } } });
  expect((await wall()) - before).toBeCloseTo(15, 2);
  await blur(page);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => Math.abs((await wall()) - before) < MM).toBe(true);
});

test("3D view: the plan tilts without editing the document; click selects, arrows turn, back to the same plan", async ({ page }, info) => {
  const dir = await tmp();
  const path = join(dir, "caja.vct");
  await page.goto(server.url);
  await createAndSave(page, dir, "caja");
  const mcp = await McpClient.connect(server);
  const layer = (await serverState(mcp, path)).document.layers[0]!.id;
  const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
  const fill = (r: number, g: number, b: number) => ({ fill: { space: "rgb", r, g, b, a: 1 }, stroke: null });
  const add = (node: unknown) => mcp.request({ op: "createNode", path, parentId: layer, node });
  await add({ type: "rect", transform: at(60, 60), width: 80, height: 60, style: fill(230, 120, 60), extrude: { height: 40, base: 0 } });
  await add({ type: "ellipse", transform: at(85, 75), width: 30, height: 30, style: fill(255, 230, 120) });
  await add({ type: "ellipse", transform: at(170, 80), width: 40, height: 40, style: fill(70, 130, 220), extrude: { height: 60, base: 0 } });
  await expect.poll(async () => layerNodes((await serverState(mcp, path)).document).length).toBe(3);
  const before = JSON.stringify((await serverState(mcp, path)).document);

  const canvas = page.getByRole("img", { name: "Lienzo" });
  // The canvas' own pixels: a screenshot would include the notices over it.
  const shot = () => canvas.evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  await page.mouse.move(5, 5);
  await page.waitForTimeout(200);
  const plan = await shot();
  await blur(page);
  await page.keyboard.press("Shift+3");
  await page.waitForTimeout(280);
  await info.attach("a mitad", { body: await page.screenshot(), contentType: "image/png" });
  await page.waitForTimeout(700);
  await info.attach("isometrica", { body: await page.screenshot(), contentType: "image/png" });
  const button = page.getByRole("button", { name: "Vista 3D", exact: true });
  await expect(button).toHaveAttribute("aria-pressed", "true");
  expect((await shot()) === plan).toBe(false);

  // The middle of the view is the middle of the sheet: the box is up there, to its left.
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 - 30);
  await info.attach("elegida", { body: await page.screenshot(), contentType: "image/png" });
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(700);
  await info.attach("girada", { body: await page.screenshot(), contentType: "image/png" });
  expect(JSON.stringify((await serverState(mcp, path)).document)).toBe(before);

  // Dragging X in the properties moves the box live, without an edit; Esc puts it back and stays in 3D.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(200);
  const still = await shot();
  const grip = (await page.getByRole("group", { name: "Transformar" }).locator(".prefix", { hasText: "X" }).boundingBox())!;
  const [gx, gy] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 40, gy, { steps: 5 });
  await page.waitForTimeout(150);
  await info.attach("moviendo X", { body: await page.screenshot(), contentType: "image/png" });
  expect((await shot()) === still).toBe(false);
  expect(JSON.stringify((await serverState(mcp, path)).document)).toBe(before);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(150);
  expect((await shot()) === still).toBe(true);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  expect(JSON.stringify((await serverState(mcp, path)).document)).toBe(before);

  // Released, it is one edit; undone, everything is as before.
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 40, gy, { steps: 5 });
  await page.mouse.up();
  const boxX = async () => layerNodes((await serverState(mcp, path)).document)[0]!.transform.x;
  await expect.poll(boxX).toBe(100);
  await blur(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(boxX).toBe(60);

  // Dragged on the canvas, the box slides over the sheet; one edit on release.
  const grab = { x: box.x + box.width / 2 + 40, y: box.y + box.height / 2 - 10 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x - 60, grab.y + 50, { steps: 6 });
  await page.waitForTimeout(150);
  await info.attach("arrastrando", { body: await page.screenshot(), contentType: "image/png" });
  expect(await boxX()).toBe(60);
  await page.mouse.up();
  await expect.poll(boxX).not.toBe(60);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(boxX).toBe(60);

  // Raised with the Elevación field, it shows its shadow and lines on the sheet.
  await page.getByRole("button", { name: "Volumen" }).first().click();
  const raise = page.getByRole("textbox", { name: "Elevación" });
  await raise.fill("50");
  await page.waitForTimeout(200);
  await info.attach("elevada", { body: await page.screenshot(), contentType: "image/png" });
  await raise.press("Escape");
  await blur(page);

  await page.keyboard.press("Escape");
  await page.waitForTimeout(900);
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await page.mouse.click(box.x + 8, box.y + box.height - 8);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(200);
  expect((await shot()) === plan).toBe(true);

  // The same from the canvas' button.
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("m");
  await expect(button).toHaveAttribute("aria-pressed", "false");
});
