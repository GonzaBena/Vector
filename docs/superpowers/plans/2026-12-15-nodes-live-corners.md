# Nodos como en Illustrator (rectángulos) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Nodes tool (A) edits a rectangle's nodes directly, converting it to a path on the first real edit (one undo step), and shows corner widgets that change the rectangle's live per-corner radius.

**Architecture:** Core learns to treat a rect without size bindings as node-editable. Its `write` of edited subpaths becomes `deleteNode` + `createNode` of the path with the same id and index, the same pair `toPathCommands` emits. So every existing node command (move, handle, insert, delete, kind) converts on first use with no change in the editor's gestures. A new core module computes corner widget positions and radius commands. The editor's Nodes tool draws and drags the widgets.

**Tech Stack:** TypeScript (strict, noUncheckedIndexedAccess), vitest, React 19 editor, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-15-nodes-live-corners-design.md`

## Global Constraints

- Only rectangles. Ellipses keep today's behavior: the `CONVERT_HINT` notice, no automatic conversion, no widgets. Lines keep editing their nodes as today. Paths have no widgets.
- A rect with a `width`, `height` or `radius` binding is not node-editable: it shows `CONVERT_HINT` and never converts by itself.
- A rect with a `radius` binding shows no corner widgets.
- Conversion and the edit are one operation, with the edit's label (`Nodos`, `Agregar nodo`, `Eliminar nodos`, `Tipo de nodo`). One Ctrl+Z restores the rect.
- Looking at or selecting nodes never converts.
- Corner widgets appear only in the Nodes tool, never in Select.
- Widgets go on the selected corners, or on all four when none of the rect's nodes is selected. A corner counts as selected when any of its nodes is selected.
- Dragging a widget toward the center increases the radius. All affected corners get the same radius, clamped to `[0, min(width, height) / 2]`. The preview is live, the commit is one `updateNode` with label `Radio`, and Esc cancels.
- Widget: hollow circle, 7 px diameter, stroke `#4c8dff` (the existing `ACCENT`), white fill. It sits inside the corner, at local offset `(max(r, m), max(r, m))` from the corner along the inward axes, where `r` is the effective (clamped) radius and `m = 12 px` converted to mm at the current zoom.
- Radius tuple order is `[tl, tr, br, bl]` (`RectNode.radius`, `geometry/shapes.ts`).
- "Convertir a trayecto" (Ctrl+Shift+O) stays.
- Use pnpm, never npm or yarn.

## Review Focus

1. **Rotated or scaled rect, or rect inside a transformed group:** widgets sit on the visible corners, and dragging toward the visible center increases the radius. Tested in Task 2, `cornerWidgets`/`dragRadius` with rotation 90 and scaleX 2.
2. **Stored radius larger than half the shorter side** (the renderer clamps it): the widget is drawn at the effective radius, and a drag starts from it, not from the stored value. Tested in Task 2.
3. **One Ctrl+Z after the first drag on a rect node** brings back the rect with its radius intact. Tested in Task 3 by checking that a single exec holds both the delete and create commands.
4. **Node selection across the conversion:** nodes selected on the rect stay selected after it becomes a path, because the ids and refs are the same. Tested in Task 3.
5. **Rect with a radius binding but no width or height binding:** its nodes are not editable, `CONVERT_HINT` shows, and there are no widgets. Tested in Tasks 1 and 4.

---

### Task 1: Core: rects are node-editable and convert on write

**Files:**
- Modify: `packages/core/src/edit/path.ts` (`editable`, its `write`, and the four callers at lines ~230, 263, 330 and 379)
- Modify: `packages/core/src/index.ts` (export `editsAsPath`)
- Test: `packages/core/test/edit-path.test.ts` (new `describe("rects edited as paths")`)

**Interfaces:**
- Produces: `editsAsPath(doc: VectorDocument, id: string): boolean`. True for path and line nodes, and for rect nodes without a `width`, `height` or `radius` binding. Locking is not checked here; the editor checks it.
- Produces: `nodePositions`, `pathHit`, `moveNodesCommands`, `moveHandleCommands`, `insertNodeCommands`, `deleteNodesCommands` and `setNodeKindCommands` now accept such a rect id. Its nodes are the ones `toPathNode(rect)` gives: radius 0 gives four nodes, refs `{0,0}`..`{0,3}`, which are tl, tr, br, bl. Every command list that changes a rect is `[{type:"deleteNode", id}, {type:"createNode", parentId, index, node: <path with the new subpaths>}]`, with the same id and the same index in the parent.

- [ ] **Step 1: Write the failing tests**

```ts
describe("rects edited as paths", () => {
  const setup = (bindings: Binding[] = []) => {
    const doc = createDocument();
    const rect = createRect({ name: "r", width: 40, height: 20, transform: { x: 10, y: 10, rotation: 0, scaleX: 1, scaleY: 1 }, bindings });
    doc.layers[0]!.children = [createRect({ name: "before" }), rect];
    return { doc, rect };
  };
  it("editsAsPath: rect yes, rect with width/height/radius binding no, ellipse no", () => {
    const { doc, rect } = setup();
    expect(editsAsPath(doc, rect.id)).toBe(true);
    for (const property of ["width", "height", "radius"] as const) {
      const b = setup([{ property, variable: "v" }]);
      expect(editsAsPath(b.doc, b.rect.id)).toBe(false);
    }
    const e = createEllipse({});
    doc.layers[0]!.children.push(e);
    expect(editsAsPath(doc, e.id)).toBe(false);
  });
  it("nodePositions of a square-cornered rect: four corners tl,tr,br,bl in page mm", () => {
    const { doc, rect } = setup();
    expect(nodePositions(doc, rect.id).map((n) => n.p)).toEqual([{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 30 }, { x: 10, y: 30 }]);
  });
  it("moving a node replaces the rect with a path: same id, same index, one deleteNode + one createNode", () => {
    const { doc, rect } = setup();
    const cmds = moveNodesCommands(doc, rect.id, [{ subpath: 0, point: 1 }], 5, 0);
    expect(cmds.map((c) => c.type)).toEqual(["deleteNode", "createNode"]);
    const after = cmds.reduce(applyCommand, doc);
    const f = findNode(after, rect.id)!;
    expect(f.node.type).toBe("path");
    expect(f.index).toBe(1);
    expect(nodePositions(after, rect.id)[1]!.p).toEqual({ x: 55, y: 10 });
  });
  it("insert, delete, handle and kind commands also convert a rect", () => {
    const { doc, rect } = setup();
    expect(insertNodeCommands(doc, rect.id, 0, 0, 0.5).commands[0]!.type).toBe("deleteNode");
    expect(deleteNodesCommands(doc, rect.id, [{ subpath: 0, point: 0 }])[0]!.type).toBe("deleteNode");
    expect(setNodeKindCommands(doc, rect.id, [{ subpath: 0, point: 0 }], "smooth")[0]!.type).toBe("deleteNode");
  });
  it("a command that changes nothing on a rect returns [] (no conversion)", () => {
    const { doc, rect } = setup();
    expect(moveNodesCommands(doc, rect.id, [{ subpath: 0, point: 0 }], 0, 0)).toEqual([]);
  });
});
```

Use the existing `applyCommand` signature from `../src/commands/apply`. If it is not `(doc, cmd) => doc`, adapt the reduce to the real signature and keep the assertions.

- [ ] **Step 2: Run, expect FAIL**

Run: `pnpm --filter @vector/core test -- edit-path`
Expected: FAIL, because `editsAsPath` is not exported and the rect returns no nodes.

- [ ] **Step 3: Implement**

- In `editable`, accept `rect` when `editsAsPath` is true, with `path = toPathNode(rect)`.
- `write(subpaths)` returns `Command[]`:
  - for a path: `[updateNode {subpaths}]`;
  - for a line: `[updateNode {points}]`;
  - for a rect: `[deleteNode, createNode {parentId: f.parent.id, index: f.index, node: {...toPathNode(rect), subpaths}}]`.
- The four callers spread `write`'s result.
- Export `editsAsPath` from `index.ts`.

- [ ] **Step 4: Run, expect PASS**

Run: `pnpm --filter @vector/core test && pnpm --filter @vector/core typecheck`
Expected: all pass, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): rects without size bindings are edited as paths, converting on the first change"
```

---

### Task 2: Core: corner widgets and the radius drag

**Files:**
- Create: `packages/core/src/edit/corners.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/edit-corners.test.ts`

**Interfaces:**
- Consumes: `NodeRef` from `edit/path.ts`; `nodeWorldMatrix`, `applyToPoint`, `invert` from geometry.
- Produces:
  - `type Corner = 0 | 1 | 2 | 3`: tl, tr, br, bl, the same order as `RectNode.radius`.
  - `rectCornerOf(rect: RectNode, ref: NodeRef): Corner`: the box corner nearest to the node's local position in `toPathNode(rect)`.
  - `effectiveRadius(rect: RectNode, c: Corner): number`: `clamp(rect.radius[c], 0, min(w, h) / 2)`.
  - `cornerWidgets(doc: VectorDocument, id: string, corners: readonly Corner[], minLocal: number): { corner: Corner; p: Point }[]`. `p` is the page position of local `corner + inward * max(effectiveRadius, minLocal)` on each axis. Returns `[]` when `id` is not a rect or has a `radius` binding.
  - `dragRadius(doc: VectorDocument, id: string, grabbed: Corner, start: number, deltaPage: Point): number`. Converts the delta to local with the inverse of the world matrix's linear part (no translation), takes `r = start + (dx·sx + dy·sy) / 2` with `(sx, sy)` the inward signs of `grabbed`, and clamps to `[0, min(w, h) / 2]`.
  - `cornerRadiusCommands(doc: VectorDocument, id: string, corners: readonly Corner[], r: number): Command[]`: one `updateNode` with `radius` patched on those corners. Returns `[]` when nothing changes, or when the rect has a `radius` binding.

- [ ] **Step 1: Write the failing tests** (`edit-corners.test.ts`)

```ts
// rect 40×20 at (10,10), no rotation, radius [0,0,0,0] unless stated
it("rectCornerOf maps toPathNode refs to tl,tr,br,bl, also with rounded corners", () => {
  expect([0, 1, 2, 3].map((point) => rectCornerOf(rect, { subpath: 0, point }))).toEqual([0, 1, 2, 3]);
  const round = { ...rect, radius: [5, 5, 5, 5] as [number, number, number, number] };
  // 8 nodes: each corner contributes two; both map to that corner
  expect(toPathNode(round).subpaths[0]!.points.map((_, point) => rectCornerOf(round, { subpath: 0, point })).sort()).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
});
it("cornerWidgets: inside each corner at max(r, minLocal)", () => {
  expect(cornerWidgets(doc, rect.id, [0, 2], 3)).toEqual([{ corner: 0, p: { x: 13, y: 13 } }, { corner: 2, p: { x: 47, y: 27 } }]);
});
it("cornerWidgets uses the effective radius when the stored one is too large", () => {
  // radius [50,0,0,0] on a 40×20 rect → effective 10
  expect(cornerWidgets(docWith({ radius: [50, 0, 0, 0] }), id, [0], 3)[0]!.p).toEqual({ x: 20, y: 20 });
});
it("cornerWidgets is [] for a rect with a radius binding, and for a non-rect", () => { /* … */ });
it("dragRadius: toward the center grows, outward shrinks, clamped to [0, 10]", () => {
  expect(dragRadius(doc, id, 0, 0, { x: 4, y: 4 })).toBe(4);
  expect(dragRadius(doc, id, 2, 0, { x: -4, y: -4 })).toBe(4); // br: inward is −x −y
  expect(dragRadius(doc, id, 0, 4, { x: -10, y: -10 })).toBe(0);
  expect(dragRadius(doc, id, 0, 0, { x: 100, y: 100 })).toBe(10);
});
it("dragRadius and cornerWidgets follow rotation 90 and scaleX 2", () => {
  // transform {x:10,y:10,rotation:90,scaleX:2,scaleY:1}: assert widget p for corner 0 equals
  // applyToPoint(nodeWorldMatrix(doc,id), {x:3,y:3}), and that the page delta mapping to local (+2,+2)
  // gives dragRadius === 2. Compute that page delta with the world matrix's linear part.
});
it("cornerRadiusCommands patches only the given corners; [] when unchanged or radius-bound", () => {
  expect(cornerRadiusCommands(doc, id, [0, 3], 4)).toEqual([{ type: "updateNode", id, patch: { radius: [4, 0, 0, 4] } }]);
  expect(cornerRadiusCommands(doc, id, [1], 0)).toEqual([]);
});
```

Use the `updateNode` command shape from `packages/core/src/commands/types.ts`. If its patch field is named differently, keep the meaning and use the real name.

- [ ] **Step 2: Run, expect FAIL**

Run: `pnpm --filter @vector/core test -- edit-corners`
Expected: FAIL, because the module does not exist.

- [ ] **Step 3: Implement `corners.ts`** with the signatures above, and export them from `index.ts`.

- [ ] **Step 4: Run, expect PASS**

Run: `pnpm --filter @vector/core test && pnpm --filter @vector/core typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): rect corner widgets and radius drag"
```

---

### Task 3: Editor: the Nodes tool edits rect nodes directly

**Files:**
- Modify: `packages/editor/src/tools/nodes.ts`:
  - `editsNodes` uses `editsAsPath(doc, id) && isEditable(doc, id)`;
  - the hint is shown when a selected node is an ellipse, or a rect for which `editsAsPath` is false.
- Modify: `packages/editor/src/tools/nodes-overlay.ts`: a rect's outline subpath is closed.
- Test: `packages/editor/test/nodes-tool.test.ts`

**Interfaces:**
- Consumes: `editsAsPath`, plus the node commands of Task 1, from `@vector/core`.
- Produces: no new exports. `CONVERT_HINT` stays exported with the same text.

- [ ] **Step 1: Write the failing tests** (the setup already has a `rect` at (100,100))

```ts
it("with a rect selected it shows its nodes and no hint", () => {
  selection.set([rect.id]);
  const o = tool.overlay!(ctx)!;
  expect(o.hint).toBeUndefined();
  expect(o.nodes).toHaveLength(4);
});
it("with an ellipse, or a rect with a width binding, selected it shows the convert hint", () => { /* both cases */ });
it("selecting rect nodes does not convert it", async () => {
  selection.set([rect.id]);
  click(rectCorner(0));
  expect(findNode(fake.doc, rect.id)!.node.type).toBe("rect");
  expect(fake.execs).toHaveLength(0);
});
it("dragging a rect node converts it in one exec labelled Nodos", async () => {
  selection.set([rect.id]);
  await drag(rectCorner(1), { x: rectCorner(1).x + 5, y: rectCorner(1).y });
  expect(fake.execs).toHaveLength(1);
  expect(fake.execs[0]!.label).toBe("Nodos");
  expect(fake.execs[0]!.commands.map((c) => c.type)).toEqual(["deleteNode", "createNode"]);
  expect(findNode(fake.doc, rect.id)!.node.type).toBe("path");
});
it("node selection survives the conversion (same id and ref)", async () => {
  // select node 1, drag it; then the overlay shows node 1 as selected on the path
});
it("Delete on a selected rect node converts and deletes it in one exec labelled Eliminar nodos", async () => { /* … */ });
```

`rectCorner(i)` is a local test helper giving the page position of corner i of `rect`, from its width, height and transform. If the fake store's record of execs has different names, use the real ones from `packages/editor/test/fake-doc-store.ts`. Replace the existing test "with a rect selected it shows the convert hint" with the ellipse case.

- [ ] **Step 2: Run, expect FAIL**

Run: `pnpm --filter @vector/editor test -- nodes-tool`
Expected: the new rect tests fail.

- [ ] **Step 3: Implement** the two modifications listed under Files.

- [ ] **Step 4: Run, expect PASS**

Run: `pnpm --filter @vector/editor test && pnpm --filter @vector/editor typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add packages/editor
git commit -m "feat(editor): Nodes tool edits rectangle nodes directly, converting on the first change"
```

---

### Task 4: Editor: corner widgets in the Nodes tool

**Files:**
- Modify: `packages/editor/src/tools/types.ts`: `Overlay.corners?: Point[]` (page mm).
- Modify: `packages/editor/src/view/draw.ts`: `drawCorners`, called after `drawNodes`.
  - A hollow circle of 7 px diameter, fill `#ffffff`, stroke `ACCENT`, 1 px.
  - Constant `CORNER_PX = 7`.
- Modify: `packages/editor/src/tools/nodes.ts`:
  - the overlay adds `corners` for each selected rect;
  - `grabAt` checks widgets first, within `HIT_PX`;
  - new grab kind `{ kind: "corner"; id; grabbed: Corner; corners: Corner[]; start: number }`;
  - a drag previews `cornerRadiusCommands(doc, id, corners, dragRadius(doc, id, grabbed, start, delta))`;
  - release sends it through `execEdit` with the label `Radio`;
  - Esc and pointer cancel clear the preview;
  - a click without a drag does nothing.
- Modify: `ROADMAP.md`: add a line under 3b done or a "después de 3b" note saying the Nodes tool edits rectangles and rounds corners. Add pending items: widgets on paths (option B), ellipses, converting rects with size bindings.
- Test: `packages/editor/test/nodes-tool.test.ts`, `packages/editor/test/draw.test.ts`

**Interfaces:**
- Consumes: `cornerWidgets`, `dragRadius`, `cornerRadiusCommands`, `rectCornerOf`, `effectiveRadius` and `Corner` from Task 2.
- Which corners:
  - take the rect's selected nodes (`nodes` filtered by id) and map them with `rectCornerOf` to a unique, sorted set;
  - if the set is empty, use `[0, 1, 2, 3]`;
  - `minLocal = 12 / ctx.viewport.pxPerMm()`.
- `start` = `effectiveRadius(rect, grabbed)`.

- [ ] **Step 1: Write the failing tests**

```ts
it("a selected rect shows four corner widgets in Nodes; none in Select", () => { /* overlay.corners length 4; select tool overlay has no corners */ });
it("with node 2 selected only corner 2 has a widget", () => { /* click node 2, overlay.corners length 1 */ });
it("dragging a widget inward previews and commits one updateNode radius, label Radio, rect stays a rect", async () => {
  // drag corner-0 widget by (+4,+4) mm at zoom 1 → radius [4,4,4,4]
  expect(fake.execs[0]!.label).toBe("Radio");
  expect((findNode(fake.doc, rect.id)!.node as RectNode).radius).toEqual([4, 4, 4, 4]);
});
it("with corners 0 and 3 selected, dragging sets only those two", async () => { /* [r,0,0,r] */ });
it("Esc during a widget drag clears the preview and sends nothing", async () => { /* … */ });
it("a rect with a radius binding shows no widgets", () => { /* … */ });
it("a click on a widget without dragging sends nothing", async () => { /* … */ });
// draw.test.ts
it("draws corner widgets as 7 px circles in the accent color", () => { /* follow the existing drawNodes test style */ });
```

- [ ] **Step 2: Run, expect FAIL**

Run: `pnpm --filter @vector/editor test -- nodes-tool draw`
Expected: the new tests fail.

- [ ] **Step 3: Implement** what is listed under Files.

- [ ] **Step 4: Run, expect PASS**

Run: `pnpm test && pnpm typecheck`
Expected: every package passes.

- [ ] **Step 5: Commit**

```bash
git add packages/editor ROADMAP.md
git commit -m "feat(editor): corner widgets round a rectangle's corners in the Nodes tool"
```
