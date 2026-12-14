# Vector Servidor + MCP (`@vector/server`, `@vector/mcp`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que la IA pueda crear, abrir, editar, ver (PNG), deshacer, guardar y exportar documentos `.vct` por MCP, operando sobre archivos o, si el documento está abierto en el editor, a través de él.

**Architecture:** Se suma a core un renderer Canvas 2D sin DOM (`renderToContext`) que usarán el servidor (con `@napi-rs/canvas`) y el editor del plan 3 (canvas del navegador), así pantalla y preview salen del mismo código. Las operaciones sobre documentos se definen una sola vez como `Operation` (unión zod, direccionada por ruta absoluta del `.vct`). `DocumentSession` las ejecuta sobre un documento en memoria. `Workspace` agrega archivo (abrir, guardar atómico, autosave). El hub (HTTP + WebSocket en `127.0.0.1`) reenvía cada operación al editor si tiene abierta esa ruta, y si no la ejecuta con `Workspace`. El servidor MCP traduce herramientas a operaciones y las manda al hub, o a un `Workspace` propio si el hub no está corriendo.

**Tech Stack:** Lo del plan 1, más `@modelcontextprotocol/sdk@^1.32`, `@napi-rs/canvas@^1.2`, `pdfjs-dist@^6.5` (build `legacy`), `ws@^8` + `@types/ws`, `tsx` para correr los binarios, `fc-list` (fontconfig) para las fuentes del sistema.

**Spec:** `docs/superpowers/specs/2026-12-13-vector-mvp-design.md`. También: `docs/superpowers/reviews/2026-12-13-vector-core-final-review.md` (pendientes heredados del plan 1).

Este es el plan 2 de 3. Plan 1 (núcleo) está en `main`. Plan 3: editor visual.

## Global Constraints

- Todo lo del plan 1 sigue vigente para `packages/core` (sin DOM ni APIs de Node en `src/`, ESM, `strict`, `noUncheckedIndexedAccess`, mm, colores, `.vct` v1).
- `packages/server` y `packages/mcp` son Node (pueden usar `fs`, `Buffer`, `@types/node`); ESM, `strict`, `noUncheckedIndexedAccess`; tests con Vitest; typecheck con `tsc --noEmit`.
- Los binarios corren con `tsx` (los paquetes se consumen desde `src/*.ts`, sin build): `vector serve` = `tsx packages/server/src/cli.ts`, MCP = `tsx packages/mcp/src/main.ts`.
- Los documentos se identifican por **ruta absoluta** de un archivo que termina en `.vct`. Toda ruta relativa o sin `.vct` → error `INVALID_PATH`.
- El servidor escucha **solo en `127.0.0.1`**, puerto por defecto **`7431`** (env `VECTOR_PORT`). El WebSocket del hub está en **`/hub`** y rechaza conexiones con header `Origin` que no sea `http://127.0.0.1:<puerto>` ni `http://localhost:<puerto>` (los clientes Node no mandan `Origin` y se aceptan).
- **El editor es la autoridad**: una operación sobre una ruta que el editor registró como abierta se reenvía al editor; nunca se lee ni escribe ese archivo por fuera de él.
- Toda edición de la IA entra al historial como **una sola entrada** (un `batch` con `label`) para que un Ctrl+Z la deshaga entera.
- Guardado atómico: escribir `<ruta>.tmp` y `rename`. Autosave: `<ruta>.autosave` después de cada operación que muta; se borra al guardar.
- Nunca extraer assets a disco usando la ruta guardada dentro del `.vct` (heredado del plan 1).
- Toda fuente usada por un texto se incrusta en el documento (`ensureFontAssets`) antes de renderizar, exportar o guardar.
- Render: opacidad de grupo multiplicada en cada hoja (igual que el PDF); colores CMYK mostrados con `cmykToRgb` de core; miter limit `MITER_LIMIT` (10).
- PNG: tamaño en px = `round(mm * dpi / 25.4)`. `render_preview` por defecto 96 dpi, máximo 4096 px por lado (si se pasa, baja el dpi).
- Gestor de paquetes: **pnpm** siempre. Commits terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Editor caído a mitad de un pedido:** el MCP manda una operación que se reenvía al editor y el editor se desconecta o no responde. El MCP debe recibir error `EDITOR_UNAVAILABLE` en ≤ 10 s, la ruta deja de figurar como abierta y nadie escribe el archivo por fuera. → test en Task 8.
2. **Proceso MCP o servidor muere con cambios sin guardar:** las ediciones no se pierden; al reabrir, `open` avisa que hay autosave más nuevo y `recover: true` lo usa. → test en Task 7.
3. **Fuente pedida que no existe en el sistema:** `create_node` de un texto con familia inexistente devuelve error claro `FONT_NOT_FOUND` (con la familia) y no deja el documento a medias. → test en Task 6.
4. **Entrada de la IA mal formada** (tipo de nodo inválido, claves de más, id inexistente, color fuera de rango): error con código y detalle, documento sin cambios, historial sin entrada nueva. → tests en Tasks 1 y 6.
5. **PDF de calco raro** (página fuera de rango, PDF dañado, página apaisada): error `INVALID_PDF`/`PAGE_OUT_OF_RANGE`, o la referencia con las medidas reales en mm. → tests en Task 4.

---

## File Structure

```
packages/core/src/
  commands/schema.ts          CommandSchema (zod) + validateCommand
  summary.ts                  summarizeDocument
  render/context.ts           Render2DContext (interfaz mínima, sin DOM)
  render/canvas.ts            renderToContext
packages/server/
  package.json                @vector/server (bin: vector)
  tsconfig.json, vitest.config.ts
  src/
    render/png.ts             renderPng (napi canvas)
    render/images.ts          decodeImage, imageSize
    pdf/pdf.ts                pdfInfo, rasterizePdfPage
    fonts/system.ts           parseFcList, SystemFonts
    fonts/embed.ts            ensureFontAssets, fontLibraryFor
    protocol.ts               Operation, OperationResult, VectorError
    session.ts                DocumentSession
    workspace.ts              Workspace (archivos)
    hub.ts                    startServer (HTTP + WS)
    cli.ts                    vector serve
  test/…
packages/mcp/
  package.json                @vector/mcp
  src/
    backend.ts                Backend, LocalBackend, HubBackend, connectBackend
    tools.ts                  registerTools(server, backend)
    main.ts                   stdio
  test/…
.mcp.json                     registra el MCP para Claude Code en este repo
```

---

### Task 1: Core — validación de comandos, resumen del documento y pendientes del plan 1

**Files:**
- Create: `packages/core/src/commands/schema.ts`, `packages/core/src/summary.ts`
- Modify: `packages/core/src/commands/apply.ts`, `packages/core/src/commands/types.ts`, `packages/core/src/index.ts`, `packages/core/package.json`
- Test: `packages/core/test/command-schema.test.ts`, `packages/core/test/summary.test.ts`

**Interfaces:**
- Consumes: `Command`, `applyCommand`, `CommandError`, esquemas de `model/schema.ts`, `nodeBounds`, `resolveDocument`.
- Produces:
  - `CommandSchema: z.ZodType<Command>` y `validateCommand(input: unknown): Command` (tira `CommandError("INVALID_COMMAND", detalle con la ruta zod)`).
  - `CommandErrorCode` suma `"INVALID_COMMAND"`.
  - `applyCommand` valida su entrada con `validateCommand` (un comando mal formado nunca tira `TypeError`).
  - `updateLayer` / `updateDocument` guardan el valor parseado y rechazan claves desconocidas (como `createNode`).
  - `summarizeDocument(doc: VectorDocument, fonts?: FontLibrary): DocumentSummary` con
    `DocumentSummary = { name; colorMode; page: {width,height}; variables: Variable[]; assets: {id,kind,name}[]; layers: SummaryNode[] }` y
    `SummaryNode = { id; type; name?; visible; locked; bounds: Box | null; text?: string; bindings?: Binding[]; children?: SummaryNode[] }` (para capas `type: "layer"`). `bounds` en coordenadas de página (mm, del documento resuelto); `text` es el contenido resuelto.
  - `packages/core/package.json` suma `"exports": { ".": "./src/index.ts" }` y `"types": "src/index.ts"`.

- [ ] **Step 1: Tests que fallan.**
  - `validateCommand` acepta un comando de cada tipo (los 14 del union) armado con las fábricas.
  - `validateCommand({type:"createNode", parentId:"x"})` → `INVALID_COMMAND` y el detalle menciona `node`.
  - `{type:"nope"}` → `INVALID_COMMAND`.
  - `applyCommand(doc, {type:"updateNode"} as any)` → `CommandError` (no `TypeError`).
  - `updateLayer` con `{patch:{name:"a", extra:1}}` → `INVALID_VALUE`.
  - `updateDocument` con `metadata` que trae claves anidadas extra → el valor guardado es el parseado.
  - `summarizeDocument` de una caja chica (un rect 10×5 en x=2,y=3, un grupo con un texto `{{nombre}}`) → el rect tiene bounds `{x:2,y:3,width:10,height:5}`, el texto tiene `text: "TETE"`, las capas listan sus hijos en orden, las variables aparecen.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/command-schema.test.ts test/summary.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** `CommandSchema` es `z.discriminatedUnion("type", …)` con `batch` recursivo vía getter. Para `updateNode` el `patch` queda `z.record(z.string(), z.unknown())`, porque su validación ya la hace `applyCommand`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): command schema, document summary, stricter layer/document updates`

---

### Task 2: Core — renderer Canvas 2D sin DOM

**Files:**
- Create: `packages/core/src/render/context.ts`, `packages/core/src/render/canvas.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/render-canvas.test.ts` (+ `test/helpers/recording-context.ts`)

**Interfaces:**
- Consumes: `resolveDocument`, `assertTextLaidOut`, `nodeToSubpaths`, `fromTransform`, `cmykToRgb`, `isDashed`, `MITER_LIMIT`, `ExportError`.
- Produces:
  - `Render2DContext`: el subconjunto de `CanvasRenderingContext2D` que se usa, declarado en core sin tipos DOM:
    - estado y transformación: `save`, `restore`, `transform(a,b,c,d,e,f)`;
    - trazado: `beginPath`, `moveTo`, `lineTo`, `bezierCurveTo`, `closePath`, `fill(rule?: "nonzero")`, `stroke`, `clip`;
    - estilo: `fillStyle`, `strokeStyle`, `lineWidth`, `lineCap`, `lineJoin`, `miterLimit`, `setLineDash(number[])`, `globalAlpha`;
    - imágenes: `drawImage(image: unknown, x, y, w, h)`.
  - `RenderOptions = { fonts: FontLibrary; images: Map<string, unknown>; references?: Map<string, unknown>; includeReferences?: boolean; background?: Color | null }`.
    - `images` va por asset id.
    - `references` va por clave `` `${assetId}#${page}` ``.
  - `renderToContext(ctx: Render2DContext, doc: VectorDocument, opts: RenderOptions): void`. Dibuja en mm, así que quien llama pone la escala px/mm con `ctx.transform`. Si hay `background`, primero pinta la página.
- Reglas: mismo recorrido que `exportSvg` y `exportPdf`:
  - capas y nodos ocultos se saltean;
  - `assertTextLaidOut`;
  - clip con el primer hijo (si la máscara es un grupo, no recorta);
  - opacidad de grupo multiplicada en cada hoja, más el alpha del color;
  - `MISSING_ASSET` si falta una imagen visible;
  - un trazo de grosor 0 no se dibuja;
  - el dash solo se aplica si `isDashed`;
  - `references` solo si `includeReferences`: con raster → `drawImage` a `width×height`; sin raster → el mismo rectángulo gris punteado del SVG.

- [ ] **Step 1: Tests que fallan.** Usar un contexto grabador que registra llamadas y valores de propiedades.
  - Rect CMYK `cmyk(0,0,0,100)` → `fillStyle` igual a `toCssColor(cmykToRgb(...))` y un `fill`.
  - Clip group → `clip` antes de los hijos, con `save`/`restore` balanceados.
  - Nodo con opacidad 0.5 dentro de un grupo con opacidad 0.5 → `globalAlpha` 0.25 al dibujar.
  - Texto → `fill` del contorno, sin `fillText`.
  - Imagen → `drawImage(handle, 0, 0, w, h)` después de `transform`.
  - Referencia sin `includeReferences` → no se dibuja.
  - Referencia con `includeReferences` y raster → `drawImage`.
  - Nodo oculto → nada.
  - Texto sin fuente → `ExportError MISSING_FONT`.
  - `save`/`restore` balanceados en todos los casos.
- [ ] **Step 2:** correr el archivo → FAIL.
- [ ] **Step 3: Implementar.** Mirar `export/pdf.ts` como referencia de recorrido; no refactorizar los exportadores.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS. Confirmar que `src/render` no usa tipos DOM (el typecheck de core lo garantiza).
- [ ] **Step 5: Commit** `feat(core): DOM-free canvas renderer`

---

### Task 3: Server — paquete y render PNG

**Files:**
- Create: `packages/server/{package.json,tsconfig.json,vitest.config.ts}`, `packages/server/src/render/png.ts`, `packages/server/src/render/images.ts`
- Test: `packages/server/test/png.test.ts`

**Interfaces:**
- Consumes: `renderToContext`, `RenderOptions`, `FontLibrary`, `VctFile`.
- Produces:
  - `imageSize(bytes: Uint8Array): Promise<{width:number; height:number}>` (px).
  - `renderPng(file: VctFile, opts: { dpi: number; nodeId?: string; includeReferences?: boolean; background?: Color | null; maxPx?: number; references?: Map<string, unknown> }): Promise<{ png: Uint8Array; width: number; height: number; dpi: number }>`.
    - Sin `nodeId`: la página entera.
    - Con `nodeId`: recorta a los bounds del nodo más 2 mm de margen.
    - Fondo por defecto: blanco.
    - Si algún lado pasa `maxPx` (por defecto 4096), baja el dpi y devuelve el dpi efectivo.
    - Las fuentes salen de los assets `font` del archivo.
- Dependencias: `@vector/core` (`workspace:*`), `@napi-rs/canvas`. Dev: `vitest`, `typescript`, `@types/node`, `tsx`.

- [ ] **Step 1: Tests que fallan.** Usar `@napi-rs/canvas` (`loadImage`) para leer el PNG resultante y muestrear píxeles.
  - Documento 100×50 mm a 254 dpi → PNG de 1000×500 px.
  - Rect `rgb(255,0,0)` lleno en (10,10, 20×20 mm) → el píxel (200,200) es rojo y el (50,50) es blanco.
  - Rect `cmyk(0,0,0,100)` → píxel negro.
  - Clip group: rect máscara 20×20 mm y una imagen `red-4x2.png` de 40×40 mm → rojo dentro de la máscara y blanco fuera.
  - Texto "TETE" con NotoSans → hay píxeles oscuros dentro de su caja.
  - `nodeId` → el tamaño corresponde a bounds + 4 mm.
  - Documento 2000×2000 mm a 300 dpi → lado ≤ 4096 y `dpi` reducido.
  - Reusar los fixtures de `packages/core/test/fixtures` por ruta relativa.
- [ ] **Step 2:** `pnpm --filter @vector/server exec vitest run` → FAIL.
- [ ] **Step 3: Implementar** con `createCanvas`, `loadImage(Buffer)`, `ctx.transform(scale…)`, `canvas.encode("png")`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` desde la raíz → PASS (los scripts de la raíz recorren todos los paquetes).
- [ ] **Step 5: Commit** `feat(server): PNG rendering with napi canvas`

---

### Task 4: Server — PDF de calco: medidas y raster

**Files:**
- Create: `packages/server/src/pdf/pdf.ts`
- Modify: `packages/server/src/render/png.ts` (rasteriza las referencias cuando `includeReferences`)
- Test: `packages/server/test/pdf.test.ts`

**Interfaces:**
- Produces:
  - `pdfInfo(bytes: Uint8Array): Promise<{ pageCount: number; pages: { width: number; height: number }[] }>`, en **mm** (MediaBox con pdf-lib, respetando `/Rotate` 90/270).
  - `rasterizePdfPage(bytes: Uint8Array, page: number, dpi: number): Promise<unknown>` devuelve una imagen de `@napi-rs/canvas` lista para `drawImage`. Usa el build `legacy` de pdfjs-dist con `getDocument({data: copia de bytes})`.
  - Errores: `VectorError("INVALID_PDF")` y `VectorError("PAGE_OUT_OF_RANGE")`. `VectorError` vive en `protocol.ts`; crear ahí la clase mínima: `code` y `detail`.
  - `renderPng` con `includeReferences: true` rasteriza cada `reference` visible al dpi del render, con caché por `asset#page#dpi`.

- [ ] **Step 1: Tests que fallan.** Los fixtures se generan en el test con pdf-lib.
  - PDF A4 → `pdfInfo` da 210×297 mm (±0.01).
  - PDF apaisado con `/Rotate 90` → 297×210 mm.
  - 3 páginas → `pageCount: 3`.
  - Bytes basura → `INVALID_PDF`.
  - `rasterizePdfPage(..., 4, …)` sobre un PDF de 3 páginas → `PAGE_OUT_OF_RANGE`.
  - PDF con un rect negro lleno → el raster tiene píxeles negros en esa zona.
  - `renderPng` de un documento con un nodo `reference` y `includeReferences: true` → se ven los píxeles negros del PDF; con `false` → blanco.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): PDF info and page rasterizing for references`

---

### Task 5: Server — fuentes del sistema e incrustación

**Files:**
- Create: `packages/server/src/fonts/system.ts`, `packages/server/src/fonts/embed.ts`
- Test: `packages/server/test/fonts.test.ts`

**Interfaces:**
- Produces:
  - `parseFcList(output: string): SystemFontEntry[]` con `SystemFontEntry = { family: string; weight: number; style: "normal" | "italic"; path: string }`.
    - Formato de entrada: la salida de `fc-list --format '%{file}|%{family[0]}|%{weight}|%{slant}\n' :fontformat=TrueType` y `:fontformat=CFF`.
    - Peso: fontconfig `weight` → CSS (40→200, 50→300, 80→400, 100→500, 180→600, 200→700, 205→800, 210→900; el más cercano).
    - Estilo: `slant > 0` → `italic`.
    - Se descartan los `.ttc`.
  - `class SystemFonts { static load(): Promise<SystemFonts>; constructor(entries); match(family, weight, style): SystemFontEntry | null; families(): string[] }`.
    - `load` corre `fc-list` una vez.
    - `match` es exacto por familia (sin distinguir mayúsculas), con el peso más cercano y prefiriendo el mismo estilo.
  - `ensureFontAssets(file: VctFile, fonts: SystemFonts): Promise<{ commands: Command[]; assets: Map<string, Uint8Array> }>`.
    - Para cada texto (también los ocultos) cuya familia, peso y estilo no tenga ya un asset `font` → `addAsset` con id nuevo, `path: assets/<id>.ttf|otf`, `mime: font/ttf|font/otf`, y `family`/`weight`/`style` del archivo.
    - Si no hay match → `VectorError("FONT_NOT_FOUND", "<family> <weight> <style>")`.
  - `fontLibraryFor(file: VctFile): FontLibrary` arma la librería con los assets `font`.

- [ ] **Step 1: Tests que fallan.**
  - `parseFcList` con una salida de ejemplo escrita en el test (incluye un `.ttc`, un bold y un italic) → entradas correctas, sin el `.ttc`.
  - `match("noto sans", 700, "normal")` devuelve el Bold.
  - `match("Noto Sans", 600, "normal")` devuelve el más cercano.
  - `ensureFontAssets`, con un `SystemFonts` armado a mano que apunta a los fixtures NotoSans:
    - un texto Bold sin asset → 1 `addAsset` con `family: "Noto Sans"` y `weight: 700`;
    - si ya está → 0;
    - familia inexistente → `FONT_NOT_FOUND`.
  - Si `fc-list` existe en la máquina, `SystemFonts.load()` devuelve al menos una familia (`it.skipIf` si no existe).
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3: Implementar** (`child_process.execFile`, sin shell).
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): system font index and font embedding`

---

### Task 6: Server — protocolo de operaciones y `DocumentSession`

**Files:**
- Create/Modify: `packages/server/src/protocol.ts`, `packages/server/src/session.ts`
- Test: `packages/server/test/session.test.ts`

**Interfaces:**
- Produces (`protocol.ts`):
  - `VectorError extends Error { code: VectorErrorCode; detail?: string }`. Códigos:
    - entrada: `INVALID_PATH`, `INVALID_OPERATION`, `INVALID_COMMAND`, `NODE_NOT_FOUND`;
    - archivos: `FILE_NOT_FOUND`, `FILE_EXISTS`, `NOT_OPEN`, `INVALID_VCT`, `INVALID_IMAGE`;
    - PDF y fuentes: `INVALID_PDF`, `PAGE_OUT_OF_RANGE`, `FONT_NOT_FOUND`;
    - deshacer: `NOTHING_TO_UNDO`, `NOTHING_TO_REDO`;
    - editor y export: `EDITOR_UNAVAILABLE`, `EXPORT_FAILED`.
  - `toVectorError(e: unknown): VectorError` convierte `CommandError`/`VctError`/`ExportError` conservando el código cuando coincide; si no, `INVALID_COMMAND`/`INVALID_VCT`/`EXPORT_FAILED` con el código original en `detail`.
  - `OperationSchema`: unión zod discriminada por `op`, todas con `path: string` absoluto `.vct`:
    - archivo:
      - `create {path, name, width, height, colorMode}`
      - `open {path, recover?: boolean}`
      - `newFromTemplate {path, templatePath, name?}`
      - `save {path, saveAs?: string}`
      - `close {path}`
    - lectura: `summary {path}`, `getNode {path, id}`
    - edición:
      - `createNode {path, parentId?, index?, node: {type, …parcial}}`; sin `parentId` → primera capa
      - `updateNode {path, id, patch}`
      - `deleteNode {path, id}`
      - `groupNodes {path, ids, clip?}`
      - `reorderNode {path, id, parentId?, index}`
    - variables:
      - `addVariable {path, variable}`
      - `setVariable {path, name, value}`
      - `bindVariable {path, id, property, variable}`
    - historial: `undo {path}`, `redo {path}`
    - render y export:
      - `renderPreview {path, nodeId?, dpi?, includeReferences?}` (por defecto `true` en preview)
      - `export {path, format: "pdf"|"svg"|"png", outPath, dpi?, includeReferences?}`
    - importación:
      - `importImage {path, imagePath, parentId?, x?, y?, width?}`
      - `importPdf {path, pdfPath, page?, parentId?}`
  - `OperationResult` por operación (tipos TS):
    - las de edición devuelven `{ ids?: string[]; summary: DocumentSummary }`;
    - `renderPreview` → `{ png: base64, width, height, dpi }`;
    - `open`/`create` → `{ summary, recoveredAvailable: boolean }`;
    - `export` → `{ outPath, bytes }`.
  - `parseOperation(input: unknown): Operation` (lanza `INVALID_OPERATION`).
- Produces (`session.ts`):
  - `class DocumentSession { constructor(file: VctFile, deps: { systemFonts: SystemFonts; readFile(p): Promise<Uint8Array> }); get file(): VctFile; get dirty(): boolean; apply(op: EditOperation | ReadOperation | RenderOperation): Promise<OperationResult> }`.
    - Mantiene un `History` de core y los bytes de assets.
    - **Cada operación de edición = un solo `history.execute` de un `batch` con `label` = nombre de la operación.** Si cualquier comando falla, nada cambia.
    - `createNode`:
      - arma el nodo con la fábrica del tipo y `doc.colorMode`;
      - toma el `id` del parcial si viene, y si no, uno nuevo;
      - para textos, suma los `addAsset` de `ensureFontAssets` al mismo batch.
    - `bindVariable` reemplaza el binding con la misma `property`.
    - `importImage`:
      - si no se pasa `width`, el ancho sale de los px a 300 dpi;
      - asset con `path: assets/<id>.<ext>`;
      - mime por los magic bytes (PNG/JPEG; si no, `INVALID_IMAGE`).
    - `importPdf`: referencia con las medidas de `pdfInfo`, `locked: true`, opacidad 0.5, `page` por defecto 1.
    - `export` escribe a `outPath`. PNG con `renderPng` (dpi por defecto 300). PDF/SVG con `includeReferences` en `false` por defecto.
- Sin I/O de `.vct`: eso es del `Workspace`.

- [ ] **Step 1: Tests que fallan** (documento CMYK 300×200 nuevo, fixtures del core):
  - `createNode` de un rect → `ids` tiene el id nuevo y el summary lo lista. Su fill por defecto está en CMYK porque el documento es CMYK; este es el pendiente M2 del plan 1.
  - `createNode` con `{type:"rect", foo:1}` → `INVALID_COMMAND`, el documento no cambia y `canUndo` sigue igual.
  - `createNode` de texto `Noto Sans` 700 → se agrega el asset de fuente y **un** `undo` saca texto y fuente juntos.
  - Texto con familia `"No Existe"` → `FONT_NOT_FOUND` y sin cambios.
  - `updateNode` con id inexistente → `NODE_NOT_FOUND`.
  - `setVariable` + `bindVariable` (fill ← `fondo`) → el summary lo refleja.
  - `groupNodes` con `clip` → un grupo con los dos ids.
  - `undo` sin historial → `NOTHING_TO_UNDO`.
  - `renderPreview` → PNG válido (magic bytes) con el tamaño a 96 dpi.
  - `export` pdf/svg/png a un directorio temporal → los archivos existen y el PDF contiene `/MediaBox [0 0 850.394 566.929]` (±0.01).
  - `importImage` de `red-4x2.png` → nodo image de 4·25.4/300 mm de ancho y asset con bytes.
  - `importPdf` de un A4 generado → referencia de 210×297 bloqueada.
  - `parseOperation({op:"summary", path:"rel.vct"})` → `INVALID_PATH`.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): operation protocol and document session`

---

### Task 7: Server — `Workspace`: archivos, guardado atómico y autosave

**Files:**
- Create: `packages/server/src/workspace.ts`
- Test: `packages/server/test/workspace.test.ts`

**Interfaces:**
- Consumes: `DocumentSession`, `readVct`, `writeVct`, `newFromTemplate`, `renderPng`.
- Produces: `class Workspace { constructor(deps: { systemFonts: SystemFonts }); handle(op: Operation): Promise<OperationResult>; isOpen(path): boolean; closeAll(): Promise<void> }`.
  - `create`:
    - si ya existe el archivo → `FILE_EXISTS`;
    - crea el documento y una capa "Capa 1", lo escribe a disco y lo abre.
  - `open`:
    - lee y valida el `.vct`;
    - si `<path>.autosave` existe y es más nuevo, devuelve `recoveredAvailable: true`;
    - con `recover: true` abre el autosave.
  - Cualquier operación sobre una ruta no abierta la abre implícitamente (sin recover).
  - Después de cada operación que muta: escribe `<path>.autosave` (atómico).
  - `save`:
    - corre `ensureFontAssets`;
    - genera `preview.png` (256 px el lado mayor);
    - escribe atómico (`.tmp` + `rename`) y borra el autosave;
    - con `saveAs`, la sesión pasa a la ruta nueva.
  - `newFromTemplate`: lee `templatePath`, aplica `newFromTemplate` de core y escribe en `path` (`FILE_EXISTS` si existe).
  - `close`: descarta la sesión; el autosave queda.

- [ ] **Step 1: Tests que fallan** (en un directorio temporal):
  - `create` → archivo en disco que `readVct` abre y tiene una capa.
  - `create` dos veces → `FILE_EXISTS`.
  - `createNode` → existe `.autosave` y el `.vct` original no cambió.
  - `save` → el `.vct` tiene el nodo y `preview.png`, y el `.autosave` no existe.
  - Simular un crash: crear un nodo, después un `Workspace` nuevo → `open` da `recoveredAvailable: true`; `open recover:true` tiene el nodo.
  - `save saveAs` → existe el archivo nuevo y las operaciones siguientes van a la ruta nueva.
  - `newFromTemplate` desde una plantilla con `isTemplate: true` → el archivo nuevo tiene `isTemplate: false` y otro `id`.
  - `open` de un archivo que no es zip → `INVALID_VCT`.
  - `open` de una ruta inexistente → `FILE_NOT_FOUND`.
  - Si el `rename` falla, el original queda intacto: probarlo con un directorio de destino de solo lectura, o espiando la función de escritura.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3: Implementar** con `fs/promises`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): workspace with atomic save and autosave recovery`

---

### Task 8: Server — hub HTTP + WebSocket y `vector serve`

**Files:**
- Create: `packages/server/src/hub.ts`, `packages/server/src/cli.ts`
- Modify: raíz `package.json` (script `"vector": "tsx packages/server/src/cli.ts"`)
- Test: `packages/server/test/hub.test.ts`

**Interfaces:**
- Produces:
  - `startServer(opts: { port: number; editorDir?: string; workspace: Workspace; editorTimeoutMs?: number }): Promise<{ port: number; close(): Promise<void> }>`.
    - Escucha en `127.0.0.1`; `port: 0` elige un puerto libre.
    - HTTP:
      - `GET /` sirve `editorDir` (estático; si no hay, una página "Vector — el editor llega en el plan 3");
      - `GET /health` → `{ ok: true, name: "vector" }`.
    - WS `/hub`, con mensajes JSON:
      - cliente → servidor: `{ type: "hello", role: "editor" | "mcp" }`;
      - editor → servidor: `{ type: "opened", path }` y `{ type: "closed", path }`;
      - mcp → servidor: `{ type: "request", id, operation }`; servidor → mcp: `{ type: "response", id, ok: true, result } | { type: "response", id, ok: false, error: { code, detail } }`;
      - servidor → editor: `{ type: "request", id, operation }`; editor → servidor: `{ type: "response", id, … }` con la misma forma.
    - Ruteo:
      - si `operation.path` está registrada por un editor conectado → se reenvía a ese editor;
      - si no → `workspace.handle`;
      - un `create`/`open` de una ruta que el editor tiene abierta también se reenvía.
    - Si el editor se desconecta o pasa `editorTimeoutMs` (por defecto 10000) → `EDITOR_UNAVAILABLE`, y se borran sus rutas registradas.
    - Cuando el editor registra una ruta que el `Workspace` tiene abierta en una sesión sin guardar → el servidor le responde al editor `{ type: "conflict", path }` y no la registra. Regla simple: el editor no toma un archivo con cambios del MCP sin guardar; el plan 3 decide la interfaz.
    - `Origin` inválido → upgrade rechazado con 403.
  - `cli.ts`: `vector serve [--port N] [--editor-dir DIR]`. Imprime `Vector en http://127.0.0.1:N` y cierra limpio con SIGINT.

- [ ] **Step 1: Tests que fallan.** Clientes `ws` reales contra `startServer({port:0})`.
  - `/health` → ok.
  - MCP `create` + `createNode` + `summary` sin editor → lo responde el workspace.
  - Un editor falso hace `hello` + `opened` de la ruta → el `summary` del MCP llega al editor falso, que responde, y el MCP recibe esa respuesta. El archivo no se tocó: mtime igual.
  - El editor falso no responde → `EDITOR_UNAVAILABLE` en ≈ `editorTimeoutMs`; el test usa 200 ms.
  - El editor se desconecta → la siguiente operación la responde el workspace.
  - Conexión con `Origin: https://evil.example` → rechazada.
  - Operación mal formada → `ok: false, INVALID_OPERATION`.
  - Conflicto: workspace con cambios sin guardar en la ruta → `opened` recibe `conflict`.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3: Implementar** con `node:http` y `ws` (`WebSocketServer({ noServer: true })` en el `upgrade`).
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS. Correr `pnpm vector serve --port 0` a mano y `curl /health`.
- [ ] **Step 5: Commit** `feat(server): local hub with editor authority and vector serve`

---

### Task 9: MCP — herramientas, backends y registro en Claude Code

**Files:**
- Create: `packages/mcp/{package.json,tsconfig.json,vitest.config.ts}`, `packages/mcp/src/{backend.ts,tools.ts,main.ts}`, `.mcp.json`
- Test: `packages/mcp/test/tools.test.ts`

**Interfaces:**
- Consumes: `Operation`, `OperationResult`, `VectorError`, `Workspace`, `SystemFonts` de `@vector/server`. Agregar `packages/server/src/index.ts` con esos exports, y `"exports": {".": "./src/index.ts"}` en su `package.json`.
- Produces:
  - `interface Backend { kind: "hub" | "local"; send(op: Operation): Promise<OperationResult>; close(): Promise<void> }`.
    - `LocalBackend(workspace)`.
    - `HubBackend(url)`: WS con `hello role:"mcp"`, ids incrementales y timeout de 15 s.
  - `connectBackend(): Promise<Backend>` prueba `http://127.0.0.1:${VECTOR_PORT ?? 7431}/health`. Si responde `name: "vector"` usa el hub; si no, un `Workspace` local.
  - `registerTools(server: McpServer, backend: Backend)` registra las herramientas. Cada una con descripción en español e `inputSchema` zod; cada una arma su `Operation`.
    - Archivo: `create_document`, `open_document`, `save_document`, `new_from_template`, `close_document`.
    - Lectura: `get_document_summary`, `get_node`.
    - Edición: `create_node`, `update_node`, `delete_node`, `group_nodes`, `reorder_node`.
    - Variables: `list_variables` (sale del summary), `add_variable`, `set_variable`, `bind_variable`.
    - Historial: `undo`, `redo`.
    - Render y export: `render_preview`, que devuelve `content: [{type:"image", data, mimeType:"image/png"}, {type:"text", …dpi}]`, y `export`.
    - Importación: `import_image`, `import_pdf`.
  - Errores: `{ isError: true, content: [{type:"text", text: "<CODE>: <detail>"}] }`.
  - Éxito: JSON compacto del resultado. En las de edición, los `ids` creados más el summary.
  - `main.ts`: `McpServer({name:"vector", version:"0.1.0"})` + `connectBackend()` + `StdioServerTransport`. Nunca escribe a stdout fuera del transporte; los logs van a stderr.
  - `.mcp.json` en la raíz: `{"mcpServers":{"vector":{"command":"pnpm","args":["exec","tsx","packages/mcp/src/main.ts"]}}}`.

- [ ] **Step 1: Tests que fallan.** `Client` del SDK con `InMemoryTransport.createLinkedPair()` y un `LocalBackend` sobre un directorio temporal.
  - `listTools` incluye las 22 herramientas.
  - `create_document` → `create_node` rect → `get_document_summary` lo lista.
  - `create_node` con tipo inválido → `isError` con `INVALID_COMMAND`.
  - `render_preview` → un content `image` con PNG válido.
  - `undo` → el rect desaparece.
  - `export` pdf → el archivo existe.
  - `connectBackend` sin servidor → `kind: "local"`.
  - `connectBackend` con `startServer({port:0})` y `VECTOR_PORT` seteado → `kind: "hub"`, y una herramienta funciona a través del hub.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS. Smoke: `printf` de un `initialize` + `tools/list` JSON-RPC a `pnpm exec tsx packages/mcp/src/main.ts` → responde con las herramientas.
- [ ] **Step 5: Commit** `feat(mcp): Vector MCP server with hub and local backends`

---

### Task 10: Punta a punta — la IA arma una caja

**Files:**
- Test: `packages/mcp/test/e2e-box.test.ts`
- Modify: `ROADMAP.md` (plan 2 terminado, próximo plan 3)

**Interfaces:**
- Consumes: todo lo anterior, solo a través de herramientas MCP (cliente del SDK en memoria).

- [ ] **Step 1: Escribir el test.** Correrlo dos veces: con `LocalBackend` y con hub + `startServer`.
  1. `create_document` CMYK 160×140.
  2. Troquel: rect con trazo negro 0.25 mm y sin relleno.
  3. Variables `numero`, `nombre`, `fondo` (`cmyk(55,0,90,20)`) y `foto`. `foto` entra con `import_image red-4x2.png`; después `add_variable` de tipo image con el asset devuelto.
  4. Rect de fondo con `bind_variable style.fill←fondo`.
  5. Rect máscara + imagen, unidos con `group_nodes clip:true`, y la imagen con `bind_variable asset←foto`.
  6. Texto `{{nombre}}` Noto Sans 700 en caja 56×12.
  7. `set_variable nombre BARTOLOMEO` → `render_preview` devuelve imagen.
  8. `save_document` → existe el `.vct` y `readVct` lo abre con el asset de fuente incrustado.
  9. `export` pdf → el contenido de página decodificado contiene `0.55 0 0.9 0.2 k`.
  10. `undo` → `nombre` vuelve a su valor anterior.
  11. Con hub: un editor falso registra la ruta → `get_document_summary` lo responde el editor falso.
- [ ] **Step 2:** correr → si falla, el bug está en una tarea anterior: arreglarlo ahí, con su test.
- [ ] **Step 3:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 4:** actualizar `ROADMAP.md`: el plan 2 pasa a ✅, el próximo paso es escribir el plan 3, y se agrega cómo arrancar `pnpm vector serve` y el MCP.
- [ ] **Step 5: Commit** `test(mcp): end-to-end box built through MCP tools`
