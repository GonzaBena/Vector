/// <reference types="node" />
/**
 * The editor end to end, in the system's Chromium: build the editor, serve it on a free port, create
 * a CMYK document with *Nuevo*, draw a rectangle, move it 10 mm, set its fill's M to 80 and save
 * with Ctrl+S; the `.vct` on disk has it. Then an MCP client creates an ellipse that the editor
 * shows (layers panel, "Claude editó") and Ctrl+Z in the editor takes it out for the MCP too.
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { readVct, type RectNode, type SceneNode, type VectorDocument } from "@vector/core";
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

test("draw, move, color and save a rectangle; Claude's edit shows up and Ctrl+Z takes it out", async ({ page }) => {
  const dir = await tmp();
  const path = join(dir, "caja.vct");
  await page.goto(server.url);

  // 1. Nuevo: CMYK, 297 × 210 mm, in the temp folder.
  await page.getByRole("button", { name: "Nuevo…" }).click();
  const dialog = page.getByRole("dialog", { name: "Nuevo documento" });
  await dialog.getByRole("textbox", { name: "Nombre", exact: true }).fill("caja");
  await dialog.getByRole("textbox", { name: "Ancho", exact: true }).fill("297");
  await dialog.getByRole("textbox", { name: "Alto", exact: true }).fill("210");
  await dialog.getByRole("button", { name: "CMYK" }).click();
  await dialog.getByRole("textbox", { name: "Carpeta", exact: true }).fill(dir);
  await dialog.getByRole("textbox", { name: "Carpeta", exact: true }).press("Enter");
  await expect(dialog.getByText(/Se crea .*caja\.vct/)).toBeVisible();
  await dialog.getByRole("button", { name: "Crear" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveTitle("caja.vct — Vector");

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

  // 6. Claude creates an ellipse: the layers panel shows it, with the "Claude editó" notice.
  const res = await mcp.request({
    op: "createNode",
    path,
    node: { type: "ellipse", name: "óvalo", transform: { x: 20, y: 20 }, width: 40, height: 25 },
  });
  expect(res.ok).toBe(true);
  const ellipseId = (res.result as { ids: string[] }).ids[0]!;
  await expect(layers.getByRole("treeitem").filter({ hasText: "óvalo" })).toBeVisible();
  await expect(page.locator(".ai-pill")).toContainText("Claude editó");

  // 7. Ctrl+Z in the editor takes it out; the MCP sees it gone.
  await blur(page);
  await page.keyboard.press("Control+z");
  await expect(layers.getByRole("treeitem").filter({ hasText: "óvalo" })).toHaveCount(0);
  const after = await mcp.request({ op: "summary", path });
  expect(after.ok).toBe(true);
  expect(JSON.stringify(after.result)).not.toContain(ellipseId);
  expect(JSON.stringify(after.result)).toContain(drawn.id);
});
