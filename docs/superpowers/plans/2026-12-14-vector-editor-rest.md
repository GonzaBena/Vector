# Vector Editor visual — resto para armar una caja (`@vector/editor`, plan 3b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que en el editor se pueda armar una caja completa sin pedirle nada a Claude: trazados con la pluma y edición de nodos, textos, fotos recortadas en formas, variables enlazadas, copiar y pegar, ajuste a objetos y cuadrícula, e importar y exportar desde la UI.

**Architecture:** Igual que en 3a: el `Workspace` del servidor es la autoridad, y el editor manda operaciones `commands` (una acción = una entrada de deshacer) y dibuja la vista previa con `setPreview`. La geometría nueva (nodos de trazados, ajuste, cursor de texto) es pura y vive en core. El servidor suma lo que el navegador no puede hacer solo: listar fuentes del sistema y servir sus archivos, listar imágenes y PDF, informar las páginas de un PDF y una operación `pasteNodes` que recibe nodos y bytes de assets (pegar entre documentos, pegar o soltar imágenes).

**Tech Stack:** Lo de 3a. Sin dependencias nuevas. Antes de usar APIs del portapapeles o de arrastrar y soltar archivos, consultar la documentación actual (skill `modern-web-guidance`).

**Spec:** `docs/superpowers/specs/2026-12-13-vector-mvp-design.md`. Diseño visual: https://claude.ai/artifact/LFBfGq3pLsaqAU8Dq1vgYs. Plan anterior: `docs/superpowers/plans/2026-12-14-vector-editor-base.md` (sus Global Constraints siguen vigentes).

Este es el plan 3b. El 3c (comodidad y mantenimiento) queda para después: Preferencias (incluido el paso de las flechas, hoy 0,5 mm y 5 mm), menús contextuales, reordenar arrastrando en el panel de capas, el lock entre procesos, la entrada `embedFonts` en el historial y los pendientes viejos del ROADMAP.

## Global Constraints

- Todo lo de los planes 1, 2 y 3a sigue vigente: core sin DOM ni Node, mm, `.vct` v1 (este plan **no cambia el formato**), pnpm, textos en español rioplatense, colores y medidas del diseño, commits con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Una acción = una operación = una entrada de deshacer.** Un trazado de la pluma se manda entero al terminarlo; una sesión de edición de texto se manda al salir de ella; un arrastre de nodo, al soltar.
- Etiquetas de deshacer nuevas: `Nodos`, `Agregar nodo`, `Eliminar nodos`, `Tipo de nodo`, `Convertir a trayecto`, `Trazado`, `Texto`, `Fuente`, `Máscara de recorte`, `Soltar máscara`, `Ajuste de imagen`, `Variable`, `Vincular`, `Desvincular`, `Eliminar variable`, `Renombrar variable`, `Pegar`, `Cortar`, `Importar`.
- Ajuste (snapping): tolerancia de **5 px de pantalla**; Ctrl sostenido durante un arrastre lo desactiva; las guías se dibujan con `#ff4fa3`, 1 px. Cuadrícula de **5 mm** (fija en 3b; configurable en 3c), con una línea más marcada cada 10 mm. Con la cuadrícula visible también se ajusta a ella.
- Tamaño en pt para el texto (`12 pt`, coma o punto). 1 pt = 25,4/72 mm, como en core.
- Bytes que el editor manda por el hub (pegar, soltar imágenes): como mucho **45 MB** de datos crudos por operación (el hub acepta 64 MB y base64 agranda 4/3). Si se pasa, no se manda y se avisa: "La imagen es demasiado grande (máximo 45 MB)".
- Atajos nuevos: A (Nodos), P (Pluma), T (Texto), Ctrl+X/C/V (Cortar/Copiar/Pegar), Ctrl+Shift+V (Pegar en el mismo lugar), Ctrl+I (Importar), Ctrl+E (Exportar), Ctrl+' (Cuadrícula), Ctrl+Shift+' (Ajustar a objetos), Ctrl+7 (Crear máscara de recorte), Ctrl+Alt+7 (Soltar máscara), Ctrl+Shift+O (Convertir a trayecto). Las entradas de Configuración que siguen marcadas pasan a decir "3c" en vez de "3b".

## Review Focus

1. **Claude edita o borra el objeto que el usuario está editando** (un texto en edición, un trazado con nodos seleccionados, un trazado a medio dibujar con la pluma no existe todavía): la vista previa se recalcula sobre el documento nuevo; si el objeto ya no existe, la sesión termina sin mandar nada y aparece "El objeto ya no existe". Al confirmar un texto solo se manda `content` (no se pisan otros cambios de Claude). → tests en Task 7 y Task 9.
2. **Un texto con una fuente que no está ni incrustada ni en el sistema** (un `.vct` de otra máquina): se dibuja su marco con el aviso de fuente faltante, se puede seleccionar, mover y cambiarle la fuente desde el panel, y entrar a editarlo no rompe nada (se edita con el marco como caja). → test en Task 9 y Task 10.
3. **Pegar varias veces, y pegar en otro documento, con imágenes:** nunca chocan ids; un asset con los mismos bytes no se duplica; uno con el mismo id y otros bytes entra con id nuevo y los nodos pegados apuntan a él. → tests en Task 4 y Task 13.
4. **Nombres de variable raros y variables en uso:** `Número`, `1x`, `con espacio`, vacío y uno repetido se rechazan en el campo con el motivo; renombrar actualiza los enlaces y los `{{nombre}}` de los textos; eliminar una variable en uso deja los objetos como se veían (se hornea el valor). → tests en Task 12.
5. **Nodos de trazados transformados** (dentro de un grupo rotado y escalado, o con `scaleX` negativo): el nodo arrastrado queda exactamente bajo el puntero en coordenadas de página; borrar todos los nodos borra el trazado; un subtrazado que queda con un solo nodo se elimina. → tests en Task 1.

---

## File Structure

```
packages/core/src/
  edit/path.ts           nodos de trazados: toPathNode, pathHit, mover nodos y manijas, insertar, borrar, tipo
  edit/snap.ts           snapTargets, snapPoint, snapBox
  edit/hit.ts            + opción scope (dentro de un grupo)
  edit/structure.ts      + clipCommands, releaseClipCommands, nodeInPage
  text/caret.ts          caretRect, indexAtPoint, selectionRects
  text/layout.ts         TextLine + start
  variables/edit.ts      renameVariableCommands, removeVariableCommands, variableUsage
packages/server/src/
  api.ts                 /api/fonts, /api/fonts/file, /api/pdf/info, kinds en /api/fs/list
  protocol.ts, session.ts  op pasteNodes; importImage con center y node:false
packages/editor/src/
  edit/snapper.ts        Snapper (ajuste para las herramientas)
  edit/text-edit.ts      TextEditSession
  edit/clipboard.ts      Clipboard
  tools/nodes.ts, tools/pen.ts, tools/text.ts
  actions/clipboard.ts, actions/import-export.ts (y lo nuevo en object.ts y view.ts)
  ui/TextSection.tsx, ui/ImageSection.tsx, ui/VariablesPanel.tsx, ui/BindButton.tsx,
  ui/TextEditor.tsx (textarea oculto), ui/dialogs/ImportDialog.tsx, ui/dialogs/ExportDialog.tsx
  view/draw.ts           + nodos, guías, cuadrícula, cursor de texto, texto desbordado
```

---

### Task 1: Core — edición de nodos de trazados

**Files:**
- Create: `packages/core/src/edit/path.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/edit-path.test.ts`

**Interfaces:**
- Consumes: `nodeToSubpaths`, `nodeWorldMatrix`, `invert`, `applyToPoint`, `findNode`, `safeInvert`.
- Produces:
  - `type NodeRef = { subpath: number; point: number }`; `type HandleRef = NodeRef & { side: "in" | "out" }`. En una `line`, sus dos puntos son `{subpath: 0, point: 0 | 1}` y no tienen manijas.
  - `toPathNode(node: RectNode | EllipseNode | LineNode): PathNode`: mismo id, nombre, transform, estilo, opacidad, visibilidad, bloqueo; los enlaces `width`, `height` y `radius` se descartan. Los segmentos `C` pasan a manijas (`out` del punto anterior, `in` del siguiente); un subtrazado cerrado cuyo último punto coincide con el primero se une en uno. `kind`: `symmetric` si las manijas son opuestas y de igual largo, `smooth` si solo son colineales, si no `corner`.
  - `toPathCommands(doc, ids: string[]): Command[]`: por cada rect, elipse o línea, `deleteNode` + `createNode` con el mismo id en el mismo índice. Los demás tipos se ignoran.
  - `nodePositions(doc, id): { ref: NodeRef; p: Point; in: Point | null; out: Point | null; kind }[]` en coordenadas de página.
  - `pathHit(doc, id, p: Point, tolerance: number): { kind: "node"; ref: NodeRef } | { kind: "handle"; ref: HandleRef } | { kind: "segment"; subpath: number; segment: number; t: number } | null`. Prioridad: manija, nodo, segmento. `p` y `tolerance` en mm de página.
  - `moveNodesCommands(doc, id, refs: NodeRef[], dx: number, dy: number): Command[]`: mueve los puntos con sus manijas; `dx/dy` en mm de página, pasados al marco local.
  - `moveHandleCommands(doc, id, h: HandleRef, to: Point, opts?: { breakSymmetry?: boolean }): Command[]`: `symmetric` → la opuesta queda espejada con el mismo largo; `smooth` → la opuesta queda colineal con su largo; `corner` o `breakSymmetry` → solo esa, y el nodo pasa a `corner`.
  - `insertNodeCommands(doc, id, subpath, segment, t): { commands: Command[]; ref: NodeRef }`: parte el segmento con de Casteljau sin cambiar la forma; el nodo nuevo es `smooth` en una curva y `corner` en una recta.
  - `deleteNodesCommands(doc, id, refs): Command[]`: borra puntos. Un subtrazado con menos de 2 puntos se elimina (abierto) o, si era cerrado y le quedan 2, queda abierto. Sin subtrazados → `deleteNode`. En una `line` → `[]`.
  - `setNodeKindCommands(doc, id, refs, kind: "corner" | "smooth"): Command[]`: `corner` saca las manijas; `smooth` crea manijas sobre la bisectriz de los vecinos, de largo 1/3 de la distancia a cada uno.

- [ ] **Step 1: Tests que fallan.**
  - `toPathNode` de un rect 10×10 sin radio → 1 subtrazado cerrado de 4 puntos `corner` sin manijas; con radio 2 → 8 puntos y el contorno de `nodeToSubpaths` igual al del rect (comparar los segmentos con error < 1e-9).
  - `toPathNode` de una elipse → 4 puntos `symmetric`.
  - `toPathCommands` mantiene id e índice; `applyCommand` del batch no falla.
  - **(Review Focus 5)** Trazado dentro de un grupo rotado 30° y escalado ×2, y otro con `scaleX: -1`: `moveNodesCommands` con `dx=3, dy=4` → el nodo en `nodePositions` queda 3/4 mm más allá en página (error < 1e-9).
  - `moveHandleCommands` de un nodo `symmetric` → la opuesta espejada; con `breakSymmetry` → la opuesta no se mueve y `kind: "corner"`.
  - `insertNodeCommands` en t=0,5 de una curva → el contorno no cambia (muestrear 20 puntos de antes y después).
  - **(Review Focus 5)** Borrar 2 de 3 puntos de un subtrazado abierto → el subtrazado desaparece; borrar todos → `deleteNode`.
  - `pathHit` sobre una manija que tapa un nodo → `handle`; a 0,1 mm de un segmento con tolerancia 0,5 → `segment` con su `t`.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/edit-path.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/core test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): path node editing geometry`

---

### Task 2: Core — ajuste a objetos y cursor de texto

**Files:**
- Create: `packages/core/src/edit/snap.ts`, `packages/core/src/text/caret.ts`
- Modify: `packages/core/src/text/layout.ts` (`TextLine.start`), `packages/core/src/index.ts`
- Test: `packages/core/test/edit-snap.test.ts`, `packages/core/test/text-caret.test.ts`

**Interfaces:**
- Consumes: `nodeBounds`, `walkNodes`, `layoutText`, `FontLibrary`.
- Produces:
  - `type SnapLines = { x: number[]; y: number[] }`; `type Guide = { axis: "x" | "y"; at: number }`.
  - `snapTargets(doc, exclude: string[], measureText?): SnapLines`: bordes y centro de la página, y bordes izquierdo/centro/derecho y superior/medio/inferior de los bounds de cada objeto de primer nivel **visible** (bloqueados y referencias incluidos: se ajusta al troquel bloqueado) que no esté en `exclude` ni dentro de uno excluido.
  - `snapPoint(p: Point, t: SnapLines, tol: number, grid?: number): { p: Point; guides: Guide[] }`: cada eje por separado, la línea más cercana a distancia ≤ `tol`; con `grid`, los múltiplos de `grid` también cuentan.
  - `snapBox(b: Box, t: SnapLines, tol: number, grid?: number): { dx: number; dy: number; guides: Guide[] }`: prueba izquierda, centro y derecha (y lo mismo en y) y se queda con el menor desplazamiento.
  - `TextLine` suma `start: number` (índice en `content` de su primer carácter).
  - `caretRect(node: TextNode, content: string, fonts: FontLibrary, index: number): { x: number; top: number; height: number }` en coordenadas locales del texto, con el tamaño que resulta del layout (el reducido si `shrink`).
  - `indexAtPoint(node, content, fonts, p: Point /* local */): number`: la línea por `y`, y dentro de ella el límite entre caracteres más cercano.
  - `selectionRects(node, content, fonts, start, end): Box[]`: un rectángulo por línea tocada.

- [ ] **Step 1: Tests que fallan.**
  - Página 297×210 y un rect en (10,10,20,20): `snapTargets` contiene x = 0, 148.5, 297, 10, 20, 30; un objeto oculto no aporta; el excluido tampoco.
  - `snapPoint((10.3, 50), …, tol 0.5)` → x 10 con la guía `{axis:"x", at:10}`; con tol 0.2 → sin cambio.
  - `snapBox` de una caja cuyo centro está a 0,3 de 148.5 → `dx` lleva el centro a 148.5.
  - Sin objetivos, con `grid: 5` y tol 0.5: `snapPoint((14.7, 9.8))` → (15, 10); `snapPoint((12.4, 7.6))` → sin cambio.
  - Con la fuente de los fixtures: `TextLine.start` de "ab cd" partido en dos líneas → 0 y 3; `caretRect` en el índice 0 → `x` igual al `x` de la línea; en el final de "ab" → `x + width`; `indexAtPoint` con un punto a la derecha del final de la primera línea → 2.
  - `selectionRects(0, 5)` sobre dos líneas → 2 rectángulos.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/edit-snap.test.ts test/text-caret.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/core test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): snapping targets and text caret geometry`

---

### Task 3: Core — grupos con alcance, máscaras de recorte y copia fuera del padre

**Files:**
- Modify: `packages/core/src/edit/hit.ts`, `packages/core/src/edit/structure.ts`, `packages/core/src/commands/helpers.ts` (exportar lo que hace falta de `placedOutside`)
- Test: `packages/core/test/edit-hit.test.ts`, `packages/core/test/edit-structure.test.ts`

**Interfaces:**
- Consumes: `groupCommands`, `ungroupCommands`, `placedOutside` (privada hoy en `helpers.ts`).
- Produces:
  - `hitTest(doc, p, tol, measureText?, opts?: { scope?: string })` y `nodesInBox(doc, box, measureText?, opts?: { scope?: string })`: con `scope` (id de un grupo), devuelven el **hijo directo** de ese grupo en vez del objeto de primer nivel; lo que queda fuera del grupo no se toca.
  - `clipCommands(doc, ids: string[]): { command: Command; groupId: string }`: hermanos (≥ 2); el de más arriba en el orden de dibujo pasa a ser la máscara (índice 0 del grupo con `clip: true`). Error `INVALID_PARENT` si no son hermanos.
  - `releaseClipCommands(doc, groupId): Command`: `ungroupCommands` de un grupo con `clip: true` (error `INVALID_VALUE` si no lo es).
  - `nodeInPage(doc, id): SceneNode | null`: una copia del nodo como tendría que ser para verse igual siendo hijo directo de una capa (la transformación de los grupos de arriba se le pasa, como al desagrupar). `null` si no se puede expresar.

- [ ] **Step 1: Tests que fallan.**
  - Grupo trasladado con dos rects: `hitTest` con `scope: grupo` sobre el segundo → el id del segundo rect; un punto sobre otro objeto fuera del grupo → `null`.
  - `clipCommands` de [foto, rect encima] → un grupo `clip: true` cuyo hijo 0 es el rect; aplicado, `resolveDocument` encaja la imagen en el rect (`fit: "fill"`).
  - `releaseClipCommands` deja los dos hijos en la capa y borra el grupo.
  - `nodeInPage` de un rect dentro de un grupo rotado 90° y trasladado → sus `nodeBounds` son los mismos que antes.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/edit-hit.test.ts test/edit-structure.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/core test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): scoped hit testing, clipping mask commands, node placed in page`

---

### Task 4: Servidor — fuentes, imágenes y PDF por HTTP; operación `pasteNodes`

**Files:**
- Modify: `packages/server/src/api.ts`, `packages/server/src/protocol.ts`, `packages/server/src/session.ts`, `packages/server/src/hub.ts` (pasar `SystemFonts` a `handleApi`)
- Test: `packages/server/test/hub-api.test.ts`, `packages/server/test/session.test.ts`

**Interfaces:**
- Consumes: `SystemFonts`, `pdfInfo`, `imageSize`, `cloneWithNewIds`, `SceneNodeSchema`, `AssetSchema`.
- Produces:
  - `GET /api/fonts` → `{ families: { family: string; faces: { weight: number; style: "normal" | "italic" }[] }[] }`, familias en orden alfabético y caras por peso.
  - `GET /api/fonts/file?family=&weight=&style=` → los bytes de `SystemFonts.match` (`font/ttf` o `font/otf`); 404 `FONT_NOT_FOUND`.
  - `/api/fs/list?dir=&kinds=vct,image,pdf,svg` (por defecto `vct`): `DirEntry.kind` pasa a `"dir" | "vct" | "image" | "pdf" | "svg"`; `image` = `.png`, `.jpg`, `.jpeg` (sin distinguir mayúsculas).
  - `GET /api/pdf/info?path=<abs>` → `{ pageCount: number; pages: { width: number; height: number }[] }` en mm; 400 `INVALID_PDF` o `FILE_NOT_FOUND`.
  - `importImage` suma `center: PointSchema.optional()` (el centro del nodo queda ahí; gana sobre `x`/`y`) y `node: z.boolean().optional()` (con `false` solo agrega el asset). `EditResult` suma `assetId?: string`.
  - Operación `pasteNodes`: `op("pasteNodes", { parentId: id.optional(), index: int.optional(), nodes: z.array(z.unknown()), assets: z.array(PastedAssetSchema).default([]), label: z.string().min(1).max(80) })` con `PastedAssetSchema = { id, kind: "image" | "pdf", mime, name, width?, height?, data: string /* base64 */ }`. Reglas, en un solo batch (una entrada de deshacer):
    - cada nodo se valida con `SceneNodeSchema`; si algún id del nodo (o de sus hijos) ya existe en el documento, el nodo entero entra con `cloneWithNewIds`;
    - un asset cuyo id ya existe con los **mismos bytes** se reutiliza; con otros bytes, o si no existe, se agrega (con id nuevo si el id está tomado) y los `asset` de los nodos pegados se reescriben;
    - un nodo que apunta a un asset que no está ni en el documento ni en `assets` → `ASSET_NOT_FOUND`, y no cambia nada;
    - `parentId` por defecto: la primera capa (o `Capa 1` nueva, como `createNode`); las fuentes de los textos pegados se incrustan;
    - resultado: `EditResult & { assetMap: Record<string, string> }` con `ids` = los ids finales de los nodos de primer nivel.

- [ ] **Step 1: Tests que fallan.**
  - `/api/fonts` con un `SystemFonts` de prueba (dos caras de "Noto Sans") → una familia con dos caras; `/api/fonts/file` de una cara que no existe → 404 `FONT_NOT_FOUND`.
  - `/api/fs/list?kinds=image,pdf` de una carpeta con `a.PNG`, `b.jpg`, `c.pdf`, `d.vct` y `e.txt` → `a.PNG` (`image`), `b.jpg` (`image`), `c.pdf` (`pdf`).
  - `/api/pdf/info` del PDF de los fixtures → `pageCount` y el tamaño en mm de la página 1.
  - `importImage` con `center: {x: 50, y: 50}` → el centro de los bounds del nodo es (50,50); con `node: false` → hay un asset nuevo, ningún nodo nuevo y `assetId` en el resultado.
  - **(Review Focus 3)** `pasteNodes` del mismo rect dos veces → dos nodos con ids distintos. `pasteNodes` de una imagen con su asset en otro documento → se agrega el asset; repetirlo → no se agrega un segundo asset (mismos bytes). Un asset con el id de uno que ya existe y otros bytes → id nuevo y el nodo pegado apunta a él (`assetMap`). Un nodo con un asset inexistente y sin bytes → `ASSET_NOT_FOUND` y `version` igual.
  - Un `undo` después de `pasteNodes` saca todo lo pegado.
- [ ] **Step 2:** `pnpm --filter @vector/server exec vitest run test/hub-api.test.ts test/session.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces. Documentar las rutas nuevas en el docblock de `api.ts`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): fonts, image and pdf listings over http; pasteNodes operation`

---

### Task 5: Editor — ajuste a objetos y cuadrícula

**Files:**
- Create: `packages/editor/src/edit/snapper.ts`
- Modify: `src/view/view-state.ts` (`snap`, `grid`), `src/tools/types.ts` (`Overlay.guides`, `ToolContext.snapper`), `src/tools/select.ts`, `src/tools/shape.ts`, `src/view/draw.ts`, `src/actions/view.ts`, `src/actions/placeholders.ts`, `src/ui/ContextBar.tsx`
- Test: `packages/editor/test/snapper.test.ts`, `test/select-tool.test.ts`, `test/shape-tool.test.ts`

**Interfaces:**
- Consumes: `snapTargets`, `snapPoint`, `snapBox`, `Guide` (Task 2).
- Produces:
  - `ViewSnapshot` suma `snap: boolean` (por defecto `true`) y `grid: boolean` (por defecto `false`); `ViewState.toggleSnap()`, `toggleGrid()`. `GRID_MM = 5`.
  - `class Snapper { constructor(doc: VectorDocument, exclude: string[], viewport: Viewport, view: ViewSnapshot, measureText); point(p: Point, e: { ctrl: boolean }): { p: Point; guides: Guide[] }; box(b: Box, e: { ctrl: boolean }): { dx: number; dy: number; guides: Guide[] } }`. Calcula los objetivos una vez por gesto; tolerancia = 5 px / `pxPerMm`; sin ajuste si `!view.snap` o `e.ctrl`; la cuadrícula cuenta solo si `view.grid`.
  - `ToolContext.snapper(exclude: string[]): Snapper`.
  - `Overlay.guides?: Guide[]`; `drawOverlay` las dibuja de borde a borde de la vista con `#ff4fa3`.
  - `drawGrid(ctx, viewport, page)`: líneas cada 5 mm (`rgba(0,0,0,0.06)`) y cada 10 mm (`rgba(0,0,0,0.12)`) sobre la página; las de 5 mm no se dibujan si quedan a menos de 4 px.
  - Uso: Seleccionar al mover → `box` de la caja de la selección; al escalar → `point` del tirador arrastrado; herramientas de forma → `point` del inicio y del fin.
  - Acciones `view.grid` (Ctrl+') y `view.snap` (Ctrl+Shift+'), marcadas según el estado. En la barra de contexto, "Ajustar a: objetos · página" es un botón que cambia `snap` (atenuado si está apagado).

- [ ] **Step 1: Tests que fallan.**
  - `Snapper.point` a 3 px de un borde a zoom 1 → se ajusta; a 6 px → no; con `ctrl: true` → no; con `snap: false` → no.
  - Con `grid: true`, un punto a 1 mm de un múltiplo de 5 a zoom 4 (1 mm ≈ 15 px > 5 px) → no se ajusta; a zoom 0,5 → sí.
  - Herramienta Seleccionar: arrastrar un rect cuyo borde izquierdo termina a 2 px del borde de otro → el `exec` deja los bordes alineados exactamente y el overlay tuvo una guía x.
  - Herramienta Rectángulo: el fin del arrastre a 2 px del centro de la página → el ancho llega justo a 148,5.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/snapper.test.ts test/select-tool.test.ts test/shape-tool.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): snapping to objects and page, grid`

---

### Task 6: Editor — entrar en grupos, máscaras de recorte y ajuste de imagen

**Files:**
- Create: `packages/editor/src/ui/ImageSection.tsx`
- Modify: `src/edit/selection.ts` (alcance), `src/tools/select.ts` (doble clic), `src/actions/object.ts`, `src/actions/placeholders.ts`, `src/ui/PropertiesPanel.tsx`, `src/ui/ContextBar.tsx`, `src/view/draw.ts`
- Test: `packages/editor/test/select-tool.test.ts`, `test/object-actions.test.ts`, `test/properties-panel.test.tsx`

**Interfaces:**
- Consumes: `hitTest`/`nodesInBox` con `scope`, `clipCommands`, `releaseClipCommands` (Task 3).
- Produces:
  - `Selection.scope: string | null`, `enter(groupId: string): void`, `exit(): void` (al salir, el grupo queda seleccionado). `prune` sale del alcance si el grupo dejó de existir.
  - Herramienta Seleccionar: doble clic sobre un grupo → `enter` y selecciona el hijo bajo el puntero. Con alcance, clic y recuadro usan `scope`; un clic fuera de los bounds del grupo sale del alcance y actúa normal. Esc sin selección dentro del alcance → `exit`. (Task 7 suma que el doble clic sobre un trazado o una línea pase a la herramienta Nodos, y Task 9 que el doble clic sobre un texto lo edite.)
  - El grupo del alcance se dibuja con un marco punteado `#4c8dff`; la barra de contexto muestra delante "Grupo «nombre» ›".
  - Acciones del menú Objeto: **Crear máscara de recorte** (Ctrl+7; habilitada con ≥ 2 hermanos seleccionados; selecciona el grupo nuevo) y **Soltar máscara** (Ctrl+Alt+7; habilitada con un grupo `clip` seleccionado).
  - `ImageSection` (para una imagen seleccionada): nombre del archivo del asset, tamaño en píxeles y, si la imagen está dentro de un grupo `clip` y no es la máscara, **Ajuste en la máscara**: Cubrir / Encajar / Libre (`fill` / `fit` / `keep`; etiqueta `Ajuste de imagen`).

- [ ] **Step 1: Tests que fallan.**
  - Doble clic sobre un grupo con dos rects → `selection.scope` es el grupo y está seleccionado el rect clicado; un clic en el otro rect lo selecciona a él (no al grupo); Esc dos veces → sin alcance y el grupo seleccionado.
  - Crear máscara con [imagen, rect] → un `exec` con etiqueta `Máscara de recorte` y el grupo nuevo seleccionado; con una sola cosa seleccionada la acción está deshabilitada.
  - Panel con una imagen dentro de una máscara: elegir "Encajar" → `exec` `updateNode {fit: "fit"}`; una imagen suelta no muestra la opción.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/select-tool.test.ts test/object-actions.test.ts test/properties-panel.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): enter groups, clipping masks, image fit`

---

### Task 7: Editor — herramienta Nodos (A)

**Files:**
- Create: `packages/editor/src/tools/nodes.ts`
- Modify: `src/tools/types.ts` (`CanvasToolId` + `"nodes"`; `Overlay.nodes`, `Overlay.outline`), `src/view/draw.ts`, `src/ui/Toolbar.tsx`, `src/actions/object.ts` (Convertir a trayecto), `src/actions/placeholders.ts`
- Test: `packages/editor/test/nodes-tool.test.ts`

**Interfaces:**
- Consumes: Task 1 entero; `Snapper` (Task 5).
- Produces:
  - `Overlay.outline?: Subpath[]` (página, 1 px `#4c8dff`) y `Overlay.nodes?: { p: Point; selected: boolean; handles: Point[] }[]`: nodos como cuadrados de 6 px (rellenos `#4c8dff` si están seleccionados, blancos si no), manijas como círculos de 5 px unidos al nodo por una línea.
  - `nodesTool(): Tool` (A). Muestra los nodos de los trazados y líneas seleccionados (de todos, si hay varios); manijas solo de los nodos seleccionados.
    - Clic en un objeto no seleccionado lo selecciona (como Seleccionar, pero también dentro de grupos: usa el objeto más profundo bajo el puntero, sin necesidad de entrar).
    - Clic en un nodo lo selecciona (Shift suma o quita); recuadro desde vacío selecciona nodos.
    - Arrastrar nodos → `moveNodesCommands` con ajuste de punto (`Snapper.point` del nodo tomado); arrastrar una manija → `moveHandleCommands`; con Alt rompe la simetría. Etiqueta `Nodos`.
    - Clic sobre un segmento → `insertNodeCommands` (`Agregar nodo`) y el nodo nuevo queda seleccionado.
    - Doble clic en un nodo → alterna `corner` / `smooth` (`Tipo de nodo`).
    - Supr/Retroceso con nodos seleccionados → `deleteNodesCommands` (`Eliminar nodos`); sin nodos seleccionados, la acción Eliminar de siempre.
    - Con un rect o elipse seleccionado se ve el aviso "Convertí a trayecto (Ctrl+Shift+O) para editar sus nodos".
    - Esc deselecciona los nodos; un segundo Esc vuelve a la herramienta Seleccionar.
  - Acción **Convertir a trayecto** (menú Objeto, Ctrl+Shift+O): `toPathCommands` de la selección (`Convertir a trayecto`).
  - **(Review Focus 1)** Si durante un arrastre el trazado deja de existir, se cancela con "El objeto ya no existe"; si cambió, los `NodeRef` que ya no existen se sacan de la selección de nodos.

- [ ] **Step 1: Tests que fallan** (DocStore falso, viewport a zoom 1):
  - Arrastrar el nodo (10,0) de un trazado a (15,5) → un `exec` `Nodos` y el punto en (15,5).
  - Clic en el medio de un segmento recto → `exec` `Agregar nodo` y 1 nodo más.
  - Dos nodos seleccionados + Supr → `exec` `Eliminar nodos`.
  - Doble clic en un nodo `corner` con vecinos → `exec` `Tipo de nodo` con el nodo `smooth` y manijas.
  - Alt + arrastre de una manija de un nodo `symmetric` → la opuesta no se mueve.
  - **(Review Focus 1)** Llega un documento sin el trazado durante el arrastre → `setPreview(null)`, ningún `exec`, aviso "El objeto ya no existe".
  - Convertir a trayecto con un rect seleccionado → `exec` con `deleteNode` + `createNode` del mismo id.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/nodes-tool.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): nodes tool and convert to path`

---

### Task 8: Editor — herramienta Pluma (P)

**Files:**
- Create: `packages/editor/src/tools/pen.ts`
- Modify: `src/ui/Toolbar.tsx`, `src/tools/types.ts` (`CanvasToolId` + `"pen"`), `src/actions/placeholders.ts`
- Test: `packages/editor/test/pen-tool.test.ts`

**Interfaces:**
- Consumes: `createPath`, `Overlay.outline/nodes` (Task 7), `Snapper` (Task 5), la capa activa y la regla "Capa 1 si no hay ninguna" de la herramienta de formas.
- Produces: `penTool(): Tool` (P).
  - Clic agrega un nodo `corner`; clic y arrastre agrega un nodo `symmetric` cuyas manijas siguen el puntero (`out` = puntero, `in` espejado); Shift lleva el segmento o la manija a múltiplos de 45°. Cada punto pasa por `Snapper.point`.
  - Clic sobre el primer nodo (a ≤ 5 px) cierra el trazado y lo termina. Enter, o cambiar de herramienta, lo termina abierto. Esc lo termina abierto, o lo descarta si tiene menos de 2 nodos. Retroceso borra el último nodo.
  - Mientras se dibuja: el overlay muestra el trazado y un segmento elástico del último nodo al puntero. El trazado no existe en el documento hasta terminarlo.
  - Al terminar: un `exec` `Trazado` con `createNode` de un `path` (estilo de la fábrica en el `colorMode`; uno abierto sin relleno), con `transform` en el origen del primer nodo y los puntos relativos a él. El trazado nuevo queda seleccionado y la herramienta sigue activa.

- [ ] **Step 1: Tests que fallan.**
  - Clics en (0,0), (10,0), (10,10) y Enter → un `exec` con un `path` abierto de 3 puntos `corner`, `style.fill: null`.
  - Clic y arrastre de (0,0) a (5,0) en el segundo nodo → ese nodo es `symmetric` con `out` 5 mm a la derecha e `in` 5 mm a la izquierda.
  - Tres clics y un clic sobre el primero → `closed: true`, con relleno.
  - Esc con un solo nodo → ningún `exec`. Retroceso después de dos nodos → queda uno.
  - Shift con el puntero en (10, 9) desde (0,0) → el nodo queda sobre la diagonal de 45°.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/pen-tool.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): pen tool`

---

### Task 9: Editor — herramienta Texto (T) y edición de texto en el lienzo

**Files:**
- Create: `packages/editor/src/tools/text.ts`, `src/edit/text-edit.ts`, `src/ui/TextEditor.tsx`
- Modify: `src/doc/assets.ts` (fuentes del sistema), `src/net/api.ts` (`listFonts`, `fetchFont`), `src/tools/types.ts` (`"text"`, `Overlay.text`), `src/view/draw.ts`, `src/tools/select.ts` (doble clic), `src/ui/CanvasView.tsx`, `src/ui/Toolbar.tsx`
- Test: `packages/editor/test/text-tool.test.ts`, `test/text-edit.test.ts`, `test/assets.test.ts`

**Interfaces:**
- Consumes: `caretRect`, `indexAtPoint`, `selectionRects` (Task 2); `/api/fonts`, `/api/fonts/file` (Task 4); `createText`.
- Produces:
  - `api.ts`: `listFonts(): Promise<FontFamily[]>` con `FontFamily = { family: string; faces: { weight: number; style: "normal" | "italic" }[] }`; `fetchFont(family, weight, style): Promise<Uint8Array>`.
  - `AssetCache.ensureSystemFont(family, weight, style): Promise<boolean>`: si la `FontLibrary` no tiene esa cara, baja el archivo y lo agrega con id `system:<family>:<weight>:<style>`; `false` si el servidor no la tiene. Las fuentes incrustadas del documento siguen teniendo prioridad.
  - `class TextEditSession { constructor(target: { id: string } | { create: TextNode; parentId: string }, store: DocStore); content: string; selStart: number; selEnd: number; input(content: string, selStart: number, selEnd: number): void; setSelection(a: number, b: number): void; commit(): Promise<void>; cancel(): void; onEnd(fn) }`.
    - Cada cambio llama a `setPreview` (`updateNode {content}`, o `createNode` para uno nuevo).
    - `commit`: si el contenido no cambió, nada; uno nuevo vacío no se crea; uno existente que queda vacío se borra (`deleteNode`). Si no, un `exec` `Texto` que manda **solo** `content` (o el `createNode`).
    - **(Review Focus 1)** Si el nodo deja de existir, la sesión termina sin `exec` y avisa "El objeto ya no existe".
  - `TextEditor`: un `<textarea>` invisible, enfocado, sobre el texto, que recibe lo que se escribe (IME, Ctrl+A/C/V/Z del propio campo) y le pasa a la sesión el valor y la selección en cada `input` y `selectionchange`.
  - `Overlay.text?: { matrix: Matrix; caret: { x: number; top: number; height: number } | null; selection: Box[] }` en coordenadas locales del texto: el cursor parpadea (1 px `#4c8dff`), la selección se pinta `rgba(76,141,255,0.3)`. Mientras se edita se ve el contenido crudo (`{{numero}}`, no el valor).
  - Herramienta Texto (T): clic en vacío → texto de punto nuevo con su esquina superior izquierda en el clic; arrastre → texto de caja de ese tamaño (`mode: "box"`); clic sobre un texto → lo edita. Fuente del texto nuevo: la última usada en esta sesión del editor; si no, "Noto Sans" 400 12 pt si el servidor la tiene, si no la primera familia de `/api/fonts`. Clic y arrastre dentro del texto en edición mueven el cursor y seleccionan (`indexAtPoint`).
  - La sesión termina (`commit`) con Esc, con un clic fuera del texto o al cambiar de herramienta; el texto queda seleccionado y la herramienta vuelve a la anterior si se entró con doble clic.
  - Texto desbordado (issue `text_overflow` de `resolveDocument`): marco `#e05555` y un "+" en la esquina inferior derecha.
  - **(Review Focus 2)** Con la fuente faltante, la edición usa el marco del nodo como caja (`measureFrame`), el cursor va al final y se ve el aviso "Falta la fuente «X»".

- [ ] **Step 1: Tests que fallan.**
  - `TextEditSession` nueva: `input("Hola", 4, 4)` → `setPreview` con un `createNode`; `commit` → un `exec` `Texto`; nueva con contenido vacío → ningún `exec`.
  - Sesión sobre un texto existente: `input` + `commit` → `exec` con un único `updateNode` cuyo patch es solo `{content}`; dejarlo vacío → `deleteNode`.
  - **(Review Focus 1)** Llega un documento sin el nodo durante la sesión → sin `exec`, aviso de error.
  - Herramienta: arrastre de (10,10) a (60,30) → al confirmar, `mode: "box"`, `width: 50`, `height: 20`.
  - `AssetCache.ensureSystemFont` llama a `fetchFont` una sola vez por cara y devuelve `false` si falla.
  - **(Review Focus 2)** Doble clic en un texto con fuente faltante → la sesión empieza y no tira error.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/text-tool.test.ts test/text-edit.test.ts test/assets.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS. Prueba a mano en Chromium: escribir con acentos y ñ, Shift+flechas, Ctrl+A dentro del texto, clic fuera.
- [ ] **Step 5: Commit** `feat(editor): text tool and on-canvas text editing`

---

### Task 10: Editor — propiedades del texto

**Files:**
- Create: `packages/editor/src/ui/TextSection.tsx`
- Modify: `src/ui/PropertiesPanel.tsx`, `src/ui/fields.ts` (`parsePt`, `formatPt`)
- Test: `packages/editor/test/text-section.test.tsx`, `test/fields.test.ts`

**Interfaces:**
- Consumes: `listFonts` y `AssetCache.ensureSystemFont` (Task 9).
- Produces:
  - `parsePt(text): number | null` (coma o punto, sufijo `pt` opcional, entre 1 y 1000) y `formatPt(n)` → `12 pt` / `10,5 pt`.
  - `TextSection` para uno o varios textos (valores distintos → "mixto", como en 3a):
    - **Fuente**: lista con búsqueda; primero las familias incrustadas en el documento, después las del sistema. **Peso**: las caras de la familia (`400 Regular`, `700 Bold`…). **Cursiva** (si la familia la tiene). Cambiar la familia elige el peso más cercano. Etiqueta `Fuente`.
    - **Tamaño** (`parsePt`), **Interlineado** (número, ×; entre 0,5 y 5), **Alineación** (izquierda/centro/derecha), **Tipo** (Punto/Caja), **Desborde** (Reducir/Visible, solo en caja). Etiqueta `Texto`.
    - **Contenido**: `<textarea>` que manda al salir del campo o con Ctrl+Enter (etiqueta `Texto`).
    - **(Review Focus 2)** Si la fuente del texto no está ni incrustada ni en el sistema: aviso "Falta la fuente «X». Elegí otra." arriba de la sección.
  - El texto seleccionado mantiene la última fuente usada para la herramienta Texto (Task 9).

- [ ] **Step 1: Tests que fallan.**
  - `parsePt("10,5") === 10.5`, `parsePt("12 pt") === 12`, `parsePt("0") === null`, `parsePt("abc") === null`.
  - Elegir "Noto Serif" en un texto Noto Sans 700 → `exec` con `font.family: "Noto Serif"` y el peso disponible más cercano a 700.
  - Dos textos de 12 y 14 pt → el tamaño dice "mixto"; escribir 16 → un `exec` con los dos.
  - Texto con `font.family: "Inexistente"` → se ve el aviso de fuente faltante.
  - Cambiar Tipo a Caja en un texto de punto → `exec` con `mode: "box"`.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/text-section.test.tsx test/fields.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): text properties: font, size, line height, alignment, box and overflow`

---

### Task 11: Editor — Importar y Exportar

**Files:**
- Create: `packages/editor/src/ui/dialogs/ImportDialog.tsx`, `src/ui/dialogs/ExportDialog.tsx`, `src/actions/import-export.ts`
- Modify: `src/ui/dialogs/FolderBrowser.tsx` (`kinds`, selección de archivo), `src/net/api.ts` (`listDir(dir, kinds)`, `pdfInfo`), `src/actions/placeholders.ts`
- Test: `packages/editor/test/import-export.test.tsx`

**Interfaces:**
- Consumes: `/api/fs/list?kinds`, `/api/pdf/info`, `importImage` con `center`, `importPdf`, `export` (Task 4).
- Produces:
  - `FolderBrowser` recibe `kinds: ("vct" | "image" | "pdf" | "svg")[]` (por defecto `["vct"]`, como hoy).
  - **Importar… (Ctrl+I)**: navegador con imágenes y PDF (última carpeta en `localStorage` `vector.importDir`). Una imagen → `importImage` con `center` en el centro de la vista y `width` = el ancho a 300 dpi, sin pasar el ancho de la página; si hay un alcance de grupo, en la capa de ese grupo. Un PDF de varias páginas muestra la lista de páginas con su tamaño en mm para elegir una → `importPdf`. El objeto importado queda seleccionado.
  - **Exportar… (Ctrl+E)**: formato PDF / SVG / PNG; para PNG, resolución 72 / 150 / 300 / 600 dpi u otra (36–2400), con el tamaño en píxeles resultante a la vista; "Incluir capas de referencia" (apagado); carpeta y nombre (por defecto la carpeta del documento y `<nombre>.<ext>`; la última carpeta por documento en `localStorage` `vector.exportDir:<ruta>`). Si el archivo existe: "Ya existe «x.pdf». ¿Reemplazarlo?". Al terminar, aviso "Exportado «x.pdf» · 1,2 MB". Los errores (`FONT_NOT_FOUND`, `EXPORT_FAILED` con el máximo de dpi) se muestran en el diálogo sin cerrarlo.
  - Sin documento abierto, las dos acciones están deshabilitadas.

- [ ] **Step 1: Tests que fallan** (jsdom, `DocStore` y API falsos):
  - Importar una imagen → un pedido `importImage` con `center` igual al centro de la vista en mm.
  - Importar un PDF de 3 páginas → aparece la lista; elegir la 2 → `importPdf` con `page: 2`.
  - Exportar PNG a 300 dpi de una página 297×210 → se ve "3508 × 2480 px"; Exportar → `export` con `format: "png"`, `dpi: 300`, `outPath` terminado en `.png`.
  - Exportar sobre un nombre que ya está en la carpeta → aparece la confirmación; Cancelar no manda nada.
  - Un `export` que falla con `EXPORT_FAILED` → el diálogo sigue abierto con el mensaje.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/import-export.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): import and export dialogs`

---

### Task 12: Variables — panel, enlaces y edición segura

**Files:**
- Create: `packages/core/src/variables/edit.ts`, `packages/editor/src/ui/VariablesPanel.tsx`, `src/ui/BindButton.tsx`
- Modify: `packages/core/src/index.ts`, `packages/editor/src/App.tsx` (pestaña Variables), `src/ui/PropertiesPanel.tsx`, `src/ui/TextSection.tsx`, `src/ui/ImageSection.tsx`
- Test: `packages/core/test/variables-edit.test.ts`, `packages/editor/test/variables-panel.test.tsx`

**Interfaces:**
- Consumes: `VARIABLE_NAME_RE`, `interpolate`, `resolveDocument`, `importImage` con `node: false` (Task 4), el navegador de Importar (Task 11).
- Produces:
  - Core:
    - `variableUsage(doc, name): string[]`: ids de los nodos que la enlazan o la nombran en `{{name}}`.
    - `renameVariableCommands(doc, from, to): Command`: `removeVariable` + `addVariable` en el mismo índice, enlaces reescritos y `{{from}}` → `{{to}}` en los contenidos. Error `VARIABLE_EXISTS` si `to` existe; `INVALID_VALUE` si `to` no cumple `VARIABLE_NAME_RE`.
    - `removeVariableCommands(doc, name): Command`: a cada nodo enlazado le deja el valor resuelto en la propiedad y le saca el enlace; en los textos reemplaza `{{name}}` por el valor como texto; después `removeVariable`. El documento resuelto se ve igual antes y después.
  - Pestaña **Variables** (habilitada): lista con nombre, tipo y valor editable — texto (campo), número (campo), color (`ColorField` en el modo del documento), imagen (miniatura, lista de las imágenes del documento e "Importar imagen…" con `importImage` `node: false`). Cada cambio de valor → `setVariable` (etiqueta `Variable`). Debajo del nombre, "usada en N objetos"; un clic selecciona esos objetos.
  - "+ Variable": nombre, tipo y valor inicial (texto vacío, 0, negro, o una imagen elegida). **(Review Focus 4)** El nombre se valida al escribir: vacío, no cumple `VARIABLE_NAME_RE` ("solo minúsculas, números y _; empieza con letra") o repetido ("ya existe") → botón Agregar deshabilitado y el motivo bajo el campo.
  - Doble clic en el nombre renombra (`Renombrar variable`). Eliminar: si está en uso, confirma "La usan N objetos. Van a quedar con su valor actual." → `removeVariableCommands` (`Eliminar variable`).
  - `BindButton` (ícono de eslabón) junto a: Relleno y color del Trazo (variables color), Opacidad y Radio (número), la imagen de `ImageSection` (imagen). Menú: las variables compatibles y "Quitar vínculo". Enlazar → `updateNode {bindings}` (`Vincular`); quitar → `Desvincular`. Un campo enlazado se ve como la ficha `{{nombre}}` y no se edita (se edita la variable).
  - En `TextSection`, "Insertar variable" agrega `{{nombre}}` de una variable de texto o número en el cursor del contenido.

- [ ] **Step 1: Tests que fallan.**
  - Core: `renameVariableCommands("numero", "num")` → el enlace y el texto `"#{{numero}}"` pasan a `num`; `resolveDocument` da el mismo resultado. Con un nombre que existe → `VARIABLE_EXISTS`.
  - Core: `removeVariableCommands` de una variable color enlazada a un relleno y de una de texto usada en `"#{{numero}}"` → el relleno queda con el color, el texto con `"#07"`, y el documento resuelto se ve igual.
  - **(Review Focus 4)** Panel: escribir `Número`, `1x`, `con espacio` y uno repetido → Agregar deshabilitado con el motivo; `fondo_2` → habilitado.
  - Cambiar el valor de una variable de número a 5 → un `exec` `setVariable`.
  - Enlazar el relleno de un rect a la variable `fondo` → `exec` con `bindings: [{property: "style.fill", variable: "fondo"}]`; el campo de relleno muestra `{{fondo}}`.
  - Eliminar una variable usada por 2 objetos → aparece la confirmación con "2 objetos".
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/variables-edit.test.ts` y `pnpm --filter @vector/editor exec vitest run test/variables-panel.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat: variables panel, bindings in properties, safe rename and removal`

---

### Task 13: Editor — Cortar, Copiar, Pegar y soltar imágenes

**Files:**
- Create: `packages/editor/src/edit/clipboard.ts`, `src/actions/clipboard.ts`
- Modify: `src/actions/placeholders.ts`, `src/ui/CanvasView.tsx` (soltar archivos), `src/App.tsx` (eventos `copy`, `cut`, `paste`)
- Test: `packages/editor/test/clipboard.test.ts`

**Interfaces:**
- Consumes: `nodeInPage` (Task 3), `pasteNodes` (Task 4), `fetchAsset`, `deleteCommands`.
- Produces:
  - `class Clipboard { copy(doc: VectorDocument, path: string, ids: string[]): Promise<void>; get empty(): boolean; paste(store: DocStore, target: { parentId: string }, opts: { inPlace: boolean }): Promise<string[]> }`. Vive en memoria mientras la pestaña está abierta (no usa el portapapeles del sistema para objetos).
    - `copy` guarda `nodeInPage` de cada seleccionado (en orden de documento) y baja con `fetchAsset` los bytes de las imágenes y PDF que usan (base64).
    - `paste` manda `pasteNodes` (etiqueta `Pegar`) a la capa activa. En el mismo documento del que se copió y sin `inPlace`, cada pegado sucesivo se corre 5 mm a la derecha y abajo; en otro documento o con `inPlace`, en el mismo lugar. Lo pegado queda seleccionado.
    - Si los datos pasan de 45 MB, no se manda nada y se avisa (Global Constraints).
  - Acciones: **Cortar** (Ctrl+X: copiar + `deleteCommands`, etiqueta `Cortar`), **Copiar** (Ctrl+C), **Pegar** (Ctrl+V), **Pegar en el mismo lugar** (Ctrl+Shift+V). Corren desde los eventos `copy`/`cut`/`paste` del documento (no desde `keydown`), salvo con el foco en un campo de texto, donde el campo se queda con ellos.
  - Pegar con una imagen en el portapapeles del sistema (una captura, una foto copiada en el navegador de archivos): crea una imagen en el centro de la vista con `pasteNodes` (asset con sus bytes; tamaño en píxeles con `createImageBitmap`; ancho a 300 dpi, como mucho el de la página). Tiene prioridad sobre el portapapeles interno si es más reciente que el último Copiar.
  - Soltar archivos PNG/JPG sobre el lienzo: una imagen por archivo, centrada en el punto donde se soltó (una sola operación `Importar`). Un PDF soltado → aviso "Para importar un PDF usá Archivo › Importar".

- [ ] **Step 1: Tests que fallan** (con `DocStore` falso que registra los pedidos):
  - Copiar un rect y pegar dos veces en el mismo documento → dos `pasteNodes`, el segundo 10 mm corrido del original.
  - Pegar en el mismo lugar → posición idéntica.
  - Copiar un rect dentro de un grupo rotado → el nodo mandado tiene la transformación de página (sus bounds coinciden con los del original).
  - Copiar una imagen → el `pasteNodes` lleva su asset con los bytes de `fetchAsset`.
  - Cortar → un `exec` `Cortar` y el portapapeles queda con el objeto.
  - Un `paste` con un archivo `image/png` de 2×1 px en `clipboardData` → `pasteNodes` con un asset `image/png` de `width: 2`, `height: 1`.
  - Un archivo de más de 45 MB → ningún pedido y el aviso.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/clipboard.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): cut, copy, paste and dropping images`

---

### Task 14: Prueba punta a punta, documentación y cierre

**Files:**
- Modify: `packages/editor/e2e/editor.e2e.ts`, `ROADMAP.md`, `src/actions/placeholders.ts` (lo que queda pasa a "3c"), `src/ui/dialogs/HelpDialogs.tsx` (tabla de atajos)
- Test: `packages/editor/e2e/editor.e2e.ts`

**Interfaces:**
- Consumes: todo lo anterior.
- Produces: la prueba punta a punta extendida y el ROADMAP al día.

- [ ] **Step 1: Escribir la prueba** (además de la de 3a). Con el editor sobre un documento nuevo:
  1. Importa una imagen PNG de los fixtures con Archivo › Importar.
  2. Dibuja un rectángulo encima, selecciona los dos y crea la máscara de recorte con Ctrl+7.
  3. Crea un texto con T, escribe `#{{numero}}` y sale con Esc.
  4. En la pestaña Variables crea `numero` (texto, `07`).
  5. Dibuja un trazado de 3 puntos con la pluma y lo cierra.
  6. Copia el trazado con Ctrl+C y lo pega con Ctrl+V.
  7. Guarda con Ctrl+S y exporta a PDF con Ctrl+E.

  Verifica con `readVct` que hay un grupo `clip: true` con la imagen, un texto con `content: "#{{numero}}"`, la variable `numero`, dos `path` cerrados con ids distintos, y que el PDF existe y su página mide lo mismo que el documento (±0,01 mm).
- [ ] **Step 2:** `pnpm --filter @vector/editor e2e` → PASS. Si falla, corregir en la tarea correspondiente.
- [ ] **Step 3: Documentar.**
  - `ROADMAP.md`: plan 3b terminado y qué entregó; "Siguiente: plan 3c" con sus pendientes: Preferencias (paso de las flechas configurable, cuadrícula configurable, y lo de Configuración que se deja afuera según 3a), menús contextuales, reordenar arrastrando en capas, el lock entre procesos, la entrada `embedFonts`, soltar PDF, continuar un trazado abierto con la pluma, fuentes cargadas por el usuario, y los pendientes viejos.
  - Menú Configuración: lo que no se hizo muestra "3c". En el registro, `plan3b` pasa a llamarse `later` y la etiqueta de `MenuBar` dice "3c".
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm --filter @vector/editor e2e` → PASS.
- [ ] **Step 5: Commit** `test(editor): end-to-end box with mask, text, variable, path and export; docs: roadmap for plan 3b`
