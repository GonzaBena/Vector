# Vector Core (`@vector/core`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir el paquete `@vector/core`: modelo de documento, comandos con deshacer, geometría, texto, variables, formato `.vct` y exportación SVG/PDF, sin dependencias de DOM.

**Architecture:** Monorepo pnpm. `packages/core` es TypeScript puro (ESM) que corre igual en Node y navegador. El documento es un objeto inmutable validado con zod; toda mutación es un `Command` puro que devuelve el documento nuevo y su comando inverso. Exportadores y layout de texto viven acá para que editor, servidor y MCP den el mismo resultado.

**Tech Stack:** Node 26, pnpm 11, TypeScript (strict), Vitest, zod 4, fflate, opentype.js, pdf-lib.

**Spec:** `docs/superpowers/specs/2026-12-13-vector-mvp-design.md`

Este es el plan 1 de 3. Plan 2: render PNG + servidor local + MCP. Plan 3: editor visual.

## Global Constraints

- `packages/core` no usa DOM: su `tsconfig` tiene `"lib": ["ES2023"]` sin `"DOM"`; nada de `Buffer`, `btoa`, `fs` dentro de `src/`.
- ESM (`"type": "module"`), TypeScript `strict: true`, `noUncheckedIndexedAccess: true`.
- Unidades del modelo en **mm**; tamaño de fuente en **pt**; conversión `pt = mm * 72 / 25.4`.
- Ejes: origen arriba a la izquierda, y hacia abajo (como pantalla), en todo el modelo.
- Colores: `rgb` con `r,g,b` 0–255 y `a` 0–1; `cmyk` con `c,m,y,k` 0–100 y `a` 0–1.
- `formatVersion` actual = `1`. Extensión `.vct`. Zip: `document.json`, `assets/<id>.<ext>`, `preview.png` opcional.
- Nombres de variable: `^[a-z][a-z0-9_]*$`. Interpolación en texto: `{{nombre}}`.
- Valores por defecto: imagen `fit: "fill"`, texto `overflow: "shrink"`, documento `colorMode: "rgb"`.
- Nodos `reference` y nodos con `visible: false` no se exportan (por defecto).
- `applyCommand` nunca muta su entrada.
- Dependencias permitidas en core: `zod@^4`, `fflate`, `opentype.js`, `pdf-lib`. Dev: `typescript`, `vitest`, `@types/opentype.js` si hace falta.
- Gestor de paquetes: **pnpm** siempre (`pnpm add`, `pnpm --filter`, `pnpm exec`); nunca npm ni yarn.
- Mensajes de commit terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Texto con caracteres que la fuente no tiene (emoji, símbolos): el layout no debe tirar error; usa el glifo `.notdef` y sigue. → test en Task 6.
2. `{{variable}}` que no existe o de tipo color dentro de un texto: el placeholder queda literal y se reporta un `issue`, sin romper el render. → test en Task 7.
3. Abrir un `.vct` dañado (no es zip, JSON inválido, falta un asset, versión más nueva que la app): error `VctError` con código claro, nunca un crash genérico. → tests en Task 8.
4. Radio de esquina mayor que la mitad del lado: se limita a `min(width,height)/2` en vez de dibujar una forma rota. → test en Task 5.
5. Nombre muy largo en caja con `shrink`: si ni a 1 pt entra (palabra más ancha que la caja), queda en 1 pt y `overflow: true`, sin bucle infinito. → test en Task 6.

---

## File Structure

```
package.json                      raíz: workspaces, scripts test/typecheck
pnpm-workspace.yaml
tsconfig.base.json
.gitignore
packages/core/
  package.json                    @vector/core
  tsconfig.json
  vitest.config.ts
  src/
    index.ts                      API pública (re-exports)
    color.ts                      tipos Color, conversión RGB↔CMYK, CSS
    util/base64.ts                base64 sin DOM
    model/schema.ts               esquemas zod del documento
    model/types.ts                tipos inferidos
    model/id.ts                   newId()
    model/factory.ts              createDocument, createRect, ...
    model/tree.ts                 búsqueda y edición inmutable del árbol
    commands/types.ts             unión Command, CommandError
    commands/apply.ts             applyCommand
    commands/history.ts           History (undo/redo)
    commands/helpers.ts           groupCommands, ungroupCommands, colorModeCommands
    geometry/matrix.ts            matrices afines
    geometry/shapes.ts            nodo → subpaths
    geometry/svgpath.ts           subpaths → string "d"
    geometry/bounds.ts            bounds exactos
    text/fonts.ts                 FontLibrary
    text/layout.ts                layoutText
    variables/interpolate.ts      interpolate
    variables/resolve.ts          resolveDocument
    vct/migrations.ts             migrate
    vct/vct.ts                    readVct, writeVct, newFromTemplate
    export/svg.ts                 exportSvg
    export/pdf.ts                 exportPdf
  test/
    fixtures/fonts/NotoSans-Regular.ttf, NotoSans-Bold.ttf, OFL.txt
    fixtures/images/red-4x2.png   PNG 4×2 px rojo
    *.test.ts
```

---

### Task 1: Monorepo, paquete core y colores

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `packages/core/{package.json,tsconfig.json,vitest.config.ts}`, `packages/core/src/color.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/color.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type RgbColor = { space: "rgb"; r: number; g: number; b: number; a: number };
  type CmykColor = { space: "cmyk"; c: number; m: number; y: number; k: number; a: number };
  type Color = RgbColor | CmykColor;
  type ColorMode = "rgb" | "cmyk";
  function rgb(r: number, g: number, b: number, a?: number): RgbColor;      // a default 1
  function cmyk(c: number, m: number, y: number, k: number, a?: number): CmykColor;
  function rgbToCmyk(c: RgbColor): CmykColor;
  function cmykToRgb(c: CmykColor): RgbColor;
  function convertColor(c: Color, mode: ColorMode): Color;   // identidad si ya está en ese modo
  function toCssColor(c: Color): string;                      // "rgba(r,g,b,a)"
  ```

- [ ] **Step 1: Inicializar repo y workspace**

`git init`, `.gitignore` con `node_modules`, `dist`, `*.autosave`. Raíz `package.json` privado con scripts `"test": "pnpm -r test"`, `"typecheck": "pnpm -r typecheck"`. `pnpm-workspace.yaml` con `packages/*`. `packages/core/package.json` con `"name": "@vector/core"`, `"type": "module"`, `"main": "src/index.ts"`, scripts `"test": "vitest run"`, `"typecheck": "tsc --noEmit"`. Instalar: `pnpm --filter @vector/core add zod@^4 fflate opentype.js pdf-lib` y `pnpm --filter @vector/core add -D typescript vitest`.

- [ ] **Step 2: Escribir el test que falla**

```ts
// test/color.test.ts
import { describe, it, expect } from "vitest";
import { rgb, cmyk, rgbToCmyk, cmykToRgb, convertColor, toCssColor } from "../src/color";

describe("color", () => {
  it("cmyk black -> rgb black", () => expect(cmykToRgb(cmyk(0,0,0,100))).toEqual(rgb(0,0,0)));
  it("rgb red -> cmyk", () => expect(rgbToCmyk(rgb(255,0,0))).toEqual(cmyk(0,100,100,0)));
  it("white", () => expect(rgbToCmyk(rgb(255,255,255))).toEqual(cmyk(0,0,0,0)));
  it("rgb black -> 100 K", () => expect(rgbToCmyk(rgb(0,0,0))).toEqual(cmyk(0,0,0,100)));
  it("keeps alpha", () => expect(rgbToCmyk(rgb(0,0,0,0.5)).a).toBe(0.5));
  it("rounds cmyk to 1 decimal", () => expect(rgbToCmyk(rgb(100,150,200))).toEqual(cmyk(50,25,0,21.6)));
  it("convertColor identity", () => { const c = cmyk(1,2,3,4); expect(convertColor(c,"cmyk")).toBe(c); });
  it("css", () => expect(toCssColor(cmyk(0,0,0,100,0.5))).toBe("rgba(0,0,0,0.5)"));
});
```

- [ ] **Step 3: Correr y verificar que falla**

Run: `pnpm --filter @vector/core exec vitest run test/color.test.ts`
Expected: FAIL (módulo `../src/color` no existe)

- [ ] **Step 4: Implementar `src/color.ts`**

Fórmula simple sin ICC: `k = 1 - max(r',g',b')`; si `k = 1` → `c=m=y=0`; si no `c = (1-r'-k)/(1-k)` (ídem m, y); todo ×100 y redondeado a 1 decimal. Inversa: `r = round(255·(1-c/100)·(1-k/100))`. `index.ts` re-exporta `color.ts`.

- [ ] **Step 5: Correr y verificar que pasa**

Run: `pnpm --filter @vector/core exec vitest run test/color.test.ts && pnpm typecheck`
Expected: PASS, sin errores de tipos

- [ ] **Step 6: Commit (incluye spec y plan)**

```bash
git add -A
git commit -m "feat(core): scaffold monorepo and color model"
```

---

### Task 2: Esquema del documento y fábricas

**Files:**
- Create: `src/model/schema.ts`, `src/model/types.ts`, `src/model/id.ts`, `src/model/factory.ts`, `src/util/base64.ts`
- Modify: `src/index.ts`
- Test: `test/model.test.ts`

**Interfaces:**
- Consumes: `Color`, `ColorMode`, `rgb`, `cmyk`, `convertColor` (Task 1)
- Produces (tipos = `z.infer` de los esquemas en `schema.ts`, exportados desde `types.ts`):
  ```ts
  type Point = { x: number; y: number };
  type Transform = { x: number; y: number; rotation: number /*grados*/; scaleX: number; scaleY: number };
  type Stroke = { color: Color; width: number /*mm, >=0*/; cap: "butt"|"round"|"square"; join: "miter"|"round"|"bevel"; dash: number[] };
  type Style = { fill: Color | null; stroke: Stroke | null };
  type BindingProperty = "style.fill" | "style.stroke.color" | "asset" | "width" | "height" | "radius"
                       | "opacity" | "transform.x" | "transform.y" | "transform.rotation";
  type Binding = { property: BindingProperty; variable: string };
  type NodeBase = { id: string; name?: string; transform: Transform; opacity: number /*0-1*/;
                    visible: boolean; locked: boolean; style: Style; bindings: Binding[] };
  type GroupNode = NodeBase & { type: "group"; clip: boolean; children: SceneNode[] }; // clip: 1er hijo = máscara
  type RectNode = NodeBase & { type: "rect"; width: number; height: number; radius: [number,number,number,number] }; // tl,tr,br,bl; >=0
  type EllipseNode = NodeBase & { type: "ellipse"; width: number; height: number };
  type LineNode = NodeBase & { type: "line"; points: [Point, Point] };
  type PathPoint = { x: number; y: number; in: Point | null; out: Point | null; kind: "corner"|"smooth"|"symmetric" }; // handles absolutos, coords locales
  type PathNode = NodeBase & { type: "path"; subpaths: { closed: boolean; points: PathPoint[] }[] };
  type TextNode = NodeBase & { type: "text"; content: string; mode: "point"|"box"; width: number; height: number;
                   font: { family: string; weight: number; style: "normal"|"italic"; size: number /*pt*/ };
                   lineHeight: number /*múltiplo, default 1.2*/; align: "left"|"center"|"right"; overflow: "shrink"|"visible" };
  type ImageNode = NodeBase & { type: "image"; asset: string; width: number; height: number; fit: "fill"|"fit"|"keep" };
  type ReferenceNode = NodeBase & { type: "reference"; asset: string; page: number /*1-based*/; width: number; height: number };
  type SceneNode = GroupNode | RectNode | EllipseNode | LineNode | PathNode | TextNode | ImageNode | ReferenceNode;
  type Layer = { id: string; name: string; visible: boolean; locked: boolean; children: SceneNode[] };
  type Variable =
    | { name: string; type: "text"; value: string }
    | { name: string; type: "number"; value: number }
    | { name: string; type: "color"; value: Color }
    | { name: string; type: "image"; value: string /*asset id*/ };
  type Asset = { id: string; kind: "image"|"pdf"|"font"; mime: string; path: string /*"assets/<id>.<ext>"*/; name: string;
                 width?: number; height?: number /*px, imágenes*/; family?: string; weight?: number; style?: "normal"|"italic" /*fuentes*/ };
  type VectorDocument = { formatVersion: 1; id: string; name: string; page: { width: number; height: number } /*mm*/;
                          colorMode: ColorMode; isTemplate: boolean; layers: Layer[]; variables: Variable[];
                          assets: Record<string, Asset>; metadata: Record<string, string> };
  const DocumentSchema: z.ZodType<VectorDocument>;
  const SceneNodeSchema; const VariableSchema;
  function newId(): string;                  // 10 chars [a-z0-9], crypto.getRandomValues
  function createDocument(opts?: { name?: string; width?: number; height?: number; colorMode?: ColorMode }): VectorDocument;
  function defaultStyle(kind: "shape"|"line"|"text", mode: ColorMode): Style;
  function createRect(p?: Partial<RectNode>, mode?: ColorMode): RectNode;
  // ídem createEllipse, createLine, createPath, createText, createImage(asset,...), createReference(asset,...), createGroup(children?, ...), createLayer(name)
  function encodeBase64(bytes: Uint8Array): string;  // util/base64.ts
  ```

Defaults de fábrica: documento A4 `210×297`, `name: "Sin título"`, una capa `"Capa 1"`. `shape`: fill blanco, stroke negro 0.25 mm `butt/miter`, sin dash. `line`: sin fill, mismo stroke. `text`: fill negro, sin stroke, `Noto Sans` 400 normal 12 pt, `point`. En modo `cmyk` los colores por defecto se pasan por `convertColor`. Recursión de `GroupNode` en zod con getter (`get children() { return z.array(SceneNodeSchema) }`).

- [ ] **Step 1: Escribir el test que falla**

```ts
// test/model.test.ts
it("createDocument defaults", () => {
  const d = createDocument();
  expect(d).toMatchObject({ formatVersion: 1, name: "Sin título", page: { width: 210, height: 297 }, colorMode: "rgb", isTemplate: false });
  expect(d.layers).toHaveLength(1);
  expect(DocumentSchema.safeParse(d).success).toBe(true);
});
it("cmyk defaults", () => expect(createRect({}, "cmyk").style.stroke?.color).toEqual(cmyk(0,0,0,100)));
it("ids unique", () => expect(new Set(Array.from({ length: 1000 }, newId)).size).toBe(1000));
it("rejects bad variable name", () =>
  expect(VariableSchema.safeParse({ name: "Numero", type: "text", value: "07" }).success).toBe(false));
it("rejects negative radius", () =>
  expect(SceneNodeSchema.safeParse({ ...createRect(), radius: [-1,0,0,0] }).success).toBe(false));
it("nested groups validate", () => {
  const d = createDocument();
  d.layers[0]!.children.push(createGroup([createGroup([createRect()])]));
  expect(DocumentSchema.safeParse(d).success).toBe(true);
});
it("base64", () => expect(encodeBase64(new Uint8Array([104,111,108,97]))).toBe("aG9sYQ=="));
```

- [ ] **Step 2: Correr y verificar que falla**

Run: `pnpm --filter @vector/core exec vitest run test/model.test.ts`
Expected: FAIL (módulos inexistentes)

- [ ] **Step 3: Implementar esquemas, tipos, `newId`, fábricas y `encodeBase64`** según Interfaces.

- [ ] **Step 4: Correr y verificar que pasa**

Run: `pnpm --filter @vector/core exec vitest run test/model.test.ts && pnpm typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): document schema and node factories"
```

---

### Task 3: Árbol inmutable

**Files:**
- Create: `src/model/tree.ts`
- Test: `test/tree.test.ts`

**Interfaces:**
- Consumes: tipos de Task 2
- Produces:
  ```ts
  type Container = Layer | GroupNode;
  type Found = { node: SceneNode; parent: Container; index: number };
  function findNode(doc: VectorDocument, id: string): Found | null;
  function findContainer(doc: VectorDocument, id: string): Container | null;   // capa o grupo
  function walkNodes(doc: VectorDocument, fn: (n: SceneNode, parent: Container) => void): void; // pre-orden, capas en orden
  function updateNodeIn(doc: VectorDocument, id: string, fn: (n: SceneNode) => SceneNode): VectorDocument;
  function insertNodeIn(doc: VectorDocument, parentId: string, index: number, node: SceneNode): VectorDocument; // index se limita a [0, len]
  function removeNodeIn(doc: VectorDocument, id: string): VectorDocument;
  ```
  Las funciones de edición copian solo el camino raíz→nodo; lanzan `Error("NODE_NOT_FOUND")` / `Error("INVALID_PARENT")` (Task 4 las traduce a `CommandError`).

- [ ] **Step 1: Escribir el test que falla**

Tests: `findNode` encuentra un rect dentro de grupo dentro de capa con `index` correcto; `insertNodeIn` en índice 0 e índice 99 (queda al final); `removeNodeIn` lo saca; con el documento de entrada congelado en profundidad (`deepFreeze` helper en el test) ninguna función tira error y el original queda igual a un `structuredClone` previo; nodos hermanos no tocados conservan identidad (`toBe`).

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/tree.test.ts` — Expected: FAIL

- [ ] **Step 3: Implementar `src/model/tree.ts`**

- [ ] **Step 4: Correr y verificar que pasa** — mismo comando — Expected: PASS

- [ ] **Step 5: Commit** — `git commit -m "feat(core): immutable tree operations"`

---

### Task 4: Comandos e historial

**Files:**
- Create: `src/commands/types.ts`, `src/commands/apply.ts`, `src/commands/history.ts`, `src/commands/helpers.ts`
- Test: `test/commands.test.ts`

**Interfaces:**
- Consumes: Task 2, Task 3, `convertColor` (Task 1)
- Produces:
  ```ts
  type Command =
    | { type: "createNode"; parentId: string; index?: number; node: SceneNode }   // sin index → al final
    | { type: "updateNode"; id: string; patch: Record<string, unknown> }
    | { type: "deleteNode"; id: string }
    | { type: "moveNode"; id: string; parentId: string; index: number }
    | { type: "createLayer"; layer: Layer; index?: number }
    | { type: "updateLayer"; id: string; patch: Partial<Pick<Layer,"name"|"visible"|"locked">> }
    | { type: "deleteLayer"; id: string }
    | { type: "addVariable"; variable: Variable }
    | { type: "setVariable"; name: string; value: Variable["value"] }
    | { type: "removeVariable"; name: string }
    | { type: "addAsset"; asset: Asset }
    | { type: "removeAsset"; id: string }
    | { type: "updateDocument"; patch: Partial<Pick<VectorDocument,"name"|"page"|"colorMode"|"isTemplate"|"metadata">> }
    | { type: "batch"; label?: string; commands: Command[] };
  type CommandErrorCode = "NODE_NOT_FOUND" | "INVALID_PARENT" | "VARIABLE_NOT_FOUND" | "VARIABLE_EXISTS"
                        | "ASSET_NOT_FOUND" | "ASSET_IN_USE" | "INVALID_VALUE" | "DUPLICATE_ID";
  class CommandError extends Error { code: CommandErrorCode; detail?: string }
  function applyCommand(doc: VectorDocument, cmd: Command): { doc: VectorDocument; inverse: Command };
  class History {
    constructor(doc: VectorDocument, opts?: { limit?: number /*default 200*/ });
    readonly doc: VectorDocument;
    execute(cmd: Command): VectorDocument;   // aplica, guarda inverso, limpia redo
    undo(): VectorDocument | null; redo(): VectorDocument | null;
    canUndo(): boolean; canRedo(): boolean;
    subscribe(fn: (doc: VectorDocument) => void): () => void;
  }
  function groupCommands(doc: VectorDocument, ids: string[], opts?: { clip?: boolean }): Command;  // batch
  function ungroupCommands(doc: VectorDocument, groupId: string): Command;                       // batch
  function colorModeCommands(doc: VectorDocument, mode: ColorMode): Command;                     // batch
  ```

Reglas fijas:
- `updateNode.patch`: claves de primer nivel reemplazan; `transform` y `style` se fusionan un nivel (`style.stroke` se reemplaza entero). `id` y `type` no se pueden cambiar (→ `INVALID_VALUE`). El nodo resultante se valida con `SceneNodeSchema` (falla → `INVALID_VALUE` con el mensaje de zod en `detail`).
- `createNode` con un id que ya existe → `DUPLICATE_ID`. `moveNode` a sí mismo o a un descendiente → `INVALID_PARENT`.
- `setVariable` valida el tipo del valor contra la variable (`INVALID_VALUE`). `removeAsset` de un asset referenciado por un nodo o variable → `ASSET_IN_USE`.
- `batch` es atómico: si un subcomando falla, el documento queda como estaba y se relanza el error. Su inverso es un `batch` con los inversos en orden invertido.
- `groupCommands`: crea un grupo en el padre e índice del primer id (orden del documento) y mueve los nodos adentro conservando su orden; todos deben compartir padre (si no, `INVALID_PARENT`). `colorModeCommands`: `updateDocument{colorMode}` + `updateNode` de cada fill/stroke + `setVariable` de cada variable color, todo con `convertColor`.

- [ ] **Step 1: Escribir los tests que fallan**

```ts
it("create + undo restores", () => { /* createNode → History.undo → doc toEqual original */ });
it("delete + undo restores at same index", () => { /* 3 rects, borrar el del medio, undo → mismo orden de ids */ });
it("updateNode merges style one level", () => {
  const { doc } = applyCommand(d, { type: "updateNode", id: r.id, patch: { style: { fill: cmyk(0,0,0,100) } } });
  expect(findNode(doc, r.id)!.node.style.stroke).toEqual(r.style.stroke);
});
it("invalid patch rejected", () =>
  expect(() => applyCommand(d, { type: "updateNode", id: r.id, patch: { radius: [-5,0,0,0] } })).toThrow(expect.objectContaining({ code: "INVALID_VALUE" })));
it("batch is atomic", () => { /* batch [create ok, update id inexistente] → throws NODE_NOT_FOUND, history.doc sin cambios */ });
it("setVariable type check", () => { /* variable color, setVariable "hola" → INVALID_VALUE */ });
it("removeAsset in use", () => { /* image node usa asset → ASSET_IN_USE */ });
it("moveNode into own descendant", () => { /* → INVALID_PARENT */ });
it("group/ungroup roundtrip", () => { /* group 2 rects → 1 grupo con 2 hijos; ungroup → orden e índices originales */ });
it("colorMode to cmyk converts fills and variables, undoable", () => { /* fill rgb(0,0,0) → cmyk(0,0,0,100); undo → rgb */ });
it("redo cleared after execute", () => { /* undo, execute otro → canRedo false */ });
it("history limit", () => { /* limit 2, 3 executes → solo 2 undos */ });
it("input never mutated", () => { /* deepFreeze(doc) y aplicar cada tipo de comando */ });
```

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/commands.test.ts` — Expected: FAIL

- [ ] **Step 3: Implementar `types.ts`, `apply.ts`, `history.ts`, `helpers.ts`**

- [ ] **Step 4: Correr y verificar que pasa** — mismo comando y `pnpm typecheck` — Expected: PASS

- [ ] **Step 5: Commit** — `git commit -m "feat(core): commands with undo/redo history"`

---

### Task 5: Geometría

**Files:**
- Create: `src/geometry/matrix.ts`, `src/geometry/shapes.ts`, `src/geometry/svgpath.ts`, `src/geometry/bounds.ts`
- Test: `test/geometry.test.ts`

**Interfaces:**
- Consumes: tipos de Task 2, `walkNodes` (Task 3)
- Produces:
  ```ts
  type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number]; // x' = a·x + c·y + e ; y' = b·x + d·y + f
  const IDENTITY: Matrix;
  function fromTransform(t: Transform): Matrix;           // translate(x,y) · rotate(rotation°) · scale(scaleX,scaleY), rotación sobre el origen local
  function multiply(m: Matrix, n: Matrix): Matrix;        // m luego n aplicado primero: multiply(parent, child)
  function applyToPoint(m: Matrix, p: Point): Point;
  function invert(m: Matrix): Matrix;
  type Segment = { type: "M"|"L"; x: number; y: number } | { type: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number } | { type: "Z" };
  type Subpath = Segment[];
  function nodeToSubpaths(node: RectNode|EllipseNode|LineNode|PathNode|ImageNode|ReferenceNode): Subpath[]; // coords locales
  function transformSubpaths(s: Subpath[], m: Matrix): Subpath[];
  function toSvgPathData(s: Subpath[]): string;           // números con hasta 4 decimales, sin ceros de más
  type Box = { x: number; y: number; width: number; height: number };
  function subpathsBounds(s: Subpath[]): Box | null;      // exacto: extremos de cúbicas por raíces de la derivada
  function nodeWorldMatrix(doc: VectorDocument, id: string): Matrix;   // producto de transforms de ancestros
  function nodeBounds(doc: VectorDocument, id: string, measureText?: (n: TextNode) => Box): Box | null; // mundo, sin grosor de trazo; grupo = unión; grupo con clip = bounds de la máscara
  ```

Rect: radios limitados cada uno a `min(width,height)/2`; esquinas con cúbicas `κ = 0.5522847498`; empieza en `(r_tl, 0)` sentido horario. Elipse: 4 cúbicas desde `(w, h/2)`. Línea: `M p0 L p1`. Path: entre puntos usa `C` con `out` del anterior e `in` del siguiente (un handle `null` = el propio punto); `closed` agrega el tramo de cierre y `Z`. Image/reference: rectángulo `0,0,width,height`.

- [ ] **Step 1: Escribir los tests que fallan**

```ts
it("transform order", () => expect(applyToPoint(fromTransform({ x: 10, y: 0, rotation: 90, scaleX: 2, scaleY: 1 }), { x: 1, y: 0 })).toEqual({ x: 10, y: 2 })); // usar toBeCloseTo por coordenada
it("invert", () => { /* applyToPoint(invert(m), applyToPoint(m,p)) ≈ p */ });
it("rect no radius", () => expect(toSvgPathData(nodeToSubpaths(createRect({ width: 10, height: 5 })))).toBe("M0 0L10 0L10 5L0 5Z"));
it("radius clamped", () => expect(subpathsBounds(nodeToSubpaths(createRect({ width: 10, height: 4, radius: [50,50,50,50] })))).toEqual({ x: 0, y: 0, width: 10, height: 4 }));
it("ellipse bounds exact", () => { /* elipse 20×10 → bounds 0,0,20,10 (toBeCloseTo 6 decimales) */ });
it("cubic extrema bounds", () => { /* path M0 0 C0 10 10 10 10 0 → height 7.5 */ });
it("nested world bounds", () => { /* rect 10×10 en grupo con x=5, capa → x=5 */ });
it("clip group bounds = mask", () => { /* grupo clip: máscara 10×10, imagen 100×100 → 10×10 */ });
```

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/geometry.test.ts` — Expected: FAIL
- [ ] **Step 3: Implementar los cuatro módulos**
- [ ] **Step 4: Correr y verificar que pasa** — Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(core): geometry, shape paths and exact bounds"`

---

### Task 6: Fuentes y layout de texto

**Files:**
- Create: `src/text/fonts.ts`, `src/text/layout.ts`, `test/fixtures/fonts/` (copiar `/usr/share/fonts/noto/NotoSans-Regular.ttf` y `NotoSans-Bold.ttf`, más el texto de la licencia OFL 1.1 en `OFL.txt`)
- Test: `test/text.test.ts`

**Interfaces:**
- Consumes: `TextNode` (Task 2), `Subpath`, `Box` (Task 5)
- Produces:
  ```ts
  class FontNotFoundError extends Error { family: string; weight: number; style: string }
  class FontLibrary {
    add(assetId: string, bytes: Uint8Array): { family: string; weight: number; style: "normal"|"italic" }; // lee name/OS2 con opentype.parse
    match(family: string, weight: number, style: "normal"|"italic"): { assetId: string; font: opentype.Font }; // misma familia+estilo y peso más cercano; si no, misma familia cualquier estilo; si no, FontNotFoundError
    families(): string[];
  }
  type TextLine = { text: string; x: number; baseline: number; width: number };   // mm, coords locales del nodo
  type TextLayout = { lines: TextLine[]; fontSize: number /*pt efectivo*/; overflow: boolean; bounds: Box; outline: Subpath[] };
  function layoutText(node: TextNode, content: string, fonts: FontLibrary): TextLayout;
  ```

Reglas fijas: escala `mmPerUnit = size·25.4/72 / unitsPerEm`; avance = `advanceWidth + kerning` (`font.getKerningValue`); alto de línea `lineHeight · size` en mm; primera línea con baseline en `ascender` escalado. `\n` siempre corta; en `box` además se corta por espacios cuando la línea excede `width` (una palabra más ancha que la caja queda sola en su línea). Alineación: en `box` dentro de `width`; en `point` respecto de x=0 (`left` empieza en 0, `center` centrada en 0, `right` termina en 0). `overflow: "shrink"` solo en `box`: si alto total > `height` o alguna palabra > `width`, búsqueda binaria del tamaño entre 1 pt y `font.size` con precisión 0.1 pt; si a 1 pt sigue sin entrar → `fontSize: 1, overflow: true`. `outline`: `font.getPath(line.text, x, baseline, sizeEnMmUnidades)` por línea, comandos `Q` elevados a `C`. Glifos faltantes usan `.notdef`, sin error.

- [ ] **Step 1: Escribir los tests que fallan**

```ts
const lib = new FontLibrary(); lib.add("f1", readFixture("NotoSans-Regular.ttf")); lib.add("f2", readFixture("NotoSans-Bold.ttf"));
it("match nearest weight", () => expect(lib.match("Noto Sans", 600, "normal").assetId).toBe("f2"));
it("missing family", () => expect(() => lib.match("Arial", 400, "normal")).toThrow(FontNotFoundError));
it("point width = advances + kerning", () => { /* "TETE" 72pt: width ≈ suma calculada en el test con opentype directo */ });
it("box wraps", () => { /* "COLLECT THEM ALL!" 12pt, width 20mm → 2+ líneas, cada width <= 20 */ });
it("newline breaks", () => expect(layoutText(t({ content: "a\nb" }), "a\nb", lib).lines).toHaveLength(2));
it("center align point", () => { /* line.x ≈ -line.width/2 */ });
it("shrink fits", () => { /* "BARTOLOMEO" 40pt en caja 20×8 mm → fontSize < 40, overflow false, bounds.height <= 8 */ });
it("shrink gives up at 1pt", () => { /* palabra de 200 'W' en caja 5×5 → fontSize 1, overflow true */ });
it("visible does not shrink", () => { /* mismo caso con overflow visible → fontSize 40 */ });
it("missing glyph ok", () => expect(() => layoutText(t({}), "Hola 🦄", lib)).not.toThrow());
it("outline non-empty", () => expect(layoutText(t({}), "07", lib).outline.length).toBeGreaterThan(0));
```

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/text.test.ts` — Expected: FAIL
- [ ] **Step 3: Implementar `fonts.ts` y `layout.ts`**
- [ ] **Step 4: Correr y verificar que pasa** — Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(core): font library and text layout with shrink-to-fit"`

---

### Task 7: Variables y resolución

**Files:**
- Create: `src/variables/interpolate.ts`, `src/variables/resolve.ts`
- Test: `test/variables.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 5 (`nodeToSubpaths`, `subpathsBounds`), 6 (`FontLibrary`, `layoutText`)
- Produces:
  ```ts
  function interpolate(template: string, variables: Variable[]): { text: string; missing: string[]; mismatched: string[] };
  type ResolveIssue = { nodeId: string; kind: "missing_variable" | "type_mismatch" | "text_overflow" | "missing_font"; detail: string };
  type ResolvedDocument = { doc: VectorDocument; issues: ResolveIssue[]; layouts: Map<string, TextLayout> };
  function resolveDocument(doc: VectorDocument, fonts?: FontLibrary): ResolvedDocument;
  ```

Reglas fijas:
- `interpolate`: `{{nombre}}` con nombre válido; variables `text` y `number` (`String(value)`) se sustituyen; `color`/`image` → placeholder literal y `mismatched`; inexistente → literal y `missing`. `{{ nombre }}` con espacios también vale.
- Bindings: `style.fill`/`style.stroke.color` ← `color`; `asset` ← `image` (solo nodos `image`); `width`/`height`/`opacity`/`transform.*` ← `number`; `radius` ← `number` aplicado a las 4 esquinas. Variable inexistente → `missing_variable`; tipo incompatible → `type_mismatch`; en ambos casos la propiedad queda sin cambio.
- Imagen con `fit` `fill`/`fit` cuyo padre es grupo con `clip: true` y que no es la máscara: se recalcula su `width`, `height`, `transform.x/y` (rotación 0, escala 1) a partir de los bounds locales de la máscara y `asset.width/height` (px, solo proporción): `fill` = cubrir centrado, `fit` = contener centrado. `keep` o fuera de grupo clip → sin cambio.
- Texto: `content` interpolado. Con `fonts`: se hace layout, se guarda en `layouts` por id, y si `overflow: "shrink"` el `font.size` del nodo resuelto pasa a `layout.fontSize`; `layout.overflow` → issue `text_overflow`. Sin fuente disponible → issue `missing_font` y sin layout.
- `doc` de entrada no se muta; la salida es válida para `DocumentSchema`.

- [ ] **Step 1: Escribir los tests que fallan**

```ts
it("interpolates", () => expect(interpolate("#{{numero}} {{ nombre }}", vars).text).toBe("#07 TETE"));
it("missing stays literal", () => expect(interpolate("{{nope}}", vars)).toEqual({ text: "{{nope}}", missing: ["nope"], mismatched: [] }));
it("color in text is mismatch", () => expect(interpolate("{{fondo}}", vars).mismatched).toEqual(["fondo"]));
it("color binding", () => { /* rect con binding style.fill←fondo → fill = valor de fondo */ });
it("binding type mismatch keeps value and reports", () => { /* width←nombre(text) → width igual, issue type_mismatch */ });
it("image fill covers mask", () => { /* máscara 40×60 mm, asset 400×300 px → image height 60, width 80, x -20, y 0 */ });
it("image fit contains", () => { /* mismo → width 40, height 30, x 0, y 15 */ });
it("image keep untouched", () => { /* fit keep → igual que entrada */ });
it("text shrink applied", () => { /* caja chica + nombre largo → resolved font.size < original */ });
it("missing font reported", () => { /* family "Inexistente" → issue missing_font, sin throw */ });
it("output validates", () => expect(DocumentSchema.safeParse(resolveDocument(d, lib).doc).success).toBe(true));
```

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/variables.test.ts` — Expected: FAIL
- [ ] **Step 3: Implementar `interpolate.ts` y `resolve.ts`**
- [ ] **Step 4: Correr y verificar que pasa** — Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(core): variables, bindings and document resolution"`

---

### Task 8: Formato `.vct`

**Files:**
- Create: `src/vct/migrations.ts`, `src/vct/vct.ts`
- Test: `test/vct.test.ts`

**Interfaces:**
- Consumes: `DocumentSchema`, `newId`, tipos (Task 2)
- Produces:
  ```ts
  const CURRENT_FORMAT_VERSION = 1;
  type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;  // de versión n a n+1
  function migrate(raw: Record<string, unknown>, table?: Record<number, Migration>): Record<string, unknown>;
  type VctErrorCode = "NOT_A_ZIP" | "MISSING_DOCUMENT" | "INVALID_JSON" | "INVALID_DOCUMENT" | "MISSING_ASSET" | "UNSUPPORTED_VERSION";
  class VctError extends Error { code: VctErrorCode; detail?: string }
  type VctFile = { document: VectorDocument; assets: Map<string, Uint8Array> /*por asset id*/; preview?: Uint8Array };
  function writeVct(file: VctFile): Uint8Array;
  function readVct(bytes: Uint8Array): VctFile;
  function newFromTemplate(file: VctFile, name?: string): VctFile;   // nuevo id, isTemplate false, name default "Sin título"; assets compartidos
  ```

Reglas fijas: `document.json` en UTF-8 con indentación de 2 espacios; cada asset en `asset.path`; `writeVct` lanza `VctError("MISSING_ASSET")` si un asset del índice no tiene bytes y omite bytes sin entrada en el índice. `readVct`: zip ilegible → `NOT_A_ZIP`; sin `document.json` → `MISSING_DOCUMENT`; JSON roto → `INVALID_JSON`; `formatVersion` mayor a `CURRENT_FORMAT_VERSION` o no numérico → `UNSUPPORTED_VERSION`; tras `migrate`, falla de `DocumentSchema` → `INVALID_DOCUMENT` (detalle de zod); asset indexado ausente en el zip → `MISSING_ASSET` con el id. Usar `zipSync`/`unzipSync`/`strToU8`/`strFromU8` de fflate; imágenes y PDF ya comprimidos se guardan con `level: 0`.

- [ ] **Step 1: Escribir los tests que fallan**

```ts
it("roundtrip", () => { /* doc con imagen + variable; readVct(writeVct(f)) → document toEqual, assets bytes iguales */ });
it("not a zip", () => expect(() => readVct(new Uint8Array([1,2,3]))).toThrow(expect.objectContaining({ code: "NOT_A_ZIP" })));
it("invalid json", () => { /* zip con document.json "{" → INVALID_JSON */ });
it("missing asset on read", () => { /* zip sin assets/<id>.png → MISSING_ASSET */ });
it("missing asset on write", () => { /* índice con asset sin bytes → MISSING_ASSET */ });
it("newer version", () => { /* formatVersion 2 → UNSUPPORTED_VERSION */ });
it("invalid document", () => { /* page.width "x" → INVALID_DOCUMENT */ });
it("migrate runs chain", () => expect(migrate({ formatVersion: 0, a: 1 }, { 0: r => ({ ...r, formatVersion: 1, b: 2 }) })).toEqual({ formatVersion: 1, a: 1, b: 2 }));
it("newFromTemplate", () => { /* id distinto, isTemplate false, name "Sin título", layers iguales */ });
```

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/vct.test.ts` — Expected: FAIL
- [ ] **Step 3: Implementar `migrations.ts` y `vct.ts`**
- [ ] **Step 4: Correr y verificar que pasa** — Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(core): .vct read/write with migrations"`

---

### Task 9: Exportación SVG

**Files:**
- Create: `src/export/svg.ts`, `test/fixtures/images/red-4x2.png` (generarlo una vez con un script desechable o a mano: PNG 4×2 px rojo opaco)
- Test: `test/export-svg.test.ts`

**Interfaces:**
- Consumes: `resolveDocument` (Task 7), geometría (Task 5), `toCssColor` (Task 1), `encodeBase64` (Task 2)
- Produces:
  ```ts
  type ExportOptions = { assets: Map<string, Uint8Array>; fonts?: FontLibrary; includeReferences?: boolean /*default false*/ };
  function exportSvg(doc: VectorDocument, opts: ExportOptions): string;
  ```

Reglas fijas: siempre exporta el documento resuelto. Raíz `<svg xmlns="http://www.w3.org/2000/svg" width="{w}mm" height="{h}mm" viewBox="0 0 {w} {h}">`. Cada nodo/capa visible → `<g transform="matrix(a b c d e f)" opacity="..">` (omitir atributos identidad/1). Formas y texto → `<path d>` (texto siempre como contorno usando `layout.outline`; si falta fuente se omite el nodo). `fill`/`stroke` con `toCssColor`; `fill="none"` si null; stroke con `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-dasharray`. Grupo clip → `<clipPath id="clip-{groupId}">` con el path de la máscara (con su transform) y `clip-path="url(#clip-{groupId})"` sobre el resto de hijos; la máscara no se dibuja. Imagen → `<image href="data:{mime};base64,..." width height preserveAspectRatio="none"/>`. Texto escapado en atributos (`&`, `<`, `"`).

- [ ] **Step 1: Escribir los tests que fallan**

```ts
it("page size in mm", () => expect(svg).toContain('width="210mm" height="297mm" viewBox="0 0 210 297"'));
it("rect path and fill", () => expect(svg).toMatch(/<path d="M0 0L10 0L10 5L0 5Z" fill="rgba\(255,0,0,1\)"/));
it("cmyk fill converted", () => { /* fill cmyk(0,0,0,100) → "rgba(0,0,0,1)" */ });
it("clip group", () => { expect(svg).toContain("<clipPath"); expect(svg).toContain('clip-path="url(#clip-'); });
it("image embedded", () => expect(svg).toContain('href="data:image/png;base64,'));
it("hidden omitted", () => { /* nodo visible false con name único → su path no aparece */ });
it("reference excluded by default", () => { /* sin <image> para el pdf */ });
it("text as outline", () => { expect(svg).not.toContain("<text"); /* y hay path del nodo texto */ });
it("variables applied", () => { /* fill bound a variable → color de la variable */ });
```

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/export-svg.test.ts` — Expected: FAIL
- [ ] **Step 3: Implementar `src/export/svg.ts`**
- [ ] **Step 4: Correr y verificar que pasa** — Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(core): SVG export"`

---

### Task 10: Exportación PDF

**Files:**
- Create: `src/export/pdf.ts`
- Test: `test/export-pdf.test.ts`, `test/helpers/pdf-content.ts`

**Interfaces:**
- Consumes: `ExportOptions` (Task 9), `resolveDocument`, geometría
- Produces:
  ```ts
  function exportPdf(doc: VectorDocument, opts: ExportOptions): Promise<Uint8Array>;
  ```

Reglas fijas:
- Página `[w·72/25.4, h·72/25.4]` pt. Primer operador: `cm` con `[72/25.4, 0, 0, -72/25.4, 0, alturaPt]` para dibujar en mm con y hacia abajo.
- Cada nodo entre `q`/`Q`, con `cm` de su matriz local. Opacidad (nodo · capa) vía ExtGState propio (`ca` y `CA`) registrado en los recursos de la página.
- Colores: `cmyk` → operadores `k`/`K` con valores/100 (DeviceCMYK, **sin pasar por RGB**); `rgb` → `rg`/`RG` con valores/255. Stroke: `w` en mm (el `cm` base escala), `J`, `j`, `d`.
- Paths con los operadores de construcción de pdf-lib (`moveTo`, `lineTo`, `appendBezierCurve`, `closePath`) y `fill`/`stroke`/`fillAndStroke` vía `page.pushOperators`.
- Grupo clip: path de la máscara + `W n` dentro del `q` del grupo; la máscara no se pinta.
- Imagen: `embedPng`/`embedJpg` según `mime`, XObject en recursos, dibujada con `cm [width 0 0 -height 0 height]` y `Do` (compensa el eje y invertido).
- Texto: `layout.outline` rellenado (sin fuentes PDF).
- `test/helpers/pdf-content.ts`: `pageContent(bytes): Promise<string>` que carga con `PDFDocument.load` y decodifica los content streams de la página 1 (`decodePDFRawStream` para streams comprimidos).

- [ ] **Step 1: Escribir los tests que fallan**

```ts
it("A4 size in points", async () => { const p = (await PDFDocument.load(bytes)).getPage(0); expect(p.getWidth()).toBeCloseTo(595.28, 1); expect(p.getHeight()).toBeCloseTo(841.89, 1); });
it("cmyk black stays cmyk", async () => expect(await pageContent(bytesCmykBlack)).toMatch(/\b0 0 0 1 k\b/));
it("rgb red", async () => expect(await pageContent(bytesRed)).toMatch(/\b1 0 0 rg\b/));
it("clip uses W n", async () => expect(await pageContent(bytesClip)).toMatch(/W\s+n/));
it("image xobject drawn", async () => expect(await pageContent(bytesImg)).toMatch(/\/\S+ Do/));
it("reference excluded", async () => expect(await pageContent(bytesRef)).not.toMatch(/ Do/));
it("hidden excluded", async () => { /* único nodo oculto → contenido sin operadores de relleno f/B */ });
it("text exported as outline", async () => { /* nodo texto "07" → contiene operadores c (curvas) y ninguno BT */ });
```

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/export-pdf.test.ts` — Expected: FAIL
- [ ] **Step 3: Implementar `src/export/pdf.ts` y el helper de test**
- [ ] **Step 4: Correr y verificar que pasa** — Expected: PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(core): vector PDF export with exact CMYK"`

---

### Task 11: API pública y prueba de punta a punta "caja"

**Files:**
- Modify: `src/index.ts` (re-exportar todo lo listado en Interfaces de Tasks 1–10)
- Test: `test/e2e-box.test.ts`

**Interfaces:**
- Consumes: todo lo anterior, solo vía `import { ... } from "../src/index"`.
- Produces: la API pública de `@vector/core` que usarán los planes 2 y 3.

- [ ] **Step 1: Escribir el test que falla**

Arma con `History` y comandos una caja mínima en un documento CMYK de 300×200 mm: rect de troquel con stroke negro 0.25 mm y `fill: null`; variables `numero` (text "07"), `nombre` (text "TETE"), `fondo` (color `cmyk(55,0,90,20)`), `foto` (image → asset `red-4x2.png`); un rect de fondo con binding `style.fill←fondo`; un grupo clip con máscara rect 40×60 y una imagen con binding `asset←foto`; textos `"{{numero}}"` y `"{{nombre}}"` en caja 30×10 mm con `Noto Sans` embebida como asset fuente. Después: `setVariable numero "08"` y `nombre "BARTOLOMEO"`; `writeVct` → `readVct`; `exportPdf` y `exportSvg`.
Asserts: el documento releído es igual; `resolveDocument` sin issues de tipo `missing_variable`, `missing_font` ni `type_mismatch`; el PDF contiene `0.55 0 0.9 0.2 k`; el SVG contiene un `clipPath`; `undo` dos veces devuelve `numero` a `"07"`.

- [ ] **Step 2: Correr y verificar que falla** — Run: `pnpm --filter @vector/core exec vitest run test/e2e-box.test.ts` — Expected: FAIL (exports faltantes en `index.ts`)
- [ ] **Step 3: Completar `src/index.ts`**
- [ ] **Step 4: Correr toda la suite y typecheck** — Run: `pnpm test && pnpm typecheck` — Expected: todo PASS, sin errores
- [ ] **Step 5: Commit** — `git commit -m "feat(core): public API and end-to-end box test"`
