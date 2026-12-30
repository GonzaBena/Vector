import { describe, expect, it } from "vitest";
import {
  applyCommand,
  applyToPoint,
  booleanCommands,
  buildIsoView,
  canCreateIsoView,
  createDocument,
  createEllipse,
  createGroup,
  createIsoViewCommands,
  createPath,
  createRect,
  createText,
  DocumentSchema,
  expandIsoViewCommands,
  exportPdf,
  exportSvg,
  extrudableIds,
  findNode,
  hitIsoScene,
  ISO_YAW,
  isoOutlines,
  isoSceneBounds,
  nodeBounds,
  prepareIsoScene,
  projectIsoScene,
  removeVariableCommands,
  rgb,
  syncIsoViewsCommands,
  toPathCommands,
  unlinkIsoViewCommands,
  type Command,
  type GroupNode,
  type IsoView,
  type PathNode,
  type SceneNode,
  type VectorDocument,
} from "../src";

const COS30 = Math.sqrt(3) / 2;
const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
const RED = { fill: rgb(200, 100, 50), stroke: null };
const box = (name: string, x: number, y: number, w: number, d: number, height: number, base = 0) =>
  createRect({ name, transform: at(x, y), width: w, height: d, style: RED, extrude: { height, base } });

function docWith(...nodes: SceneNode[]): VectorDocument {
  const doc = createDocument({ width: 300, height: 200 });
  doc.layers[0]!.children = nodes;
  return doc;
}
const view = (nodes: SceneNode[], over: Partial<IsoView> = {}): IsoView => ({
  sourceIds: nodes.map((n) => n.id),
  corner: "se",
  scale: 1,
  shading: "soft",
  ...over,
});
const build = (nodes: SceneNode[], over: Partial<IsoView> = {}) => buildIsoView(docWith(...nodes), view(nodes, over));
const names = (groups: GroupNode[]) => groups.map((g) => g.name);
const faces = (g: GroupNode, name: string) => g.children.filter((c) => c.name === name) as PathNode[];
const points = (n: PathNode) => n.subpaths.flatMap((s) => s.points.map((p) => ({ x: p.x + n.transform.x, y: p.y + n.transform.y })));

/** Applies an edit the way the server does: the commands, then the views' sync. */
function edit(doc: VectorDocument, commands: Command[]): VectorDocument {
  const after = applyCommand(doc, { type: "batch", commands }).doc;
  return applyCommand(after, { type: "batch", commands: syncIsoViewsCommands(doc, after) }).doc;
}
function withView(...nodes: SceneNode[]) {
  const doc = docWith(...nodes);
  const { commands, resultId } = createIsoViewCommands(doc, nodes.map((n) => n.id));
  return { doc: edit(doc, commands), id: resultId! };
}
const viewOf = (doc: VectorDocument, id: string) => findNode(doc, id)!.node as GroupNode;

describe("isometric solids", () => {
  it("a box shows its top and two walls, at true length along the axes", () => {
    const [g] = build([box("caja", 10, 20, 40, 30, 25)]);
    expect(faces(g!, "Cara")).toHaveLength(2);
    const top = points(faces(g!, "Tapa")[0]!);
    const lengths = top.map((p, i) => Math.hypot(p.x - top[(i + 1) % 4]!.x, p.y - top[(i + 1) % 4]!.y));
    expect(lengths.map((l) => Math.round(l * 1e3) / 1e3)).toEqual([40, 30, 40, 30]);
    const all = [...faces(g!, "Cara"), ...faces(g!, "Tapa")].flatMap(points);
    const ys = all.map((p) => p.y);
    // Footprint depth (40 + 30) / 2 plus the height.
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(60, 3);
    const xs = all.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(70 * COS30, 3);
  });

  it("three tones: top as filled, left wall darker, right wall darkest; also in CMYK", () => {
    const [g] = build([box("caja", 0, 0, 10, 10, 10)]);
    const red = (n: PathNode) => (n.style.fill as { r: number }).r;
    const walls = faces(g!, "Cara").sort((a, b) => a.transform.x - b.transform.x);
    expect(red(faces(g!, "Tapa")[0]!)).toBe(200);
    expect(red(walls[0]!)).toBeLessThan(200);
    expect(red(walls[1]!)).toBeLessThan(red(walls[0]!));

    const doc = createDocument({ colorMode: "cmyk" });
    const r = createRect({ style: { fill: { space: "cmyk", c: 10, m: 20, y: 30, k: 0, a: 1 }, stroke: null }, extrude: { height: 5, base: 0 } }, "cmyk");
    doc.layers[0]!.children = [r];
    const ks = (buildIsoView(doc, view([r]))[0]!.children as PathNode[]).map((n) => n.style.fill).map((c) => (c?.space === "cmyk" ? c.k : -1));
    expect(ks.sort((a, b) => a - b)).toEqual([0, 14, 28]);
  });

  it("a cylinder has one curved wall with a gradient, half its outline", () => {
    const e = createEllipse({ width: 20, height: 20, style: RED, extrude: { height: 15, base: 0 } });
    const [g] = build([e]);
    const walls = faces(g!, "Cara");
    expect(walls).toHaveLength(1);
    expect(walls[0]!.style.fillGradient?.type).toBe("linear");
    const xs = points(walls[0]!).map((p) => p.x);
    // An isometric circle is as wide as the diameter times √1.5.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(20 * Math.sqrt(1.5), 1);
  });

  it.each([false, true])("a through hole shows its far inner walls, painted before the top (hole drawn reversed: %s)", (reverse) => {
    const ring = (pts: number[][]) => ({ closed: true, points: pts.map(([x, y]) => ({ x: x!, y: y!, in: null, out: null, kind: "corner" as const })) });
    const hole = [[10, 10], [10, 30], [30, 30], [30, 10]];
    const p = createPath({
      style: RED,
      extrude: { height: 5, base: 0 },
      subpaths: [ring([[0, 0], [40, 0], [40, 40], [0, 40]]), ring(reverse ? [...hole].reverse() : hole)],
    });
    const [g] = build([p]);
    // Wound the same way as the outline it is not a hole on the canvas (nonzero fill), so not here either.
    expect(faces(g!, "Cara")).toHaveLength(reverse ? 2 : 4);
    expect(g!.children[g!.children.length - 1]!.name).toBe("Tapa");
  });

  it("a concave shape paints its far wall before the near one", () => {
    const pts = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]];
    const l = createPath({
      style: RED,
      extrude: { height: 10, base: 0 },
      subpaths: [{ closed: true, points: pts.map(([x, y]) => ({ x: x!, y: y!, in: null, out: null, kind: "corner" })) }],
    });
    expect(faces(build([l])[0]!, "Cara")).toHaveLength(4);
  });

  it.each([
    ["se", ["lejos", "cerca"]],
    ["nw", ["cerca", "lejos"]],
  ] as const)("seen from %s, the far piece goes first whatever the layer order", (corner, expected) => {
    const near = box("cerca", 50, 50, 20, 20, 10);
    const far = box("lejos", 10, 10, 20, 20, 40);
    expect(names(build([near, far], { corner }))).toEqual(expected);
  });

  it("sw and ne turn the plan to the other two corners", () => {
    const a = box("oeste", 0, 0, 10, 10, 5);
    const b = box("este", 10, 0, 10, 10, 5);
    expect(names(build([a, b], { corner: "sw" }))).toEqual(["este", "oeste"]);
    expect(names(build([b, a], { corner: "ne" }))).toEqual(["oeste", "este"]);
  });

  it("stacked pieces go bottom to top", () => {
    const lid = box("tapa", 0, 0, 40, 40, 5, 20);
    const body = box("cuerpo", 0, 0, 40, 40, 20);
    expect(names(build([lid, body]))).toEqual(["cuerpo", "tapa"]);
  });

  it("a taller piece inside a plate rises from the plate; a buried one is left out; a flat drawing lies on top", () => {
    const plate = box("placa", 0, 0, 100, 100, 5);
    const tower = box("torre", 40, 40, 20, 20, 30);
    const buried = box("tapada", 10, 10, 5, 5, 3);
    const label = createRect({ name: "etiqueta", transform: at(70, 70), width: 10, height: 10, style: RED });
    const out = build([plate, tower, buried, label]);
    expect(names(out).sort()).toEqual(["etiqueta", "placa", "torre"]);
    const wall = points(faces(out.find((g) => g.name === "torre")!, "Cara")[0]!);
    const vertical = Math.max(...wall.map((p) => p.y)) - Math.min(...wall.map((p) => p.y));
    expect(vertical).toBeCloseTo(25 + 20 / 2, 3); // 25 mm above the plate + the wall's own slant
  });

  it("scale multiplies the drawing", () => {
    const b = [box("caja", 0, 0, 10, 10, 10)];
    const width = (g: GroupNode[]) => {
      const xs = (g[0]!.children as PathNode[]).flatMap(points).map((p) => p.x);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(width(build(b, { scale: 2 }))).toBeCloseTo(width(build(b)) * 2, 3);
  });

  it("takes shapes inside groups with their transforms, and skips text", () => {
    const inner = box("caja", 0, 0, 10, 10, 10);
    const g = createGroup([inner, createText({ content: "hola" })], { transform: { ...at(50, 50), scaleX: 2, scaleY: 2 } });
    const out = build([g]);
    expect(names(out)).toEqual(["caja"]);
    const top = points(faces(out[0]!, "Tapa")[0]!);
    expect(Math.hypot(top[0]!.x - top[1]!.x, top[0]!.y - top[1]!.y)).toBeCloseTo(20, 3);
    expect(extrudableIds(docWith(g), [g.id])).toEqual([inner.id]);
  });
});

describe("linked view", () => {
  it("is created to the right of the originals, valid and in the same layer", () => {
    const r = box("caja", 10, 10, 40, 40, 20);
    const { doc, id } = withView(r);
    expect(nodeBounds(doc, id)!.x).toBeCloseTo(60, 2);
    expect(findNode(doc, id)!.parent.id).toBe(doc.layers[0]!.id);
    expect(DocumentSchema.safeParse(doc).success).toBe(true);
    expect(canCreateIsoView(docWith(createText({})), [])).toBe(false);
  });

  it("follows the original's height without moving the ground, in one undo step", () => {
    const r = box("caja", 10, 10, 40, 40, 20);
    const { doc, id } = withView(r);
    const before = nodeBounds(doc, id)!;
    const commands: Command[] = [{ type: "updateNode", id: r.id, patch: { extrude: { height: 50, base: 0 } } }];
    const after = applyCommand(doc, { type: "batch", commands }).doc;
    const all: Command = { type: "batch", commands: [...commands, ...syncIsoViewsCommands(doc, after)] };
    const step = applyCommand(doc, all);
    const b = nodeBounds(step.doc, id)!;
    expect(b.height).toBeCloseTo(before.height + 30, 3);
    expect(b.y + b.height).toBeCloseTo(before.y + before.height, 3);
    expect(applyCommand(step.doc, step.inverse).doc).toEqual(doc);
  });

  it("an unrelated edit leaves the view (and hand-made changes in it) alone", () => {
    const r = box("caja", 0, 0, 10, 10, 10);
    const other = createRect({ transform: at(100, 100) });
    const doc0 = docWith(r, other);
    const made = createIsoViewCommands(doc0, [r.id]);
    const doc = edit(doc0, made.commands);
    const moved = applyCommand(doc, { type: "updateNode", id: other.id, patch: { opacity: 0.5 } }).doc;
    expect(syncIsoViewsCommands(doc, moved)).toEqual([]);
  });

  it("a view made with only its settings (as an MCP client does) gets drawn", () => {
    const r = box("caja", 0, 0, 10, 10, 10);
    const doc = docWith(r);
    const g = createGroup([], { isoView: view([r]) });
    const after = edit(doc, [{ type: "createNode", parentId: doc.layers[0]!.id, node: g }]);
    expect(viewOf(after, g.id).children).toHaveLength(1);
  });

  it("a deleted original leaves the view; without originals it becomes an ordinary group", () => {
    const a = box("a", 0, 0, 10, 10, 10);
    const b = box("b", 50, 0, 10, 10, 10);
    const { doc, id } = withView(a, b);
    const one = edit(doc, [{ type: "deleteNode", id: a.id }]);
    expect(names(viewOf(one, id).children as GroupNode[])).toEqual(["b"]);
    expect(viewOf(one, id).isoView!.sourceIds).toEqual([b.id]);
    const none = edit(one, [{ type: "deleteNode", id: b.id }]);
    expect(viewOf(none, id).isoView).toBeUndefined();
    expect(names(viewOf(none, id).children as GroupNode[])).toEqual(["b"]);
  });

  it("follows a height bound to a variable, and keeps it when the variable is removed", () => {
    const r = { ...box("caja", 0, 0, 10, 10, 1), bindings: [{ property: "extrude.height" as const, variable: "alto" }] };
    const doc0 = docWith(r);
    doc0.variables = [{ name: "alto", type: "number", value: 20 }];
    const doc = edit(doc0, createIsoViewCommands(doc0, [r.id]).commands);
    const id = doc.layers[0]!.children[1]!.id;
    expect(nodeBounds(doc, id)!.height).toBeCloseTo(30, 3);
    const taller = edit(doc, [{ type: "setVariable", name: "alto", value: 45 }]);
    expect(nodeBounds(taller, id)!.height).toBeCloseTo(55, 3);
    const gone = edit(taller, [removeVariableCommands(taller, "alto")]);
    expect((findNode(gone, r.id)!.node as typeof r).extrude).toEqual({ height: 45, base: 0 });
    expect(nodeBounds(gone, id)!.height).toBeCloseTo(55, 3);
  });

  it("subtracting a shape from the original opens a hole in the view", () => {
    const r = box("caja", 0, 0, 40, 40, 10);
    const hole = createEllipse({ transform: at(10, 10), width: 20, height: 20 });
    const doc0 = docWith(r, hole);
    const doc = edit(doc0, createIsoViewCommands(doc0, [r.id]).commands);
    const id = doc.layers[0]!.children[2]!.id;
    const after = edit(doc, booleanCommands(doc, [r.id, hole.id], "subtract").commands);
    const solid = viewOf(after, id).children[0] as GroupNode;
    expect(faces(solid, "Tapa")[0]!.subpaths).toHaveLength(2);
    expect(faces(solid, "Cara").length).toBeGreaterThan(2);
    const asPath = edit(doc, toPathCommands(doc, [r.id]));
    expect(viewOf(asPath, id).children).toHaveLength(1);
  });

  it("unlink freezes it; expand also takes the faces out of their groups", () => {
    const { doc, id } = withView(box("a", 0, 0, 10, 10, 10), box("b", 30, 0, 10, 10, 10));
    const frozen = edit(doc, unlinkIsoViewCommands(doc, id));
    expect(viewOf(frozen, id).isoView).toBeUndefined();
    expect(viewOf(frozen, id).children).toHaveLength(2);
    const open = edit(doc, expandIsoViewCommands(doc, id));
    expect(viewOf(open, id).children.map((c) => c.type)).toEqual(Array(6).fill("path"));
    expect(viewOf(open, id).children.map((c) => c.id)).toEqual(
      (viewOf(doc, id).children as GroupNode[]).flatMap((g) => g.children.map((c) => c.id)),
    );
  });

  it("exports to SVG and PDF", async () => {
    const e = createEllipse({ width: 20, height: 20, style: RED, extrude: { height: 15, base: 0 } });
    const { doc } = withView(e, box("caja", 40, 0, 20, 20, 10));
    const svg = exportSvg(doc, { assets: new Map() });
    expect(svg).toContain("linearGradient");
    const pdf = await exportPdf(doc, { assets: new Map() });
    expect(pdf.length).toBeGreaterThan(500);
  });
});

describe("3D view of the whole document", () => {
  const camera = { yaw: ISO_YAW.se, tilt: 1, pivot: { x: 50, y: 50 } };
  const at = (x: number, y: number) => ({ x, y, rotation: 0, scaleX: 1, scaleY: 1 });
  const red = { space: "rgb", r: 200, g: 40, b: 40, a: 1 } as const;
  const setup = () => {
    const doc = createDocument({ width: 100, height: 100 });
    const box = createRect({ transform: at(30, 30), width: 40, height: 40, style: { fill: red, stroke: null }, extrude: { height: 20, base: 0 } });
    const label = createRect({ transform: at(45, 45), width: 10, height: 10, style: { fill: red, stroke: null } });
    const far = createRect({ transform: at(2, 2), width: 6, height: 6, style: { fill: red, stroke: null } });
    doc.layers[0]!.children = [box, label, far];
    return { doc, box, label, far };
  };

  it("without tilt or turn is the plan as drawn", () => {
    const { doc } = setup();
    const v = projectIsoScene(prepareIsoScene(doc), { ...camera, yaw: 0, tilt: 0 });
    [1, 0, 0, 1, 0, 0].forEach((n, i) => expect(v.ground[i]).toBeCloseTo(n, 9));
    expect(v.rise).toBeCloseTo(0, 9);
  });

  it("tilted all the way matches the linked view: axes and heights at true length, pivot in place", () => {
    const v = projectIsoScene(prepareIsoScene(setup().doc), camera);
    const [a, b, c, d] = v.ground;
    expect(Math.hypot(a, b)).toBeCloseTo(1, 9);
    expect(Math.hypot(c, d)).toBeCloseTo(1, 9);
    expect(b / a).toBeCloseTo(1 / Math.sqrt(3), 9);
    expect(v.rise).toBeCloseTo(1, 9);
    const p = applyToPoint(v.ground, camera.pivot);
    expect([p.x, p.y]).toEqual([expect.closeTo(50, 9), expect.closeTo(50, 9)]);
  });

  it("what is drawn on a solid goes up with it; the rest stays on the ground", () => {
    const { doc, box, label, far } = setup();
    const scene = prepareIsoScene(doc);
    expect(scene.ground.layers[0]!.children.map((n) => n.id)).toEqual([far.id]);
    expect(scene.solids.map((s) => s.doc.layers[0]!.children.map((n) => n.id))).toEqual([[box.id, label.id]]);
  });

  it("hidden objects do not stand up, and the document is not touched", () => {
    const { doc, box } = setup();
    box.visible = false;
    const before = JSON.stringify(doc);
    const scene = prepareIsoScene(doc);
    projectIsoScene(scene, camera);
    expect(scene.solids).toEqual([]);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("a click finds what is seen: a wall, the drawing on the top, the ground, nothing", () => {
    const { doc, box, label, far } = setup();
    const v = projectIsoScene(prepareIsoScene(doc), camera);
    const seen = (x: number, y: number, z: number) => {
      const p = applyToPoint(v.ground, { x, y });
      return hitIsoScene(v, { x: p.x, y: p.y - z }, 0.1);
    };
    expect(seen(70, 50, 10)).toBe(box.id);
    expect(seen(50, 50, 20)).toBe(label.id);
    expect(seen(5, 5, 0)).toBe(far.id);
    expect(seen(95, 5, 0)).toBeNull();
    box.locked = true;
    expect(hitIsoScene(projectIsoScene(prepareIsoScene({ ...doc }), camera), applyToPoint(v.ground, { x: 70, y: 60 }), 0.1)).toBeNull();
  });

  it("a click on a solid inside a group selects the group", () => {
    const { doc, box } = setup();
    const group = createGroup([box]);
    doc.layers[0]!.children = [group];
    const v = projectIsoScene(prepareIsoScene(doc), camera);
    const p = applyToPoint(v.ground, { x: 70, y: 50 });
    expect(hitIsoScene(v, { x: p.x, y: p.y - 10 }, 0.1)).toBe(group.id);
    expect(isoOutlines(v, [group.id]).length).toBeGreaterThan(0);
  });

  describe("two shapes that go through each other", () => {
    const block = (x: number, y: number, w: number, d: number, height: number) =>
      createRect({ transform: at(x, y), width: w, height: d, style: { fill: red, stroke: null }, extrude: { height, base: 0 } });
    const look = (...nodes: SceneNode[]) => {
      const doc = createDocument({ width: 100, height: 100 });
      doc.layers[0]!.children = nodes;
      const v = projectIsoScene(prepareIsoScene(doc), camera);
      return { v, at: (x: number, y: number, z: number) => {
        const p = applyToPoint(v.ground, { x, y });
        return hitIsoScene(v, { x: p.x, y: p.y - z }, 0.1);
      } };
    };

    it("the taller one comes out of the top, and the lower one hides what is behind it", () => {
      const low = block(10, 10, 60, 60, 20), high = block(50, 30, 40, 10, 40);
      for (const nodes of [[low, high], [high, low]]) {
        const { v, at: seen } = look(...nodes);
        expect(seen(60, 35, 40)).toBe(high.id);
        expect(seen(60, 40, 30)).toBe(high.id);
        expect(seen(60, 60, 20)).toBe(low.id);
        expect(seen(60, 70, 10)).toBe(low.id);
        expect(v.pieces.map((p) => p.id)).toEqual([low.id, high.id, low.id]);
        expect(v.pieces[2]!.clip).toBeDefined();
        expect(v.pieces[2]!.edges).toEqual([]);
      }
    });

    it("shapes that only touch are painted once each", () => {
      expect(look(block(0, 0, 20, 20, 10), block(20, 0, 20, 20, 30)).v.pieces).toHaveLength(2);
    });
  });

  describe("a shape in the air", () => {
    const block = (x: number, y: number, w: number, d: number, height: number, base: number) =>
      createRect({ transform: at(x, y), width: w, height: d, style: { fill: red, stroke: null }, extrude: { height, base } });
    const see = (...nodes: SceneNode[]) => {
      const doc = createDocument({ width: 100, height: 100 });
      doc.layers[0]!.children = nodes;
      return projectIsoScene(prepareIsoScene(doc), camera);
    };

    it("casts its shadow straight below, with a line down from each corner", () => {
      const shelf = block(30, 30, 40, 20, 5, 25);
      const v = see(shelf);
      expect(v.hovers).toHaveLength(1);
      const [h] = v.hovers;
      expect(h!.id).toBe(shelf.id);
      const corners = [[30, 30], [70, 30], [70, 50], [30, 50]].map(([x, y]) => applyToPoint(v.ground, { x: x!, y: y! }));
      expect(h!.drops).toHaveLength(4);
      h!.drops.forEach((d, i) => {
        expect(d.to.x).toBeCloseTo(corners[i]!.x, 9);
        expect(d.to.y).toBeCloseTo(corners[i]!.y, 9);
        expect(d.from.x).toBeCloseTo(d.to.x, 9);
        expect(d.to.y - d.from.y).toBeCloseTo(25, 9);
      });
    });

    it("has none when it stands on the ground or rests whole on another", () => {
      expect(see(block(30, 30, 40, 20, 5, 0)).hovers).toEqual([]);
      expect(see(block(0, 0, 80, 80, 20, 0), block(0, 0, 10, 10, 5, 20)).hovers).toEqual([]);
    });

    it("half on another, only the corners in the air get a line", () => {
      const [h] = see(block(0, 0, 20, 20, 20, 0), block(10, 0, 20, 20, 5, 20)).hovers;
      expect(h!.drops).toHaveLength(2);
      expect(see(block(0, 0, 10, 10, 20, 0), block(0, 0, 80, 80, 5, 20)).hovers[0]!.drops).toHaveLength(3);
      expect(see(block(48, 0, 1, 90, 20, 0), block(0, 48, 90, 1, 5, 20)).hovers[0]!.drops).toHaveLength(4);
    });

    it("a neighbour that only shares an edge does not hold it", () => {
      expect(see(block(0, 0, 20, 20, 20, 0), block(20, 0, 20, 20, 5, 20)).hovers).toHaveLength(1);
    });

    it("over a bigger piece the shadow falls on it, after that piece is painted", () => {
      const v = see(block(10, 10, 80, 80, 10, 0), block(40, 40, 20, 20, 5, 30));
      const [h] = v.hovers;
      expect(h!.before).toBe(1);
      expect(h!.drops[0]!.to.y - h!.drops[0]!.from.y).toBeCloseTo(20, 9);
    });

    it("a round one gets a line on each side", () => {
      const disc = createEllipse({ transform: at(30, 30), width: 40, height: 40, style: { fill: red, stroke: null }, extrude: { height: 5, base: 20 } });
      expect(see(disc).hovers[0]!.drops).toHaveLength(2);
    });

    it("a piece in front of a line hides it, one behind does not", () => {
      const v = see(block(20, 20, 20, 20, 5, 40), block(50, 50, 20, 20, 10, 0));
      const front = v.pieces.findIndex((p) => p.solid.base === 0);
      const h = v.hovers[0]!;
      expect(h.drops.some((d) => d.before === front)).toBe(true);
      const back = see(block(50, 50, 20, 20, 5, 40), block(20, 20, 20, 20, 10, 0));
      const own = back.pieces.findIndex((p) => p.solid.base > 0);
      expect(back.hovers[0]!.drops.every((d) => d.before === own)).toBe(true);
    });
  });

  it("the bounds reach the top of the tallest shape", () => {
    const { doc, box } = setup();
    const low = isoSceneBounds(projectIsoScene(prepareIsoScene(doc), camera));
    box.extrude = { height: 200, base: 0 };
    const high = isoSceneBounds(projectIsoScene(prepareIsoScene({ ...doc }), camera));
    expect(high.y).toBeLessThan(low.y - 50);
  });
});
