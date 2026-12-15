# Vector Editor visual — comodidad, pulido y mantenimiento (`@vector/core`, `@vector/server`, `@vector/mcp`, `@vector/editor`, plan 3c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Completar lo pendiente del MVP para que Vector sea cómodo en el uso diario y no tenga bordes ásperos de historial ni de infraestructura: Preferencias (`Ctrl+,`) y menú Configuración definitivo, menús contextuales y navegación del lienzo por teclado, reordenar capas y objetos arrastrando, continuar trazados abiertos con Pluma (+ cursor y snap al cerrar), soltar PDF sobre el lienzo, fuentes cargadas por el usuario, reemplazo y aviso ante fuentes faltantes, `embedFonts` silencioso sin ensuciar el deshacer, descubrimiento del hub + lock entre procesos + fallback local en MCP, cierre de los menores diferidos de los planes 1, 2 y 3b, y los bugs/ajustes chicos relevados en `docs/detalles.md`.

**Architecture:** Se mantiene la autoridad en el `Workspace` del servidor (`vector serve`) y el núcleo puro `@vector/core` sin DOM ni Node. `@vector/core` suma `moveLayer`, `reparentCommands` (conservando posición en página al cambiar de grupo), `History.applySilent` (para mutaciones internas como incrustar fuentes), fuente de reemplazo opcional en `renderToContext` (sin relajar los exportadores) e invariantes estrictas en el esquema. `@vector/server` y `@vector/mcp` suman descubrimiento del hub (`hub.json`), lock por documento (`.vct.lock`), fallback seguro a modo local en `AutoBackend`, endpoints `GET /api/server/info`, `POST /api/fonts/upload` y `POST /api/pdf/info`, y `importPdf` por bytes. `@vector/editor` suma el store `Preferences` (en `localStorage`), `ContextMenu`, drag & drop con Pointer Events en `LayersPanel`, mejoras en `penTool`/`zoomTool`/`FontPicker`/`Toolbar` y aviso no bloqueante de fuentes faltantes.

**Tech Stack:** Lo de los planes 1, 2, 3a y 3b. Sin dependencias nuevas. Paquetes siempre con `pnpm`.

**Spec:** `docs/superpowers/specs/2026-12-13-vector-mvp-design.md`. Plan anterior: `docs/superpowers/plans/2026-12-14-vector-editor-rest.md` (sus Global Constraints siguen vigentes). Notas de usuario: `docs/detalles.md` (los ajustes chicos entran aquí; sidebars colapsables/redimensionables, menú Ventana, alinear/pathfinder, menú Imagen, líneas guía y preview/color de capas quedan para después). Los tiradores de esquina en trazados/elipses (`docs/superpowers/specs/2026-12-15-nodes-live-corners-design.md`, opción B) también quedan aparte.

## Global Constraints

- Todo lo de los planes 1, 2, 3a y 3b sigue vigente: `@vector/core` sin DOM ni Node, medidas internas en **mm**, `.vct` v1 (**este plan no cambia el formato**), `pnpm`, textos de la UI en español rioplatense.
- **Una acción del usuario = una operación = una entrada de deshacer.** Reordenar una capa o reparentar objetos arrastrando es una sola operación (`Reordenar capa` / `Reordenar`); continuar un trazado con la Pluma se envía en un solo `updateNode` al confirmar (`Trazado`); incrustar fuentes al guardar o exportar **nunca** crea entrada de deshacer ni marca sucio un documento limpio.
- **Nuevas etiquetas de deshacer:** `Reordenar capa`, `Reordenar`.
- **Menú Configuración definitivo:** se habilitan `Preferencias…` (`Ctrl+,`), `Atajos de teclado…`, `Modo de color`, `Servidor…` y `Claude…`. Se eliminan `Unidades`, `Tema` y `Autoguardado…` (que contradicen decisiones del diseño) y se quitan todas las etiquetas `"3c"` / flags `later` residuales.
- **Tope de memoria en export PNG:** además de `EXPORT_MAX_PX = 16384` por lado, se limita el área total a `EXPORT_MAX_PIXELS = 64_000_000` (64 MP ≈ 256 MB RGBA) verificado antes de asignar buffers.
- **Fuentes de usuario:** se guardan en `$XDG_DATA_HOME/vector/fonts/` (fallback `~/.local/share/vector/fonts/`), tope de 15 MB por subida; las fuentes subidas quedan disponibles entre sesiones y se incrustan automáticamente en los `.vct` donde se usen.
- **Bytes por el hub (soltar PDF):** mismo límite de **45 MB** de datos crudos que imágenes.
- **Atajos nuevos:** `Ctrl+,` (Preferencias), `PageUp`/`PageDown` y `Shift+PageUp`/`Shift+PageDown` (desplazar lienzo vertical/horizontal), `Alt+Flechas` / `Shift+Alt+Flechas` (y flechas sin selección) para desplazar el lienzo.

## Review Focus

1. **`embedFonts` silencioso:** guardar o exportar un documento con un texto cuya fuente no estaba incrustada NO agrega entrada `embedFonts` al historial; `Ctrl+Z` inmediato deshace la última edición real del usuario, y un fallo al guardar/exportar no marca `dirty: true` un documento que estaba limpio. → tests en Task 1 y Task 3.
2. **Reparentar objetos entre grupos transformados:** arrastrar un objeto fuera o dentro de un grupo rotado/escalado en `LayersPanel` conserva su posición y tamaño visual en página (error < 1e-6 mm), y un solo `Ctrl+Z` lo devuelve intacto. Un grupo estirado cuyo hijo rotado no puede expresar el skew falla con aviso limpio y no muta nada. → tests en Task 1 y Task 7.
3. **Lock entre procesos y fallback local del MCP:** abrir un `.vct` ya bloqueado por otro proceso vivo falla con `FILE_LOCKED`; un lock cuyo PID ya murió se reemplaza automáticamente. Cuando `vector serve` se detiene (`ECONNREFUSED`), el `AutoBackend` del MCP cae de forma segura a modo local (respetando lock y `FILE_CHANGED`) en vez de quedar trabado en `HUB_UNAVAILABLE`. → tests en Task 4.
4. **Fuente faltante en lienzo vs exportación:** un `.vct` con fuente ausente se dibuja completo en el lienzo usando fuente de reemplazo + banner de aviso no bloqueante, pero `exportPdf`, `exportSvg` y `renderPng` siguen lanzando `MISSING_FONT` (nunca exportan con otra fuente). → tests en Task 2 y Task 9.
5. **Tope de memoria en export PNG:** una página grande a DPI alto se rechaza antes de renderizar si supera 64 MP o 16384 px por lado, indicando el DPI máximo posible. → test en Task 3.

---

## File Structure

```
packages/core/src/
  commands/types.ts, schema.ts, apply.ts   + comando moveLayer
  commands/history.ts                      + History.applySilent
  edit/structure.ts                        + reparentCommands
  model/tree.ts                            + walkVisibleNodes
  model/schema.ts                          page.width/height .positive() + superRefine invariantes
  model/factory.ts                         strip explicit undefined en factories
  text/fonts.ts                            + FontParseError, match().substituted
  variables/resolve.ts                     + issue font_substituted, opción fallbackFont
  render/canvas.ts                         + opciones fallbackFont y allowMissingFonts
  vct/vct-error.ts, vct.ts, migrations.ts  extraer VctError (romper import circular)
packages/server/src/
  discovery.ts                             archivo hub.json (escribir, leer, validar PID)
  doc-lock.ts                              lock por documento <archivo>.vct.lock
  cli.ts                                   registra/borra hub.json al iniciar/cerrar
  workspace.ts                             lock al abrir/cerrar/saveAs, .discarded con timestamp, stamp()
  session.ts                               embedFonts silencioso, importPdf por bytes, tope 64 MP PNG
  fonts/system.ts                          escanear y guardar fuentes de usuario ($XDG_DATA_HOME/vector/fonts)
  render/png.ts                            un solo resolveDocument, INVALID_IMAGE, margen stroke, rasters en vuelo
  pdf/pdf.ts                               CropBox ∩ MediaBox y /UserUnit
  api.ts, hub.ts, protocol.ts              GET /api/server/info, POST /api/fonts/upload, POST /api/pdf/info, FILE_LOCKED
packages/mcp/src/
  backend.ts                               lectura de hub.json + fallback a local ante HUB_UNAVAILABLE
  tools.ts                                 maxWidth en import_image + hint FILE_LOCKED
packages/editor/src/
  view/preferences.ts                      store Preferences (localStorage: nudge, grid)
  view/view-state.ts, draw.ts, cursors.ts  prefs en vista, drawGrid configurable, cursores de Pluma
  actions/placeholders.ts, settings.ts     Configuración definitivo (sin etiquetas 3c)
  actions/edit.ts, view.ts, clipboard.ts   nudge desde prefs, pan con teclado, Pegar menú con clipboard.read()
  tools/nodes.ts, pen.ts, zoom.ts          nudge desde prefs; continuar trazado + cierre; Alt/AltGraph/Shift Zoom
  doc/assets.ts                            fuente de reemplazo + missingFamilies()
  ui/ContextMenu.tsx                       menú contextual reutilizable (lienzo, objetos, nodos, capas)
  ui/LayersPanel.tsx                       drag & drop de capas/objetos + clic derecho
  ui/FontPicker.tsx, TextSection.tsx       navegación teclado + subir fuente .ttf/.otf
  ui/Toolbar.tsx, ContextBar.tsx           swatches sincronizados + selector Zoom +/-
  ui/CanvasView.tsx, App.tsx, theme.css    drop PDF, banner fuente faltante, beforeunload texto, foco botones, overlay +
  ui/dialogs/PreferencesDialog.tsx, ServerDialog.tsx, ClaudeDialog.tsx, DropPdfDialog.tsx
```

---

### Task 1: Core — `moveLayer`, `reparentCommands` y `History.applySilent`

**Files:**
- Modify: `packages/core/src/commands/types.ts`, `packages/core/src/commands/schema.ts`, `packages/core/src/commands/apply.ts`, `packages/core/src/commands/history.ts`, `packages/core/src/edit/structure.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/commands.test.ts`, `packages/core/test/command-schema.test.ts`, `packages/core/test/edit-structure.test.ts`

**Interfaces:**
- Consumes: `findNode`, `findContainer`, `nodeWorldMatrix`, `parentMatrix`, `invert`, `multiply`, `placedOutside`, `topmost`, `isEditable`.
- Produces:
  - Comando `{ type: "moveLayer"; id: string; index: number }`: mueve la capa `id` al índice `clamp(index, doc.layers.length - 1)`; inverso `{ type: "moveLayer", id, index: oldIndex }`. Lanza `NODE_NOT_FOUND` si la capa no existe.
  - `reparentCommands(doc: VectorDocument, ids: string[], targetParentId: string, targetIndex: number): Command[]`:
    - Usa `topmost(doc, ids)` y descarta no editables; valida que `targetParentId` exista, sea contenedor (`Layer` o `GroupNode`), no esté bloqueado y no sea uno de `ids` ni descendiente de ellos (`INVALID_PARENT`).
    - Al cambiar de padre (capa↔grupo o grupo↔grupo), calcula `M_rel = invert(targetParentWorld) · currentParentWorld` y aplica `placedOutside(node, M_rel, null)` para mantener la posición visual en página (emite `updateNode` antes de `moveNode`). Si `placedOutside` retorna `null` (skew no expresable), lanza `CommandError("INVALID_VALUE", "skew")`.
    - Al mover dentro del mismo padre, ajusta el índice por el desplazamiento de elementos removidos antes de `targetIndex`.
  - `History.applySilent(cmd: Command): VectorDocument`: aplica `cmd` vía `applyCommand`, actualiza `this.current` y notifica listeners **sin** tocar `undoStack` ni `redoStack`.

- [ ] **Step 1: Tests que fallan.**
  - `moveLayer`: mover capa 0 al índice 2, verificar orden, deshacer y volver al orden original; id inexistente → `NODE_NOT_FOUND`; esquema acepta `moveLayer` y rechaza `index` no entero.
  - **(Review Focus 2)** `reparentCommands`: sacar un rect de un grupo rotado 30° y escalado ×2 hacia una capa, y meter un rect de una capa dentro de un grupo rotado → en ambos casos sus `nodeBounds` en página coinciden antes y después (error < 1e-6 mm) y `applyCommand` del batch + inverso restaura exactamente el documento original.
  - `reparentCommands` de un grupo dentro de su propio hijo → `INVALID_PARENT`; destino bloqueado → `INVALID_PARENT`; grupo estirado con rect rotado 45° → `INVALID_VALUE`.
  - **(Review Focus 1)** `History.applySilent`: ejecutar edición A, luego `applySilent(addAsset)`, verificar `canUndo() === true` y `undo()` deshace A (no el asset) conservando el asset en `doc.assets`; si había `redoStack`, `applySilent` no lo borra.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/commands.test.ts test/command-schema.test.ts test/edit-structure.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/core test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): moveLayer, reparentCommands and History.applySilent`

---

### Task 2: Core — Fuente de reemplazo para lienzo y menores de revisión del Plan 1

**Files:**
- Create: `packages/core/src/vct/vct-error.ts`
- Modify: `packages/core/src/text/fonts.ts`, `packages/core/src/variables/resolve.ts`, `packages/core/src/render/canvas.ts`, `packages/core/src/model/schema.ts`, `packages/core/src/model/factory.ts`, `packages/core/src/model/tree.ts`, `packages/core/src/vct/vct.ts`, `packages/core/src/vct/migrations.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/model.test.ts`, `packages/core/test/text.test.ts`, `packages/core/test/render-canvas.test.ts`, `packages/core/test/vct.test.ts`

**Interfaces:**
- Consumes: `FontLibrary`, `resolveDocument`, `renderToContext`, `DocumentSchema`, factories.
- Produces:
  - `FontParseError` (`code = "INVALID_FONT"`) en `FontLibrary.add` ante bytes corruptos; `FontLibrary.match` devuelve `{ assetId, font, substituted: boolean }` y `FontLibrary.first(): { assetId, font } | null`.
  - `ResolveIssue["kind"]` agrega `"font_substituted"`.
  - `resolveDocument(doc, fonts?, opts?: { fallbackFont?: FontLibrary })`: si falta la familia en `fonts`, registra `missing_font` en `issues`; si `opts?.fallbackFont?.first()` existe, calcula el layout con esa fuente de reemplazo para que la escena sea dibujable.
  - `RenderOptions` agrega `fallbackFont?: FontLibrary` y `allowMissingFonts?: boolean` (default `false`): cuando `allowMissingFonts: true`, `renderToContext` no llama `assertTextLaidOut`, usa `fallbackFont` si se dio, y si aun así un texto no tiene layout dibuja su marco punteado de placeholder. Los exportadores (`exportPdf`, `exportSvg`) no pasan estas opciones y siguen lanzando `ExportError("MISSING_FONT")`.
  - `DocumentSchema`: `page.width` y `page.height` con `.positive()`, y `.superRefine` exigiendo `assets[k].id === k` e IDs de capas/nodos globales únicos.
  - Factories (`createRect`, `createEllipse`, `createLine`, `createPath`, `createText`, `createImage`, `createReference`, `createGroup`): ignoran propiedades con valor `undefined` explícito.
  - `walkVisibleNodes(doc, fn, opts?: { skipClipMasks?: boolean })` en `model/tree.ts`.
  - `VctError` en `vct/vct-error.ts` (sin import circular `vct.ts` ↔ `migrations.ts`).

- [ ] **Step 1: Tests que fallan.**
  - `FontLibrary.add` con bytes basura → `FontParseError`; `match` de peso 700 cuando solo hay 400 → `substituted: true` y `resolveDocument` reporta `font_substituted`.
  - **(Review Focus 4)** `renderToContext` con texto de fuente ausente: por defecto lanza `ExportError("MISSING_FONT")`; con `{ allowMissingFonts: true, fallbackFont }` dibuja el texto con el reemplazo sin lanzar; con `{ allowMissingFonts: true }` y sin `fallbackFont` dibuja el marco placeholder sin lanzar.
  - `DocumentSchema.safeParse`: rechaza `page: { width: 0, height: 10 }`, rechaza `assets: { a: { id: "b", ... } }`, rechaza dos nodos con igual `id`.
  - `createRect({ width: undefined })` conserva `width: 10`.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/model.test.ts test/text.test.ts test/render-canvas.test.ts test/vct.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/core test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): canvas fallback font, schema invariants and plan-1 review minors`

---

### Task 3: Server — `embedFonts` silencioso, APIs de 3c y menores de revisión del Plan 2

**Files:**
- Modify: `packages/server/src/session.ts`, `packages/server/src/workspace.ts`, `packages/server/src/render/png.ts`, `packages/server/src/pdf/pdf.ts`, `packages/server/src/fonts/system.ts`, `packages/server/src/api.ts`, `packages/server/src/hub.ts`, `packages/server/src/protocol.ts`
- Test: `packages/server/test/session.test.ts`, `packages/server/test/workspace.test.ts`, `packages/server/test/png.test.ts`, `packages/server/test/pdf.test.ts`, `packages/server/test/fonts.test.ts`, `packages/server/test/hub-api.test.ts`

**Interfaces:**
- Consumes: `History.applySilent`, `walkVisibleNodes`, `FontLibrary`, `pdfInfo`.
- Produces:
  - `DocumentSession.embedFontsUnlocked()`: usa `this.history.applySilent({ type: "batch", label: "embedFonts", commands })`, agrega bytes a `this.bytes` e incrementa `this.ver` **sin** marcar `this.isDirty = true` ni empujar al `undoStack`.
  - `EXPORT_MAX_PIXELS = 64_000_000` junto con `EXPORT_MAX_PX = 16384` en `session.ts` al exportar PNG (error `EXPORT_FAILED` indicando el DPI máximo).
  - `importPdf` en `protocol.ts` / `session.ts`: acepta `{ op: "importPdf", path, pdfPath, ... }` **o** `{ op: "importPdf", path, pdfData: string /* base64 */, fileName: string, page?, parentId?, center?, label? }`.
  - `Workspace.discardAutosave(path)`: renombra a `<path>.autosave.discarded-<timestamp>` (sin pisar descartes previos); en `saveAs`, llama `encode()` antes de `discardAutosave(target)`; `stamp()` no silencia errores que no sean `ENOENT`.
  - `renderPng`: llama `resolveDocument` una sola vez; envuelve imagen corrupta en `VectorError("INVALID_IMAGE")`; suma `stroke.width / 2` al margen de recorte de `nodeId`; reserva memoria estimada de rasters en vuelo contra `budgetBytes`.
  - `pdfInfo`: intersecta `CropBox` con `MediaBox` y escala por `/UserUnit` si está presente.
  - `SystemFonts`: carga también fuentes `.ttf`/`.otf` de `$XDG_DATA_HOME/vector/fonts/` (fallback `~/.local/share/vector/fonts/`); agrega `addUserFont(name: string, bytes: Uint8Array): Promise<{ family, weight, style, name }>` (valida con `FontLibrary`, escribe atómicamente y agrega al índice en vivo).
  - HTTP API en `api.ts` / `hub.ts` (habilitando `POST` con chequeo de `Host`/`Origin` y tope de cuerpo):
    - `GET /api/server/info` → `{ version, port, pid, hubFile, openDocuments, mcpClients, editorClients }`.
    - `POST /api/fonts/upload` (`{ name, data }`, máx. 15 MB) → `{ family, weight, style, name }`.
    - `POST /api/pdf/info` (`{ data }`, máx. 45 MB) → `{ pageCount, pages }`.

- [ ] **Step 1: Tests que fallan.**
  - **(Review Focus 1)** Crear doc, agregar texto sin fuente embebida, guardar: `canUndo()` sigue deshaciendo el texto (no `embedFonts`); en un documento ya guardado y limpio, `export` que falla al escribir deja `dirty === false`.
  - **(Review Focus 5)** Export PNG de una página 1000×1000 mm a 300 DPI (> 64 MP) → `EXPORT_FAILED` con el DPI máximo permitido.
  - `discardAutosave` dos veces seguidas produce dos archivos `.discarded-*` distintos; `saveAs` cuando falla `encode` deja intacto el autosave del destino.
  - `renderPng` con PNG corrupto → `INVALID_IMAGE`; `pdfInfo` con `CropBox` más grande que `MediaBox` recorta al `MediaBox` y respeta `/UserUnit`.
  - `POST /api/fonts/upload` con TTF de fixture → devuelve `{ family, weight, style }`, aparece en `GET /api/fonts` y se sirve en `GET /api/fonts/file`; bytes inválidos → 400.
  - `POST /api/pdf/info` + `importPdf` con `pdfData` base64 crean el nodo `reference` con los bytes embebidos.
  - `GET /api/server/info` devuelve puerto, versión, documentos abiertos y conteo de clientes `mcp`/`editor`.
- [ ] **Step 2:** `pnpm --filter @vector/server test` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/server test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): silent embedFonts, user fonts upload, PDF bytes API and plan-2 review minors`

---

### Task 4: Server & MCP — Descubrimiento del hub, lock entre procesos, fallback local y `maxWidth`

**Files:**
- Create: `packages/server/src/discovery.ts`, `packages/server/src/doc-lock.ts`
- Modify: `packages/server/src/cli.ts`, `packages/server/src/workspace.ts`, `packages/server/src/protocol.ts`, `packages/server/src/index.ts`, `packages/mcp/src/backend.ts`, `packages/mcp/src/tools.ts`, `packages/editor/src/doc/doc-store.ts`
- Test: `packages/server/test/discovery.test.ts` (new), `packages/server/test/doc-lock.test.ts` (new), `packages/mcp/test/tools.test.ts`, `packages/mcp/test/stdio.test.ts`

**Interfaces:**
- Consumes: `FsFacade`, `Workspace`, `AutoBackend`, `HubBackend`, `LocalBackend`.
- Produces:
  - `discovery.ts`: `hubDiscoveryPath()`, `writeHubDiscovery(port)`, `readHubDiscovery(): Promise<{ pid: number; port: number } | null>`, `removeHubDiscovery()` (solo borra si el `pid` coincide). Verifica si el proceso sigue vivo (`process.kill(pid, 0)`) y limpia archivos huérfanos.
  - `doc-lock.ts`: `acquireDocLock(path)`, `releaseDocLock(path)` sobre `<path>.vct.lock` con creación exclusiva `wx` (`{ pid, startedAt }`). Si el PID registrado ya murió, limpia el lock huérfano y reintenta; si sigue vivo, lanza `VectorError("FILE_LOCKED", ...)`. `parseOperation` también rechaza exportar sobre `.lock`.
  - `Workspace`: adquiere lock en `load()` / `writeAndOpen()`, transfiere en `saveAs`, libera en `close()` / `closeAll()`. Opción `lock?: boolean` (default `true`; puede desactivarse en tests con `FsFacade` en memoria si no provee lock).
  - `AutoBackend` en `packages/mcp/src/backend.ts`:
    - Si no se definió `VECTOR_PORT`, `connectBackend` consulta `readHubDiscovery()` antes de usar `7431`.
    - Cuando una operación al `HubBackend` falla con `HUB_UNAVAILABLE` y `detectHub()` confirma `ECONNREFUSED` (el servidor se detuvo), hace fallback limpio a un `LocalBackend` perezoso (cargando `SystemFonts` una sola vez), avisa en `stderr` y ejecuta en local protegido por `doc-lock` y `FILE_CHANGED`. Si el servidor vuelve a arrancar, vuelve al hub en el próximo intento.
  - `packages/mcp/src/tools.ts`: agrega `maxWidth` a `import_image` y agrega hint para `FILE_LOCKED`.

- [ ] **Step 1: Tests que fallan.**
  - `discovery`: escribir, leer con PID vivo, leer con PID inexistente (limpia y devuelve `null`), `removeHubDiscovery` no borra si pertenece a otro PID.
  - **(Review Focus 3)** `doc-lock`: dos `Workspace` con distinto PID (inyectado para test) intentando abrir el mismo `.vct` → el segundo recibe `FILE_LOCKED`; al cerrar el primero, el segundo abre sin error; un `.vct.lock` dejado por un PID muerto se reemplaza automáticamente.
  - **(Review Focus 3)** `AutoBackend`: conectado al hub, se cierra el servidor → la siguiente operación cae a `LocalBackend` y responde correctamente (en vez de quedar trabada en `HUB_UNAVAILABLE`).
  - `import_image` MCP acepta `maxWidth` y lo pasa en la operación `importImage`.
- [ ] **Step 2:** `pnpm --filter @vector/server test && pnpm --filter @vector/mcp test` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/server test && pnpm --filter @vector/mcp test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server,mcp): hub discovery, cross-process document locks, MCP local fallback and import_image maxWidth`

---

### Task 5: Editor — Preferencias (`Ctrl+,`) y menú Configuración definitivo

**Files:**
- Create: `packages/editor/src/view/preferences.ts`, `packages/editor/src/ui/dialogs/PreferencesDialog.tsx`, `packages/editor/src/ui/dialogs/ServerDialog.tsx`, `packages/editor/src/ui/dialogs/ClaudeDialog.tsx`
- Modify: `packages/editor/src/view/view-state.ts`, `packages/editor/src/actions/placeholders.ts`, `packages/editor/src/actions/settings.ts`, `packages/editor/src/actions/file.ts`, `packages/editor/src/actions/edit.ts`, `packages/editor/src/tools/nodes.ts`, `packages/editor/src/tools/types.ts`, `packages/editor/src/edit/snapper.ts`, `packages/editor/src/view/draw.ts`, `packages/editor/src/ui/CanvasView.tsx`, `packages/editor/src/ui/MenuBar.tsx`, `packages/editor/src/ui/dialogs/FileDialogs.tsx`, `packages/editor/src/ui/dialogs/HelpDialogs.tsx`, `packages/editor/src/net/api.ts`
- Test: `packages/editor/test/preferences.test.tsx` (new), `packages/editor/test/app-shell.test.tsx`, `packages/editor/test/draw.test.ts`

**Interfaces:**
- Consumes: `GET /api/server/info`, `ViewState`, `ActionRegistry`, `FileFlows`.
- Produces:
  - `Preferences` (`vector.prefs.v1` en `localStorage`): `{ nudgeMm: 0.5, nudgeShiftMm: 5, gridMm: 5, gridMajorEvery: 2 }` con validación de rango, `set(patch)` y `reset()`.
  - `ViewState` expone `prefs` y publica sus valores en `ViewSnapshot`: `actions/edit.ts` y `tools/nodes.ts` leen `nudgeMm`/`nudgeShiftMm`; `Snapper` y `drawGrid` leen `gridMm`/`gridMajorEvery`; `ShortcutsDialog` muestra los pasos actuales.
  - Menú `Configuración` sin `Unidades`, `Tema`, `Autoguardado…` ni etiquetas `"3c"`:
    - `Preferencias…` (`Ctrl+,`) → `PreferencesDialog`.
    - `Atajos de teclado…` → `ShortcutsDialog`.
    - `Modo de color` → submenú RGB/CMYK.
    - `Servidor…` → `ServerDialog` (estado de conexión, URL, puerto, versión, documentos abiertos en el servidor).
    - `Claude…` → `ClaudeDialog` (clientes MCP conectados en vivo, bloque `.mcp.json` con botón copiar).

- [ ] **Step 1: Tests que fallan.**
  - Cambiar `nudgeMm` a `2` y `gridMm` a `10` desde `PreferencesDialog`: persiste en `localStorage`, mover un objeto con `ArrowRight` desplaza 2 mm, `drawGrid` traza cada 10 mm, `Restaurar valores` vuelve a `0.5` / `5` / `5`.
  - El menú `Configuración` tiene las 5 entradas habilitadas y no existe ningún elemento `.tag` con `"3c"` en toda la barra de menús.
  - `ServerDialog` y `ClaudeDialog` muestran los datos de `api.serverInfo()`.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/preferences.test.tsx test/app-shell.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/editor test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): Preferences dialog, configurable nudge/grid and Settings dialogs`

---

### Task 6: Editor — Menús contextuales (clic derecho) y atajos para desplazarse por el lienzo

**Files:**
- Create: `packages/editor/src/ui/ContextMenu.tsx`
- Modify: `packages/editor/src/ui/CanvasView.tsx`, `packages/editor/src/ui/LayersPanel.tsx`, `packages/editor/src/actions/view.ts`, `packages/editor/src/ui/dialogs/HelpDialogs.tsx`, `packages/editor/src/App.tsx`, `packages/editor/src/theme.css`
- Test: `packages/editor/test/context-menu.test.tsx` (new), `packages/editor/test/canvas-view.test.tsx`, `packages/editor/test/layers-panel.test.tsx`

**Interfaces:**
- Consumes: `ActionRegistry`, `ActionContext`, `Selection`, `hitTest`, `nodesTool` (acciones de nodo).
- Produces:
  - `ContextMenu` reutilizable: posicionamiento con clamp dentro del viewport, ítems, separadores, submenús (`Ordenar ▸`), navegación con flechas/Enter/Esc y cierre al hacer clic afuera o scroll.
  - Clic derecho en el lienzo (`CanvasView`):
    - En Nodos sobre un nodo: `Convertir a esquina`, `Convertir a suave`, `Eliminar nodo` + acciones de objeto.
    - Sobre un objeto (si no estaba seleccionado y es seleccionable, lo selecciona primero): Cortar, Copiar, Pegar, Pegar en el mismo lugar, Duplicar, Eliminar | Agrupar/Desagrupar, Crear/Soltar máscara de recorte, Convertir a trayecto, Ordenar ▸ | Bloquear, Ocultar.
    - Sobre espacio vacío: Pegar, Pegar en el mismo lugar, Seleccionar todo | Ajustar página, Tamaño real, Cuadrícula, Reglas, Ajustar a objetos.
  - Clic derecho en `LayersPanel`:
    - Capa: Renombrar, Nueva capa, Mostrar/Ocultar, Bloquear/Desbloquear, Eliminar capa.
    - Objeto: Renombrar, Duplicar, Eliminar | Agrupar/Desagrupar, Crear/Soltar máscara, Ordenar ▸ | Mostrar/Ocultar, Bloquear/Desbloquear.
  - Atajos de desplazamiento del lienzo: `PageUp`/`PageDown` (`±120 px` vertical), `Shift+PageUp`/`Shift+PageDown` (`±120 px` horizontal), `Alt+Flechas` (`40 px`) y `Shift+Alt+Flechas` (`160 px`), y flechas sin selección (`40 px` / `160 px`). Documentados en `ShortcutsDialog`.

- [ ] **Step 1: Tests que fallan.**
  - Clic derecho sobre un rect no seleccionado en el lienzo → lo selecciona, abre el menú con Duplicar/Eliminar/Ordenar y ejecutar Duplicar duplica el objeto.
  - Clic derecho sobre espacio vacío → ofrece Pegar / Seleccionar todo / Cuadrícula / Reglas; Esc cierra el menú.
  - Clic derecho sobre una capa y sobre un objeto en `LayersPanel` → Renombrar activa el campo inline; Ocultar ejecuta `updateLayer`/`updateNode`.
  - `PageDown`, `Shift+PageDown` y `Alt+ArrowRight` desplazan el `viewport` los píxeles esperados; sin selección, `ArrowRight` desplaza el `viewport` y con selección sigue haciendo nudge.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/context-menu.test.tsx test/canvas-view.test.tsx test/layers-panel.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/editor test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): context menus on canvas and layers panel, and keyboard canvas panning`

---

### Task 7: Editor — Reordenar capas y objetos arrastrando en el panel de capas

**Files:**
- Modify: `packages/editor/src/ui/LayersPanel.tsx`, `packages/editor/src/theme.css`
- Test: `packages/editor/test/layers-panel.test.tsx`

**Interfaces:**
- Consumes: `moveLayer`, `reparentCommands`, `execGuardedEdit`, `Selection`.
- Produces:
  - Drag & drop con Pointer Events en `LayersPanel` (umbral 4 px, ignorado sobre botones/twisty/input de renombrar):
    - Arrastrar capa → solo muestra líneas de inserción entre capas; al soltar envía `{ type: "moveLayer", id, index }` con etiqueta `"Reordenar capa"`.
    - Arrastrar objeto(s) (si está seleccionado, arrastra toda la selección; si no, solo ese) → tercio superior/inferior muestra línea `before`/`after` en ese padre; centro de una capa o grupo muestra resaltado `drop-into` para soltar adentro (y despliega el grupo). Al soltar envía `reparentCommands(...)` con etiqueta `"Reordenar"`.
    - Ignora destinos inválidos (capas/grupos bloqueados, soltar un grupo en sí mismo o un descendiente) sin mostrar indicador válido.

- [ ] **Step 1: Tests que fallan.**
  - Arrastrar `Capa 1` encima de `Capa 2` → `moveLayer` con el índice correcto y etiqueta `"Reordenar capa"`.
  - Arrastrar un objeto sobre otro en la misma capa → `reparentCommands` lo reordena.
  - **(Review Focus 2)** Arrastrar un objeto dentro de un grupo rotado (zona central) y luego sacarlo a otra capa → una sola operación `"Reordenar"` que incluye el `updateNode` de transform + `moveNode`, y despliega el grupo.
  - Intentar arrastrar un grupo dentro de su propio hijo o dentro de una capa bloqueada → no envía ninguna operación.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/layers-panel.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/editor test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): drag-and-drop reordering of layers and objects in LayersPanel`

---

### Task 8: Editor — Pluma (continuar trazados + cursor/snap de cierre) y soltar PDF sobre el lienzo

**Files:**
- Create: `packages/editor/src/ui/dialogs/DropPdfDialog.tsx`
- Modify: `packages/editor/src/tools/pen.ts`, `packages/editor/src/view/cursors.ts`, `packages/editor/src/view/draw.ts`, `packages/editor/src/tools/types.ts`, `packages/editor/src/ui/CanvasView.tsx`, `packages/editor/src/actions/import-export.ts`, `packages/editor/src/actions/file.ts`, `packages/editor/src/ui/dialogs/FileDialogs.tsx`, `packages/editor/src/net/api.ts`
- Test: `packages/editor/test/pen-tool.test.ts`, `packages/editor/test/import-export.test.tsx`, `packages/editor/test/canvas-view.test.tsx`

**Interfaces:**
- Consumes: `nodeWorldMatrix`, `invert`, `applyToPoint`, `POST /api/pdf/info`, `importPdf` con `pdfData`.
- Produces:
  - En `penTool`:
    - **Continuar trazado abierto:** al hacer clic (sin trazado activo) a ≤ `CLOSE_PX` del primer o último nodo de un `PathNode` abierto y editable, carga sus puntos en página (invirtiendo si fue el primero) y continúa extendiéndolo; al terminar/cerrar manda un solo `updateNode` sobre ese `PathNode` (`"Trazado"`).
    - **Cursor y snap al cerrar (`docs/detalles.md`):** cuando `nodes.length >= 2` y el puntero está a ≤ `CLOSE_PX` del nodo inicial, `hover` hace snap magnético exacto a `nodes[0].p`, `cursorAt` devuelve el cursor dedicado de cierre (pluma + `○`) y el overlay resalta el nodo objetivo; sobre un extremo continuable, `cursorAt` devuelve cursor de continuación (pluma + `/`).
  - En `CanvasView` (`onDrop`):
    - Al soltar un `.pdf` (máx. 45 MB): consulta `POST /api/pdf/info`; con 1 página importa directo (`importPdf` con `pdfData` base64); con varias páginas abre `DropPdfDialog` para elegir página y luego importa.

- [ ] **Step 1: Tests que fallan.**
  - Dibujar un trazado abierto de 2 puntos, soltar con Enter, luego con Pluma hacer clic en el último punto, agregar un tercero y cerrar en el primero → `updateNode` sobre el mismo id con 3 puntos y `closed: true`. Repetir arrancando desde el primer punto (extremo inicial).
  - Hover cerca del primer nodo con ≥ 2 nodos → `cursorAt` devuelve el cursor de cierre y el segmento de vista previa aterriza exactamente en `nodes[0].p`.
  - Soltar un PDF de 1 página sobre el lienzo → llama `pdfInfoBytes` y envía `importPdf` con `pdfData` y `page: 1`.
  - Soltar un PDF de 3 páginas → abre `DropPdfDialog`, elegir página 2 → envía `importPdf` con `page: 2`. PDF > 45 MB → aviso de tamaño sin enviar nada.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/pen-tool.test.ts test/import-export.test.tsx test/canvas-view.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/editor test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): pen continue open path with close cursor/snap, and PDF drag-and-drop`

---

### Task 9: Editor — Fuentes de usuario, reemplazo de fuente faltante, `FontPicker` teclado y pendientes menores de 3b

**Files:**
- Modify: `packages/editor/src/ui/FontPicker.tsx`, `packages/editor/src/ui/TextSection.tsx`, `packages/editor/src/doc/assets.ts`, `packages/editor/src/view/draw.ts`, `packages/editor/src/ui/CanvasView.tsx`, `packages/editor/src/App.tsx`, `packages/editor/src/actions/clipboard.ts`, `packages/editor/src/net/api.ts`, `packages/editor/src/tools/types.ts`, `packages/editor/src/theme.css`
- Test: `packages/editor/test/text-section.test.tsx`, `packages/editor/test/assets.test.ts`, `packages/editor/test/canvas-view.test.tsx`, `packages/editor/test/clipboard.test.ts`

**Interfaces:**
- Consumes: `POST /api/fonts/upload`, `renderToContext({ fallbackFont, allowMissingFonts })`, `pendingGuards()`, `navigator.clipboard?.read`.
- Produces:
  - `FontPicker`: navegación completa por teclado (`ArrowDown`/`ArrowUp`/`Home`/`End`/`Enter`/`Escape`, `aria-activedescendant`) y botón `"Cargar fuente (.ttf / .otf)…"` que sube vía `uploadFont()`, refresca la lista de fuentes y aplica la nueva familia.
  - `AssetCache`: carga una fuente de reemplazo del sistema cuando falta alguna familia, expone `fallbackFonts` y `missingFamilies(doc)`; `drawScene` dibuja con `{ fallbackFont, allowMissingFonts: true }`; `CanvasView` muestra banner no bloqueante `"Falta la fuente «…» · mostrando con reemplazo"`.
  - `App.tsx`: `beforeunload` también protege si hay una edición de texto activa con cambios sin confirmar (`hasPendingTextEdit`).
  - `actions/clipboard.ts`: `edit.paste` desde el menú intenta leer imágenes del portapapeles del sistema con `navigator.clipboard?.read()` (fallback silencioso al portapapeles interno si no hay permiso o imagen).

- [ ] **Step 1: Tests que fallan.**
  - `FontPicker`: abrir, presionar `ArrowDown` dos veces + `Enter` selecciona la tercera familia; subir un `.ttf` dispara `uploadFont` y llama `onPick` con la familia devuelta.
  - **(Review Focus 4)** `CanvasView` con un texto cuya fuente no existe ni embebida ni en el servidor: dibuja el lienzo sin error fatal y muestra el aviso `Falta la fuente «…»`.
  - `beforeunload` con texto en edición pendiente llama `preventDefault()`.
  - `edit.paste` desde menú con `navigator.clipboard.read` devolviendo un blob `image/png` inserta la imagen vía `placeImages`; si `read` rechaza, pega del portapapeles interno.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/text-section.test.tsx test/assets.test.tsx test/canvas-view.test.tsx test/clipboard.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/editor test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): user fonts upload, missing-font fallback notice, FontPicker keyboard nav and 3b minors`

---

### Task 10: Editor — Pulido de `docs/detalles.md`, prueba E2E de 3c y cierre del roadmap

**Files:**
- Modify: `packages/editor/src/ui/Toolbar.tsx`, `packages/editor/src/App.tsx`, `packages/editor/src/tools/zoom.ts`, `packages/editor/src/ui/CanvasView.tsx`, `packages/editor/src/ui/ContextBar.tsx`, `packages/editor/src/theme.css`, `packages/editor/e2e/editor.e2e.ts`, `ROADMAP.md`
- Test: `packages/editor/test/tools.test.ts`, `packages/editor/test/app-shell.test.tsx`, `packages/editor/test/canvas-view.test.tsx`, `packages/editor/e2e/editor.e2e.ts`

**Interfaces:**
- Consumes: `toCssColor`, `cmykToRgb`, `common`, `ViewState`, `Selection`.
- Produces:
  - **Swatches sincronizados en `Toolbar`:** reciben el relleno y trazo común de la selección (color CSS, `none` con diagonal roja, o `mixed`); sin selección muestran el estilo por defecto del modo de color del documento.
  - **Zoom alejar confiable en Linux/Hyprland:** `CanvasView` detecta `e.altKey || e.getModifierState?.("AltGraph")`; `zoomTool` captura `startAlt` en `pointerdown`, acepta `startAlt || e.alt || e.shift` y un modo configurable `in | out` controlado desde `ContextBar` (`Acercar (+)` / `Alejar (−)` cuando la herramienta Zoom está activa).
  - **Reborde de foco en botones (`theme.css`):** `button:focus { outline: none; } button:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }`.
  - **Overlay rojo `+` de desborde:** en `CanvasView`, solo se dibuja sobre las cajas de texto desbordadas que están seleccionadas o en edición activa.
  - **Prueba E2E ampliada (`packages/editor/e2e/editor.e2e.ts`):** verifica Preferencias (`Ctrl+,`), menú contextual en el lienzo, reordenar en el panel de capas arrastrando, continuar un trazado abierto con Pluma y soltar un PDF.
  - **Actualización de `ROADMAP.md`:** marcar Plan 3c como terminado y registrar lo que queda de `docs/detalles.md` para la siguiente etapa.

- [ ] **Step 1: Tests que fallan.**
  - `Toolbar`: con un rect relleno rojo y trazo azul seleccionado, los swatches muestran rojo y azul; con `fill: null`, el swatch de relleno lleva clase `none`; con dos rects de distinto relleno, lleva clase `mixed`.
  - `zoomTool`: presionar con `alt: true` y soltar con `alt: false` hace zoom-out (`0.5`); `shift: true` o modo `"out"` también hace zoom-out.
  - `CanvasView`: caja de texto desbordada solo pasa a `overlay.overflow` cuando está seleccionada o en edición.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/tools.test.ts test/app-shell.test.tsx test/canvas-view.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces y ampliar `packages/editor/e2e/editor.e2e.ts`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm editor:build && pnpm --filter @vector/editor e2e` → PASS.
- [ ] **Step 5: Actualizar `ROADMAP.md` y Commit** `feat(editor): toolbar swatches, zoom-out fix, focus polish, E2E and roadmap for plan 3c`
