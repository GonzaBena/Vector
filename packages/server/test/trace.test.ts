import { createCanvas } from "@napi-rs/canvas";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findNode, type GroupNode } from "@vector/core";
import { SystemFonts, Workspace } from "../src";

const tmp = mkdtempSync(join(tmpdir(), "vector-trace-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Draws a crisp 128x128 transparent PNG logo: red outer ring with transparent hole + blue badge. */
async function makeLogoPng(filePath: string): Promise<string> {
  const canvas = createCanvas(128, 128);
  const ctx = canvas.getContext("2d");
  // Transparent background by default
  ctx.fillStyle = "#b81d1d";
  ctx.fillRect(12, 12, 64, 64);
  ctx.clearRect(28, 28, 32, 32); // transparent hole inside red square
  ctx.fillStyle = "#f0d020";
  ctx.beginPath();
  ctx.arc(92, 92, 24, 0, Math.PI * 2);
  ctx.fill();
  const buf = await canvas.encode("png");
  writeFileSync(filePath, buf);
  return filePath;
}

describe("VTracer image trace (server)", () => {
  it("traces a transparent multi-color logo across modes, presets, CMYK, and undo/redo", async () => {
    const imgPath = await makeLogoPng(join(tmp, "logo.png"));
    const docPath = join(tmp, "box.vct");

    const ws = new Workspace({ systemFonts: new SystemFonts([]) });
    await ws.handle({ op: "create", path: docPath, name: "Caja", width: 200, height: 150, colorMode: "cmyk" });
    const imp = await ws.handle({ op: "importImage", path: docPath, imagePath: imgPath, x: 20, y: 30, width: 60 });
    const imageId = imp.ids![0]!;

    // 1. Read-only preview in color mode
    const preview = await ws.tracePreview(docPath, imageId, {
      preset: "colors_6",
      ignoreWhite: true,
    });
    expect(preview.width).toBeCloseTo(60, 2);
    expect(preview.height).toBeCloseTo(60, 2);
    expect(preview.stats.pathCount).toBeGreaterThanOrEqual(2);
    expect(preview.stats.subpathCount).toBeGreaterThanOrEqual(3); // outer + hole + circle
    expect(preview.stats.colors.length).toBeGreaterThanOrEqual(2);
    expect(preview.svg).toContain("<svg");
    expect(preview.svg).toContain("<path");

    // 2. Preview in silhouette mode (alpha-aware -> black shapes on transparent bg, NOT full-frame box)
    const sil = await ws.tracePreview(docPath, imageId, { preset: "silhouette" });
    expect(sil.stats.pathCount).toBeGreaterThanOrEqual(1);
    expect(sil.stats.colors).toEqual(["#000000"]);

    // 3. Preview in grayscale + watershed
    const gray = await ws.tracePreview(docPath, imageId, { preset: "grayscale" });
    expect(gray.stats.pathCount).toBeGreaterThanOrEqual(2);

    const wshed = await ws.tracePreview(docPath, imageId, {
      mode: "color",
      clustering: "watershed",
      watershedDetail: 128,
      ignoreWhite: true,
    });
    expect(wshed.stats.pathCount).toBeGreaterThanOrEqual(2);

    // 4. Commit traceImage with sourceAction: "hide" & groupByColor: true
    const traced = await ws.handle({
      op: "traceImage",
      path: docPath,
      nodeId: imageId,
      options: { preset: "colors_6", ignoreWhite: true, groupByColor: true, sourceAction: "hide" },
    });
    expect(traced.groupId).toBeTruthy();
    expect(traced.stats.pathCount).toBeGreaterThanOrEqual(2);

    const st1 = await ws.handle({ op: "state", path: docPath });
    const srcAfter = findNode(st1.document, imageId)?.node;
    expect(srcAfter?.visible).toBe(false);

    const group = findNode(st1.document, traced.groupId)?.node as GroupNode | undefined;
    expect(group?.type).toBe("group");
    expect(group?.transform.x).toBe(20);
    expect(group?.transform.y).toBe(30);
    expect(group?.children.length).toBeGreaterThanOrEqual(2);
    // Grouped by color -> child groups contain CMYK paths
    const firstColorGroup = group?.children[0];
    expect(firstColorGroup?.type).toBe("group");
    if (firstColorGroup?.type === "group") {
      const firstPath = firstColorGroup.children[0];
      expect(firstPath?.type).toBe("path");
      if (firstPath?.type === "path") {
        expect(firstPath.style.fill?.space).toBe("cmyk");
      }
    }

    // 5. Undo reverts both group creation and image hiding in a single step
    await ws.handle({ op: "undo", path: docPath });
    const stUndo = await ws.handle({ op: "state", path: docPath });
    expect(findNode(stUndo.document, traced.groupId)).toBeNull();
    expect(findNode(stUndo.document, imageId)?.node.visible).toBe(true);

    // 6. Commit with sourceAction: "delete" replaces image cleanly
    const tracedDel = await ws.handle({
      op: "traceImage",
      path: docPath,
      nodeId: imageId,
      options: { preset: "logo_bw", sourceAction: "delete" },
    });
    const stDel = await ws.handle({ op: "state", path: docPath });
    expect(findNode(stDel.document, imageId)).toBeNull();
    expect(findNode(stDel.document, tracedDel.groupId)?.node.type).toBe("group");

    await ws.closeAll();
  });
});
