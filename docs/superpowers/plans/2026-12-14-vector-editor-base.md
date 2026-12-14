# Vector Editor visual — base (`@vector/editor`, plan 3a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un editor en el navegador, servido por `vector serve`, en el que se abre, crea y guarda un `.vct`; se dibujan rectángulos, elipses y líneas; se seleccionan, mueven, escalan y rotan objetos; se editan sus propiedades y capas; y se ven en vivo (y se deshacen) las ediciones que hace Claude por MCP.

**Architecture:** El `Workspace` del servidor es la autoridad sobre los documentos abiertos (decisión del 2026-12-14, reemplaza "el editor es la autoridad" del diseño): tiene el documento, el historial y el autosave. El hub deja de reenviar operaciones al editor. El editor es un cliente más del hub, como el MCP: manda operaciones (`commands`, `undo`, `save`…), se suscribe a una ruta y recibe un evento por cada cambio, y entonces pide el estado (`state`). Durante un arrastre el editor aplica los comandos localmente con `applyCommand` para dibujar la vista previa, y los manda en una sola operación al soltar (una entrada de historial). Bytes de assets, rasters de PDF de referencia y el listado de carpetas salen por HTTP (`/api/…`). La geometría de edición (hit-testing, mover/escalar/rotar, duplicar, orden) es pura y vive en core.

**Tech Stack:** Lo de los planes 1 y 2, más `vite@^8.4`, `react@^19.3` + `react-dom@^19.3`, `@vitejs/plugin-react@^6.3`, `@types/react@^19.3`, `@types/react-dom@^19.3`, `jsdom@^31` y `@testing-library/react@^16.3` (tests de componentes), `@playwright/test@^1.66` (una prueba punta a punta con el Chromium del sistema, `/usr/bin/chromium`). Antes de escribir código con Vite, React o Playwright, consultar su documentación actual con Context7.

**Spec:** `docs/superpowers/specs/2026-12-13-vector-mvp-design.md`. Diseño visual aprobado: https://claude.ai/artifact/LFBfGq3pLsaqAU8Dq1vgYs (mesas *Editor — pantalla principal*, *Diálogos y avisos*, *Menús y configuración*). También: `docs/superpowers/reviews/2026-12-13-vector-server-mcp-final-review.md` (pendientes del plan 2).

Este es el plan 3a de 4 (1 núcleo, 2 servidor + MCP, 3a base del editor, 3b resto del editor: nodos, pluma, texto, variables, snapping, portapapeles, importar, exportar desde la UI, preferencias).

## Global Constraints

- Todo lo de los planes 1 y 2 sigue vigente (core sin DOM ni Node; ESM; `strict`; `noUncheckedIndexedAccess`; mm; `.vct` v1; pnpm; commits con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`).
- `packages/editor` es código de navegador: sin APIs de Node en `src/` (sí en sus tests y en `vite.config.ts`). Navegador objetivo: Chromium.
- **El editor nunca toca el disco**: todo pasa por operaciones del hub o por `/api/…`.
- **Una acción del usuario = una operación `commands` = una entrada de deshacer.** Un arrastre manda una sola operación al soltar; los campos numéricos mandan al confirmar (Enter o perder el foco); el deslizador de opacidad manda al soltar.
- Unidades en pantalla: mm con 2 decimales y coma decimal (`70,00 mm`); los campos aceptan coma o punto. Rotación en grados, 1 decimal (`12,5°`).
- Textos de la UI en español rioplatense (voseo), tal como en el diseño.
- Colores de la interfaz (del diseño): fondo de la app `#1c1d21`; barras `#202125`; paneles `#24262b`; alrededor del lienzo `#141518`; bordes `#2e3036` / `#33363d`; campos `#1a1b1f` con borde `#363940`; texto `#e6e7ea`; secundario `#9a9ea8`; atenuado `#8b8f99`; acento y selección `#4c8dff`; fila o herramienta activa `#2f4673`; botón primario `#3b6fd9`; peligro `#a8402f`; "sin guardar" `#f0b35a`; conectado `#4cc38a`. Fuente Inter (empaquetada con el editor, sin pedir nada a internet), 12 px en paneles.
- Medidas del diseño: barra de menús 40 px, barra de contexto 36 px, herramientas 48 px, panel derecho 300 px, barra de estado 24 px, reglas 20 px.
- 100 % de zoom = tamaño real: `96 / 25,4` px por mm (por `devicePixelRatio` en el canvas). Zoom entre 2 % y 6400 %.
- El servidor sigue escuchando solo en `127.0.0.1`, con el chequeo de `Host` y `Origin` del plan 2, también para `/api/…`.

### Atajos (del diseño, *Menús y configuración*; los marcados 3b quedan visibles y deshabilitados)

| Acción | Atajo | | Acción | Atajo |
|---|---|---|---|---|
| Nuevo… | Ctrl+N | | Seleccionar todo | Ctrl+A |
| Abrir… | Ctrl+O | | Deseleccionar | Esc |
| Guardar | Ctrl+S | | Acercar / Alejar | Ctrl++ / Ctrl+− |
| Guardar como… | Ctrl+Shift+S | | Ajustar página | Ctrl+0 |
| Cerrar documento | Ctrl+W | | Tamaño real | Ctrl+1 |
| Deshacer | Ctrl+Z | | Reglas | Ctrl+R |
| Rehacer | Ctrl+Shift+Z | | Panel lateral | F7 |
| Duplicar | Ctrl+D | | Agrupar / Desagrupar | Ctrl+G / Ctrl+Shift+G |
| Eliminar | Supr, Retroceso | | Traer adelante / Enviar atrás | Ctrl+] / Ctrl+[ |
| Herramientas | V, A (3b), M, L, \, P (3b), T (3b), H, Z | | Al frente / Al fondo | Ctrl+Shift+] / Ctrl+Shift+[ |
| Mano temporal | espacio sostenido | | Mover 0,5 mm / 5 mm | flechas / Shift+flechas |
| Importar, Exportar, Cortar, Copiar, Pegar | 3b | | Cuadrícula, Ajustar a objetos | 3b |

Los atajos con una letra sola no se disparan mientras el foco está en un campo de texto.

## Review Focus

1. **Se corta la conexión con el servidor en medio de un arrastre o se reinicia `vector serve`:** el editor muestra el aviso de conexión perdida, reintenta solo (0,5 s → 5 s), al volver se suscribe de nuevo y recarga el estado. Una operación que quedó sin respuesta se da por fallida: la vista previa vuelve atrás y nunca se reenvía sola (no se duplica). Si el servidor se reinició, `state` devuelve `RECOVERY_AVAILABLE` y aparece el diálogo de recuperar. → test en Task 6.
2. **Claude edita mientras el usuario arrastra:** la vista previa se recalcula sobre el documento nuevo. Si Claude borró el objeto que se arrastra, el arrastre se cancela y aparece un aviso ("El objeto ya no existe"). Nunca se manda un comando sobre un id que no existe sin mostrar el error. → test en Task 8.
3. **Capas y objetos bloqueados, y la capa de referencia (bloqueada por defecto):** no se seleccionan con clic, recuadro ni Ctrl+A, y no los mueven las flechas ni Eliminar. Desde el panel de capas solo se cambia su visibilidad, su bloqueo y su nombre. → tests en Task 3 y Task 8.
4. **Entradas numéricas raras:** `12,5`, `12.5`, `  7 mm`, `abc`, vacío, `-3` como ancho, `1e9`, y un radio mayor que medio lado. Los valores válidos se aceptan con coma o punto; uno inválido deja el valor anterior y marca el campo; un ancho o alto negativo se lleva a 0; un radio se recorta a la mitad del lado menor. → test en Task 10.
5. **Objetos rotados o dentro de grupos transformados:** el hit-testing, los tiradores y el redimensionado trabajan en el marco local del objeto. Escalar un rectángulo rotado 30° desde el tirador de la esquina deja fija la esquina opuesta, en coordenadas de página. → tests en Task 3 y Task 4.

---

## File Structure

```
packages/core/src/edit/
  hit.ts                 hitTest, nodesInBox, isSelectable
  transform.ts           selectionBox, moveCommands, resizeCommands, rotateCommands, Handle
  structure.ts           duplicateCommands, deleteCommands, orderCommands, cloneWithNewIds
packages/server/src/
  paths.ts               canonicalPath (realpath)
  protocol.ts            + ops state, commands; close.discard
  session.ts             + version, state, commands
  workspace.ts           + eventos (onEvent), source por operación, canonicalPath
  hub.ts                 suscripciones en vez de reenvío; /api/fs/list, /api/doc/asset, /api/doc/reference
  cli.ts                 editorDir por defecto = packages/editor/dist
packages/editor/
  package.json, tsconfig.json, vite.config.ts, vitest.config.ts, playwright.config.ts, index.html
  src/
    main.tsx, App.tsx, theme.css, fonts/ (Inter woff2 + OFL)
    net/hub-client.ts      HubClient (WebSocket, request, subscribe, reconexión)
    net/api.ts             listDir, fetchAsset, fetchReference
    doc/doc-store.ts       DocStore (estado del documento abierto, vista previa, errores)
    doc/assets.ts          AssetCache (imágenes, fuentes, rasters de referencia)
    view/viewport.ts       Viewport (zoom/pan, mm ↔ pantalla)
    view/draw.ts           drawScene, drawOverlay, drawRulers
    edit/selection.ts      Selection
    tools/types.ts         Tool, ToolContext
    tools/select.ts, tools/shape.ts, tools/hand.ts, tools/zoom.ts
    actions/registry.ts    Action, ActionRegistry, keymap
    actions/*.ts           acciones por menú
    ui/MenuBar.tsx, ContextBar.tsx, Toolbar.tsx, CanvasView.tsx, PropertiesPanel.tsx,
       LayersPanel.tsx, StatusBar.tsx, Toasts.tsx, dialogs/*.tsx, fields.ts
  test/…, e2e/editor.e2e.ts
```

---

### Task 1: Servidor — rutas canónicas, versión del documento, operaciones `state` y `commands`, `close` con descarte

**Files:**
- Create: `packages/server/src/paths.ts`
- Modify: `packages/server/src/protocol.ts`, `packages/server/src/session.ts`, `packages/server/src/workspace.ts`, `packages/server/src/index.ts`
- Test: `packages/server/test/session.test.ts`, `packages/server/test/workspace.test.ts`

**Interfaces:**
- Consumes: `validateCommand`, `History`, `findNode`, `DocumentSession.edit` (privado, ya incrusta fuentes).
- Produces:
  - `canonicalPath(p: string): Promise<string>`: `realpath(p)` si existe; si no, `realpath(dirname(p))` + `basename(p)`; si tampoco, `p`. Se exporta desde `@vector/server`.
  - Operación `state` (`op("state", {})`) → `StateResult = { path: string; document: VectorDocument; version: number; dirty: boolean; canUndo: boolean; canRedo: boolean }`.
  - Operación `commands` (`op("commands", { commands: z.array(z.unknown()).min(1), label: z.string().min(1).max(80) })`) → `EditResult & { version: number }`. Cada comando pasa por `validateCommand`; todos van en un solo `batch` con `label`; las fuentes de los textos que crea o modifica se incrustan en el mismo batch (como `createNode`/`updateNode`).
  - `close` suma `discard: z.boolean().optional()`: con `true` mueve `<ruta>.autosave` a `.discarded` después de cerrar.
  - `DocumentSession.version: number`: empieza en 0 y sube en cada cambio del documento (edición, deshacer, rehacer, `embedFonts`).
  - `Workspace.handle(op, ctx?: { source?: "mcp" | "editor" })`. Antes de bloquear, canonicaliza `path`, `templatePath` y `saveAs` con `canonicalPath`.
  - `Workspace.onEvent(fn: (e: WorkspaceEvent) => void): () => void` con
    `WorkspaceEvent = { type: "changed"; path; version; dirty; op: OperationName; label?: string; source?: "mcp" | "editor" } | { type: "moved"; from; to } | { type: "closed"; path }`.
    `changed` sale después de toda operación que cambió `version` o `dirty` (incluido `save`, que deja `dirty: false`); `moved` sale después de un `saveAs` exitoso; `closed` sale después de `close`.
  - `Workspace.openedBy(path): "mcp" | "editor" | undefined` (el `source` del primer `open`/`create`/`newFromTemplate`).

- [ ] **Step 1: Tests que fallan.**
  - `canonicalPath`: un symlink a un `.vct` y la ruta real dan lo mismo; un archivo que no existe dentro de un directorio con symlink da la ruta real del directorio + el nombre.
  - Abrir por el symlink y por la ruta real deja **una sola** sesión (`openPaths()` de largo 1).
  - `state` de un documento recién creado → `version: 0`, `dirty: false`, `canUndo: false`; después de un `commands` con un `createNode` de rect → `version: 1`, `dirty: true`, `canUndo: true`.
  - `commands` con dos comandos (crear rect + `updateNode` de su `opacity`) → **un** `undo` vuelve al documento anterior.
  - `commands` con un comando mal formado (`{type:"updateNode"}`) → `INVALID_COMMAND`; `version` no cambia; no hay entrada nueva de historial.
  - `commands` con `label` vacío o de 81 caracteres → `INVALID_OPERATION`.
  - `onEvent`: `commands` con `source: "editor"` → un `changed` con `op: "commands"`, `label`, `source: "editor"` y la versión nueva; `save` → `changed` con `dirty: false`; `saveAs` → `moved`; `close` → `closed`; `summary` → ningún evento.
  - `close` con `discard: true` sobre un documento con cambios → no queda `<ruta>.autosave` y sí `<ruta>.autosave.discarded`; un `open` posterior abre sin `RECOVERY_AVAILABLE`.
  - `openedBy` devuelve el `source` del `open`.
- [ ] **Step 2:** `pnpm --filter @vector/server exec vitest run test/session.test.ts test/workspace.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces. `version` se lleva en `DocumentSession` (sube en `edit`, `undo`, `redo` y `embedFontsUnlocked`). Los eventos los emite `Workspace` dentro del lock, después de escribir el autosave.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): canonical paths, document version, state/commands ops, workspace events`

---

### Task 2: Hub — suscripciones en vez de reenvío al editor

**Files:**
- Modify: `packages/server/src/hub.ts` (protocolo y docblock), `packages/mcp/src/backend.ts` y `packages/mcp/src/tools.ts` (textos que hablan de la autoridad del editor y de `EDITOR_UNAVAILABLE`)
- Test: `packages/server/test/hub.test.ts` (los tests de reenvío, registro, `conflict`, `busy` y timeout del editor se borran; se suman los de abajo), `packages/mcp/test/*.test.ts` si algún texto cambia

**Interfaces:**
- Consumes: `Workspace.handle(op, ctx)`, `Workspace.onEvent`, `canonicalPath` (Task 1).
- Produces: el protocolo nuevo, documentado en el docblock de `hub.ts`:
  - client → hub: `{type:"hello", role:"editor"|"mcp"}` (igual que antes, incluida la regla de que un `request` sin `hello` es `mcp`).
  - client → hub: `{type:"request", id, operation}` → `{type:"response", id, ok, result | error}`. **Editores y MCP por igual**; todo se ejecuta en el `Workspace` con `source` = el rol del cliente.
  - client → hub: `{type:"subscribe", path}` → `{type:"subscribed", path: <canónica>}` o `{type:"error", path, code:"INVALID_PATH"}`; `{type:"unsubscribe", path}` (sin respuesta).
  - hub → suscriptores de la ruta: `{type:"event", event: WorkspaceEvent}`. Ante `moved`, el hub pasa las suscripciones de `from` a `to` antes de reenviar el evento.
  - Se borran `opened`, `closed`, `registered`, `conflict`, el reenvío `hub → editor request`, el timeout del editor y `EDITOR_UNAVAILABLE` (el código queda en `VectorErrorCode` por compatibilidad, pero nadie lo emite).

- [ ] **Step 1: Tests que fallan** (servidor real en el puerto 0, dos clientes `ws`):
  - Un editor suscripto a una ruta recibe `event` `changed` con `source: "mcp"` cuando el MCP hace `createNode` en esa ruta; un cliente suscripto a otra ruta no recibe nada.
  - Un editor manda `request` `commands` y recibe la respuesta; el evento le llega con `source: "editor"`.
  - `subscribe` por un symlink → `subscribed` con la ruta real, y los eventos llegan.
  - `saveAs` hecho por el MCP → el suscriptor recibe `moved` y después sigue recibiendo los eventos de la ruta nueva.
  - Un mensaje `opened` → `error` `INVALID_OPERATION` (ya no existe).
  - Al cerrarse el socket del editor no se cierra ningún documento del `Workspace` (`openPaths()` igual).
- [ ] **Step 2:** `pnpm --filter @vector/server exec vitest run test/hub.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** `hub.ts` queda con: clientes y roles, suscripciones `Map<string, Set<WebSocket>>`, `onRequest` → `workspace.handle(op, {source})`, y el reenvío de eventos. En el MCP, el texto de `HubBackend` y las pistas de error ya no culpan al editor.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(server): hub routes every client to the workspace and broadcasts document events`

---

### Task 3: Core — hit-testing y selección por recuadro

**Files:**
- Create: `packages/core/src/edit/hit.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/edit-hit.test.ts`

**Interfaces:**
- Consumes: `nodeToSubpaths`, `transformSubpaths`, `nodeWorldMatrix`, `nodeBounds`, `walkNodes`, `Box`, `Point`.
- Produces:
  - `isSelectable(doc: VectorDocument, id: string): boolean`: falso si el nodo o un ancestro (grupo o capa) está oculto o bloqueado, o si es de tipo `reference` bloqueado.
  - `hitTest(doc: VectorDocument, p: Point, tolerance: number, measureText?: (n: TextNode) => Box): string | null`: devuelve el id **de primer nivel dentro de su capa** (un clic en un hijo de un grupo selecciona el grupo) del objeto seleccionable más arriba en el orden de dibujo. Un relleno se toca por dentro (regla nonzero sobre el contorno aplanado); un trazo, o un objeto sin relleno, a una distancia ≤ `tolerance + width/2` del contorno; un texto, por su caja; un grupo con recorte, solo dentro de la máscara.
  - `nodesInBox(doc: VectorDocument, box: Box, measureText?): string[]`: ids de primer nivel seleccionables cuyos bounds quedan **enteros** dentro de `box`, en orden de documento.
  - Las curvas se aplanan con 16 segmentos por Bézier.

- [ ] **Step 1: Tests que fallan.**
  - Rect 10×10 en (0,0) con relleno: `hitTest` en (5,5) → su id; en (12,5) con tolerancia 1 → `null`.
  - El mismo rect sin relleno, con trazo de 1 mm: (5,5) → `null`; (10.4,5) con tolerancia 0 → su id.
  - Dos rects superpuestos → gana el que está después en la capa.
  - Rect rotado 45° alrededor de su origen: el punto (0, 7) (dentro del rombo) lo toca y el (7, 1) no.
  - Un rect dentro de un grupo trasladado (20,0): `hitTest` en (25,5) → el id **del grupo**.
  - Una elipse 10×10: (5,5) la toca y (0.5,0.5) no (está fuera de la curva).
  - Capa bloqueada, nodo bloqueado, nodo oculto y `reference` bloqueado → nunca se tocan ni aparecen en `nodesInBox`; `isSelectable` es falso para los cuatro.
  - `nodesInBox` con una caja que contiene un rect entero y la mitad de otro → solo el primero.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/edit-hit.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm --filter @vector/core test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): hit testing and box selection`

---

### Task 4: Core — mover, escalar, rotar, duplicar, eliminar y ordenar como comandos

**Files:**
- Create: `packages/core/src/edit/transform.ts`, `packages/core/src/edit/structure.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/edit-transform.test.ts`, `packages/core/test/edit-structure.test.ts`

**Interfaces:**
- Consumes: `fromTransform`, `invert`, `applyToPoint`, `nodeWorldMatrix`, `nodeBounds`, `findNode`, `newId`, `isSelectable` (Task 3).
- Produces:
  - `type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w"`.
  - `selectionBox(doc, ids: string[], measureText?): { box: Box; rotation: number } | null`. Con un solo objeto: su caja **local** (sin rotar) con el ángulo del objeto, para dibujar los tiradores girados. Con varios: la unión de bounds con `rotation: 0`.
  - `moveCommands(doc, ids, dx: number, dy: number): Command[]`: `updateNode` de `transform.x/y` por id; `dx/dy` en mm de página, pasados al marco del padre.
  - `resizeCommands(doc, ids, handle: Handle, from: Point, to: Point, opts: { keepRatio?: boolean; fromCenter?: boolean }): Command[]`. Con un solo objeto: `rect`/`ellipse`/`image`/`reference` cambian `width`/`height`; `line` mueve sus puntos; `group`/`path`/`text` cambian `scaleX`/`scaleY`. Siempre se ajusta `transform.x/y` para que quede fijo el tirador opuesto (o el centro con `fromCenter`). Con varios objetos: cada uno escala su posición y su tamaño respecto de la caja común. Un tamaño que cruzaría por cero se lleva a 0 (sin espejar en 3a).
  - `rotateCommands(doc, ids, center: Point, degrees: number): Command[]`: suma `degrees` a `transform.rotation` (normalizada a (−180, 180]) y gira `transform.x/y` alrededor de `center`, porque la rotación del modelo es alrededor del origen del objeto.
  - `cloneWithNewIds(node: SceneNode): SceneNode` (ids nuevos en profundidad).
  - `duplicateCommands(doc, ids): { commands: Command[]; newIds: string[] }`: cada copia se inserta justo arriba de su original, desplazada 5 mm a la derecha y 5 mm abajo.
  - `deleteCommands(doc, ids): Command[]`: ignora los que no son `isSelectable`.
  - `orderCommands(doc, ids, where: "forward" | "backward" | "front" | "back"): Command[]` (`moveNode` dentro del mismo padre; no cruza capas).

- [ ] **Step 1: Tests que fallan.**
  - `moveCommands` de un rect en un grupo trasladado y rotado 90° con `dx=10, dy=0` → el rect queda 10 mm a la derecha **en coordenadas de página** (comparar `nodeBounds`).
  - `resizeCommands` de un rect 10×10 en (0,0), tirador `se` de (10,10) a (20,15) → 20×15 en (0,0). Con `keepRatio` → 20×20. Con `fromCenter` → 30×20 con el centro en (5,5).
  - Rect 20×10 rotado 30°: `resizeCommands` con el tirador `se` → la esquina `nw` queda en el mismo punto de página (error < 1e-9).
  - Tirador `w` arrastrado más allá del borde derecho → `width: 0`.
  - `line` (0,0)-(10,0), tirador `e` a (20,0) → puntos (0,0)-(20,0).
  - `rotateCommands` de un rect 10×10 en (0,0) alrededor de (5,5) con 90° → los bounds siguen siendo (0,0,10,10) y `rotation: 90`; con 270° más → `rotation: 0`.
  - Dos rects, `resizeCommands` de la caja común al doble desde `nw` → los dos duplican tamaño y distancia al origen de la caja.
  - `duplicateCommands` de un grupo con dos hijos → ids todos nuevos, distintos de los originales, en la posición +5/+5; `applyCommand` del batch no falla con `DUPLICATE_ID`.
  - `deleteCommands` con un id bloqueado y uno libre → solo borra el libre.
  - `orderCommands` "front" del primero de tres hermanos → queda último; "forward" del último → sin comandos.
- [ ] **Step 2:** `pnpm --filter @vector/core exec vitest run test/edit-transform.test.ts test/edit-structure.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces. El escalado de un objeto rotado se resuelve en su marco local: se pasan `from`/`to` a coordenadas locales con la inversa de la matriz de mundo; se calcula el tamaño nuevo; el punto fijo se lleva de vuelta a página y se despeja `transform.x/y`.
- [ ] **Step 4:** `pnpm --filter @vector/core test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(core): move, resize, rotate, duplicate, delete and order commands`

---

### Task 5: Editor — paquete, layout del diseño y API HTTP del servidor

**Files:**
- Create: `packages/editor/{package.json,tsconfig.json,vite.config.ts,vitest.config.ts,index.html}`, `src/{main.tsx,App.tsx,theme.css}`, `src/fonts/` (Inter 400/500/600 woff2 + `OFL.txt`), `src/ui/{MenuBar,ContextBar,Toolbar,PropertiesPanel,LayersPanel,StatusBar}.tsx` (estáticos en esta tarea), `src/actions/registry.ts`, `src/net/api.ts`
- Modify: `packages/server/src/hub.ts` (rutas `/api`), `packages/server/src/cli.ts` (editorDir por defecto), `package.json` raíz (scripts)
- Test: `packages/editor/test/app-shell.test.tsx`, `packages/editor/test/registry.test.ts`, `packages/server/test/hub-api.test.ts`

**Interfaces:**
- Consumes: el diseño (layout, medidas y colores de Global Constraints), `Workspace.isOpen/openedBy`, `DocumentSession.file` (bytes de assets), `rasterizePdfPage`.
- Produces:
  - `@vector/editor` (`"type":"module"`, scripts `dev` = `vite build --watch`, `build` = `vite build`, `test` = `vitest run`, `typecheck` = `tsc --noEmit`). La salida va a `packages/editor/dist`. En la raíz: `"editor:build": "pnpm --filter @vector/editor build"`.
  - `vector serve` sin `--editor-dir` usa `packages/editor/dist` (resuelto desde la URL de `cli.ts`) si existe; si no, la página de reemplazo de siempre.
  - HTTP (solo `GET`, mismo chequeo de `Host`; errores `{code, detail}` en JSON con 400/404):
    - `/api/fs/list?dir=<abs>` → `{ dir, parent: string | null, entries: { name; kind: "dir" | "vct"; mtimeMs; size; openedBy?: "mcp" | "editor" }[] }`. Solo carpetas y archivos `.vct` (sin distinguir mayúsculas), sin ocultos (los que empiezan con `.`), carpetas primero y orden alfabético. Sin `dir` → la carpeta personal. Una carpeta ilegible → 400 `FILE_NOT_FOUND` con el detalle.
    - `/api/doc/asset?path=<vct>&id=<asset>` → los bytes con el `mime` del asset. Solo para documentos abiertos en el Workspace; si no, 404 `NOT_OPEN`.
    - `/api/doc/reference?path=<vct>&asset=<id>&page=<n>&dpi=<n>` → PNG de `rasterizePdfPage` (`dpi` entre 36 y 300; por defecto 150).
  - `Workspace.assetBytes(path: string, id: string): Promise<{ bytes: Uint8Array; mime: string } | undefined>` (dentro del lock de la ruta; `undefined` si no está abierto o no existe el asset), que usan las dos rutas `/api/doc/…`.
  - `src/net/api.ts`: `listDir(dir?: string)`, `fetchAsset(path, id): Promise<Uint8Array>`, `fetchReference(path, asset, page, dpi): Promise<Blob>`; los errores se tiran como `ApiError { code; detail? }`.
  - `src/actions/registry.ts`:
    `type Action = { id: string; label: string; menu: "archivo" | "editar" | "ver" | "objeto" | "configuracion" | "ayuda"; shortcut?: string; plan3b?: boolean; enabled(s: EditorState): boolean; checked?(s: EditorState): boolean; run(ctx: ActionContext): void | Promise<void> }`.
    `class ActionRegistry { register(a: Action): void; list(menu): Action[]; byShortcut(e: KeyboardEvent): Action | undefined }`.
    Formato de `shortcut`: `"Ctrl+Shift+Z"`, `"Supr"`, `"F7"`, `"V"`. Las acciones con `plan3b: true` aparecen deshabilitadas con la etiqueta "3b".
  - `App` con la grilla del diseño: barra de menús, barra de contexto, herramientas, área del lienzo, panel derecho con pestañas Propiedades y Variables (Variables deshabilitada, "3b"), barra de estado.

- [ ] **Step 1: Tests que fallan.**
  - `app-shell` (jsdom): se ven los seis menús (Archivo, Editar, Ver, Objeto, Configuración, Ayuda), las herramientas con su letra y las pestañas Propiedades y Variables; la pestaña Variables está deshabilitada.
  - `registry`: `byShortcut` reconoce `Ctrl+Shift+Z` y no `Ctrl+Z` para el mismo evento; una letra sola no se dispara si el foco está en un `<input>`.
  - `hub-api`: `/api/fs/list` de una carpeta temporal con `a.vct`, `B.VCT`, `notas.txt`, `.oculta.vct` y una carpeta `sub` → `sub`, `a.vct`, `B.VCT` en ese orden. Un documento abierto por el MCP sale con `openedBy: "mcp"`. `/api/doc/asset` de un documento con una imagen importada devuelve sus bytes y `content-type: image/png`. El mismo pedido con un documento cerrado → 404 `NOT_OPEN`. Un pedido con `Host: evil.com` → 403.
- [ ] **Step 2:** `pnpm --filter @vector/editor test` y `pnpm --filter @vector/server exec vitest run test/hub-api.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** Los paneles de esta tarea muestran el contenido de ejemplo del diseño. Las tareas 7 a 12 los conectan al documento.
- [ ] **Step 4:** `pnpm editor:build` genera `packages/editor/dist/index.html`. Después `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): package, design layout, action registry; server /api for files, assets and references`

---

### Task 6: Editor — conexión con el hub y estado del documento

**Files:**
- Create: `packages/editor/src/net/hub-client.ts`, `src/doc/doc-store.ts`, `src/ui/Toasts.tsx`
- Modify: `src/App.tsx`, `src/ui/StatusBar.tsx`
- Test: `packages/editor/test/hub-client.test.ts`, `test/doc-store.test.ts` (entorno `node` con el servidor real en el puerto 0 y el `WebSocket` global de Node)

**Interfaces:**
- Consumes: el protocolo de Task 2; las operaciones `state`, `commands`, `undo`, `redo`, `open`, `create`, `newFromTemplate`, `save` y `close`.
- Produces:
  - `class HubClient { constructor(url: string, opts?: { minDelayMs?: number; maxDelayMs?: number }); status: "connecting" | "open" | "closed"; request<T>(op: object): Promise<T>; subscribe(path: string): Promise<string>; unsubscribe(path): void; onEvent(fn): () => void; onStatus(fn): () => void; close(): void }`. Se presenta con `hello` `editor`. Si se cae, reintenta con espera de 500 ms que se duplica hasta 5000 ms y, al volver, renueva las suscripciones. Los pedidos pendientes al caerse fallan con `HubError("HUB_UNAVAILABLE")` y **nunca se reenvían**. `HubError { code; detail? }` lleva el `code` del servidor.
  - `class DocStore` (patrón `subscribe`/`getSnapshot` para `useSyncExternalStore`):
    `snapshot: { path: string | null; document: VectorDocument | null; version: number; dirty: boolean; canUndo: boolean; canRedo: boolean; preview: Command[] | null; connection: HubClient["status"]; pendingRecovery: string | null }`.
    Métodos: `open(path, recover?)`, `create(args)`, `fromTemplate(templatePath, path, name?)`, `save(opts?: { saveAs?: string; force?: boolean; overwrite?: boolean })`, `close(discard?: boolean)`, `exec(commands: Command[], label: string): Promise<void>`, `setPreview(commands: Command[] | null)`, `undo()`, `redo()`, `refresh()`.
    `exec` manda `commands`. Si falla, borra la vista previa, deja el documento como está y tira el error. `get displayDocument(): VectorDocument | null` = el documento con la vista previa aplicada por `applyCommand`; si aplicarla tira un error, la vista previa se descarta y se emite `onPreviewInvalid(fn)`.
    Al recibir `changed` con una versión mayor que la conocida, hace `refresh()` (`state`). Al recibir `moved`, cambia `path`. Al recibir `closed` de su ruta, cierra el documento en el editor con el aviso "Se cerró el documento". Si `refresh` o `open` dan `RECOVERY_AVAILABLE`, completa `pendingRecovery` con la ruta.
    `onNotice(fn: (n: Notice) => void)` con `Notice = { kind: "ai-edit"; label: string; op: string } | { kind: "saved"; path; bytes } | { kind: "error"; code; detail? } | { kind: "autosave-failed"; detail } | { kind: "closed"; path }`. Un `ai-edit` sale por cada `changed` con `source: "mcp"`.
  - `Toasts` muestra los avisos como en el diseño (arriba a la derecha del lienzo; `ai-edit` con botón Deshacer que llama `undo()`; la píldora de la barra superior muestra el último). La barra de estado muestra la conexión (`Servidor 127.0.0.1:<puerto>` en verde, o "Sin conexión · reintentando" en rojo) y la hora del último cambio autoguardado.

- [ ] **Step 1: Tests que fallan.**
  - `DocStore.create` y después `exec([createNode rect], "Rectángulo")` → `snapshot.document` tiene el rect, `version: 1`, `dirty: true`.
  - Un cliente MCP (`ws`) hace `createNode` en la misma ruta → el `DocStore` se actualiza solo y emite `ai-edit`.
  - `setPreview([updateNode x=50])` → `displayDocument` tiene el rect en x=50 y `document` lo sigue teniendo donde estaba; `exec` de esos comandos deja `preview: null` y el documento nuevo.
  - **(Review Focus 1)** Con un pedido en vuelo se cierra el servidor → el pedido falla con `HUB_UNAVAILABLE` y `connection` pasa a `"closed"`. Se arranca otro servidor en el mismo puerto → `connection` vuelve a `"open"`, se renueva la suscripción y `refresh` deja `pendingRecovery` con la ruta (hay autosave). El comando que falló no aparece aplicado dos veces.
  - `save()` sobre un archivo que otro proceso reescribió → tira `FILE_CHANGED`; con `force: true` guarda.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/hub-client.test.ts test/doc-store.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces. La URL del hub se arma con `location.host` (`ws://<host>/hub`).
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): hub client with reconnection and document store`

---

### Task 7: Editor — lienzo: render, zoom/pan, reglas

**Files:**
- Create: `packages/editor/src/view/viewport.ts`, `src/view/draw.ts`, `src/doc/assets.ts`, `src/ui/CanvasView.tsx`, `src/tools/{types,hand,zoom}.ts`, `src/actions/view.ts`
- Modify: `src/ui/StatusBar.tsx`, `src/ui/Toolbar.tsx`
- Test: `packages/editor/test/viewport.test.ts`, `test/assets.test.ts`

**Interfaces:**
- Consumes: `renderToContext`, `resolveDocument`, `FontLibrary`, `fetchAsset`, `fetchReference`, `DocStore.displayDocument`.
- Produces:
  - `class Viewport { zoom: number /* 1 = 100 % */; panX: number; panY: number /* px de pantalla del origen de la página */; pxPerMm(): number /* zoom · 96/25,4 */; toScreen(p: Point): Point; toPage(p: Point): Point; zoomAt(screen: Point, factor: number): void /* deja fijo el punto */; fit(page: {width; height}, view: {width; height}, margin = 40): void; setZoom(z: number, center: Point): void }`. El zoom se limita a [0,02, 64].
  - `class AssetCache { constructor(path: string); sync(doc: VectorDocument): Promise<void>; images: Map<string, ImageBitmap>; references: Map<string, ImageBitmap>; fonts: FontLibrary; onChange(fn) }`: baja solo los assets que no tiene; las fuentes van a `FontLibrary.add`; las referencias visibles se piden a `dpi = clamp(round(150 · zoom), 36, 300)` y se vuelven a pedir si el zoom cambia más de ×2.
  - `drawScene(ctx, doc, viewport, assets)`: fondo `#141518`, sombra de la página, página blanca y `renderToContext` (con `includeReferences: true`) bajo la transformación del viewport.
  - `drawRulers(ctx, viewport, orientation)`: marcas cada 1, 5 y 10 mm, con números cuyo paso se elige entre 1, 2, 5, 10, 20, 50 y 100 mm para que queden a ≥ 50 px. Muestra la posición del cursor.
  - `interface Tool { id: "select" | "rect" | "ellipse" | "line" | "hand" | "zoom"; cursor: string; onPointerDown(e: ToolPointer, ctx: ToolContext): void; onPointerMove(...); onPointerUp(...); onKey?(e: KeyboardEvent, ctx): boolean }` con `ToolPointer = { page: Point; screen: Point; shift; alt; ctrl; button }` y `ToolContext = { store: DocStore; viewport: Viewport; selection: Selection; setOverlay(o: Overlay | null): void; measureText }`.
  - Herramientas Mano (H, o espacio sostenido mientras otra está activa) y Zoom (Z: clic acerca ×2, Alt+clic aleja, arrastre hace zoom al recuadro). La rueda desplaza, Shift+rueda desplaza en horizontal y Ctrl+rueda hace zoom en el cursor.
  - Acciones de Ver: Acercar, Alejar, Ajustar página, Tamaño real, Reglas (marcada), Panel lateral (marcada). Al abrir un documento se ajusta la página.
  - El canvas usa `devicePixelRatio`. Se redibuja en `requestAnimationFrame` solo cuando algo cambió.

- [ ] **Step 1: Tests que fallan.**
  - `toPage(toScreen(p))` devuelve `p` para varios zoom/pan.
  - `zoomAt` deja fijo el punto de página bajo el cursor.
  - **(Review Focus 5, límites)** `zoomAt` más allá de 64 o por debajo de 0,02 se recorta.
  - `fit` de una página 297×210 en una vista 1000×800 con margen 40 → `zoom` tal que el ancho ocupa 920 px, centrada.
  - A zoom 1, `pxPerMm()` = 3,7795… (96/25,4).
  - `AssetCache.sync` con un documento con una imagen y una fuente llama a `fetchAsset` una vez por asset; un segundo `sync` con el mismo documento no llama a nada.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/viewport.test.ts test/assets.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS. Prueba a mano: `pnpm editor:build && pnpm vector serve`, abrir un `.vct` creado por MCP: se ve igual que `render_preview`.
- [ ] **Step 5: Commit** `feat(editor): canvas rendering, viewport, zoom and pan, rulers`

---

### Task 8: Editor — selección y herramienta Seleccionar

**Files:**
- Create: `packages/editor/src/edit/selection.ts`, `src/tools/select.ts`, `src/actions/edit.ts`
- Modify: `src/view/draw.ts` (`drawOverlay`), `src/ui/ContextBar.tsx`
- Test: `packages/editor/test/select-tool.test.ts`, `test/selection.test.ts`

**Interfaces:**
- Consumes: `hitTest`, `nodesInBox`, `isSelectable`, `selectionBox`, `moveCommands`, `resizeCommands`, `rotateCommands`, `deleteCommands`, `duplicateCommands`, `DocStore.setPreview/exec`.
- Produces:
  - `class Selection { ids: readonly string[]; set(ids): void; toggle(id): void; clear(): void; prune(doc): void /* saca ids que ya no existen o dejaron de ser seleccionables */; onChange(fn) }`.
  - Herramienta Seleccionar (V):
    - Clic sobre un objeto lo selecciona; Shift+clic lo agrega o lo quita; un clic en vacío deselecciona; un arrastre desde vacío dibuja un recuadro de selección (`nodesInBox`; con Shift se suma a la selección).
    - Arrastrar un objeto lo mueve; con Shift, solo en horizontal o vertical (el eje del mayor desplazamiento).
    - Tiradores: 8 cuadrados de 7 px (blancos con borde `#4c8dff`). Arrastrarlos llama a `resizeCommands`; Shift mantiene la proporción y Alt escala desde el centro.
    - Rotación: un círculo 20 px por encima del tirador `n`. Arrastrarlo llama a `rotateCommands` alrededor del centro de la caja; Shift redondea a pasos de 15°.
    - La tolerancia del hit-testing es de 4 px de pantalla, pasada a mm.
    - Mientras se arrastra, se ve la etiqueta de medidas de `#4c8dff` del diseño (`70 × 110 mm`, o el ángulo al rotar).
    - Cada movimiento del puntero llama a `setPreview`; al soltar se llama a `exec` con etiqueta `Mover`, `Escalar` o `Rotar`. Esc durante el arrastre lo cancela (`setPreview(null)`).
  - Acciones de Editar: Deshacer, Rehacer, Duplicar (selecciona las copias), Eliminar, Seleccionar todo (los seleccionables de la capa activa y de todas las capas no bloqueadas), Deseleccionar. Flechas mueven 0,5 mm y Shift+flechas 5 mm (una entrada de historial por pulsación).
  - Barra de contexto (solo lectura en esta tarea; Task 10 la hace editable): tipo y nombre del objeto (`Rectángulo «fondo-frente»`) y X, Y, An, Al y Rot de `selectionBox`. Con varios objetos muestra "N objetos" y la caja común.
  - La capa activa es la del último objeto seleccionado; si no hay selección, la elegida en el panel de capas.

- [ ] **Step 1: Tests que fallan** (con un `DocStore` falso que registra `setPreview`/`exec` y un viewport a zoom 1):
  - Arrastre de un rect de (5,5) a (15,5) → varios `setPreview` y **un** `exec` con etiqueta `Mover` y el rect 10 mm a la derecha.
  - Shift+arrastre de (5,5) a (15,7) → solo se mueve en X.
  - Recuadro que contiene dos rects → los dos quedan seleccionados.
  - Esc a mitad de un arrastre → `setPreview(null)` y ningún `exec`.
  - **(Review Focus 3)** Un clic sobre un rect de una capa bloqueada no selecciona nada; Ctrl+A no lo incluye; Supr con la selección vacía no manda nada.
  - **(Review Focus 2)** Durante un arrastre llega un documento nuevo en el que el rect ya no existe → el arrastre se cancela, `setPreview(null)`, no hay `exec` y se emite un aviso `error` con el texto "El objeto ya no existe".
  - Flecha derecha con un rect seleccionado → un `exec` con el rect en x+0,5.
  - `Selection.prune` saca un id borrado.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/select-tool.test.ts test/selection.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): selection, select tool with move, resize and rotate`

---

### Task 9: Editor — herramientas Rectángulo, Elipse y Línea

**Files:**
- Create: `packages/editor/src/tools/shape.ts`
- Modify: `src/ui/Toolbar.tsx`, `src/App.tsx` (herramienta activa y atajos)
- Test: `packages/editor/test/shape-tool.test.ts`

**Interfaces:**
- Consumes: `createRect`, `createEllipse`, `createLine`, `createLayer`, `ToolContext`, la capa activa (Task 8).
- Produces: `shapeTool(kind: "rect" | "ellipse" | "line"): Tool`.
  - Arrastrar dibuja desde el punto inicial; Shift hace un cuadrado o círculo (en la línea, ángulos de 45°) y Alt dibuja desde el centro.
  - El estilo es el de la fábrica de core en el `colorMode` del documento.
  - El nodo nuevo va al final de la capa activa. Si la capa activa está bloqueada u oculta, va a la primera capa libre; si no hay ninguna, el mismo `exec` crea antes `Capa 1`.
  - Al soltar: `exec` con etiqueta `Rectángulo`, `Elipse` o `Línea`; el objeto nuevo queda seleccionado y la herramienta sigue activa.
  - Un arrastre de menos de 0,5 mm en los dos ejes no crea nada (es un clic).
  - Atajos: M, L y `\`.

- [ ] **Step 1: Tests que fallan.**
  - Arrastre de (10,10) a (40,30) con `rect` → un `createNode` con `width: 30`, `height: 20` y `transform.x/y = 10`.
  - Arrastre hacia arriba a la izquierda, de (40,30) a (10,10) → el mismo rect, sin tamaños negativos.
  - Shift en `ellipse` de (0,0) a (30,20) → 30×30. Alt en `rect` desde (50,50) a (60,55) → 20×10 centrado en (50,50).
  - `line` con Shift de (0,0) a (10,9) → puntos (0,0)-(9.5,9.5) (el punto proyectado sobre la diagonal de 45°).
  - Documento sin capas → el `exec` trae `createLayer` y después `createNode`, en un solo batch.
  - Clic sin arrastre → ningún `exec`.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/shape-tool.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): rectangle, ellipse and line tools`

---

### Task 10: Editor — panel de propiedades

**Files:**
- Create: `packages/editor/src/ui/fields.ts`, `src/ui/ColorField.tsx`
- Modify: `src/ui/PropertiesPanel.tsx`, `src/ui/ContextBar.tsx` (usa `fields.ts`)
- Test: `packages/editor/test/fields.test.ts`, `test/properties-panel.test.tsx`

**Interfaces:**
- Consumes: `DocStore.exec`, `Selection`, `convertColor`, `cmykToRgb`, `rgbToCmyk`.
- Produces:
  - `parseMm(text: string): number | null`: acepta coma o punto, espacios y un sufijo `mm` opcional; rechaza vacío, texto, `NaN`, infinito y valores de valor absoluto mayor que 10000. `formatMm(n)` da `70,00 mm`. `parseDeg` y `formatDeg` hacen lo mismo con `°` y 1 decimal. `parsePercent(text): number | null` acepta de 0 a 100.
  - Secciones del panel (como en el diseño), para la selección:
    - **Radio de esquinas** (solo rects): 4 campos con el botón de vincular, que viene activado si los cuatro son iguales. Cada valor se recorta a `min(width, height) / 2`.
    - **Relleno**: muestra, botón "Sin relleno" y campos según el modo del documento: en CMYK, C, M, Y y K (0–100); en RGB, hex `#rrggbb` más el selector nativo `<input type="color">`.
    - **Trazo**: color (igual que el relleno, con "Sin trazo"), grosor en mm (≥ 0), extremo (Recto/Redondo/Cuadrado = butt/round/square) y unión (Inglete/Redonda/Bisel = miter/round/bevel).
    - **Opacidad**: deslizador de 0 a 100 % más campo. La vista previa se ve mientras se arrastra y se manda un solo `exec` al soltar.
  - Con varios objetos seleccionados, un campo cuyos valores difieren se ve vacío con el texto de ayuda "mixto", y editarlo lo aplica a todos en un solo `exec`.
  - Etiquetas de `exec`: `Radio`, `Relleno`, `Trazo`, `Opacidad`.
  - La barra de contexto se vuelve editable: X/Y con `parseMm` → `moveCommands` (etiqueta `Mover`), An/Al → `resizeCommands` desde `nw` (`Escalar`), Rot con `parseDeg` → `rotateCommands` alrededor del centro (`Rotar`).
  - Sin selección, el panel muestra las propiedades del documento: nombre, tamaño de página en mm y modo de color. El modo de color cambia con `colorModeCommands` después de un aviso de que la conversión es aproximada y se puede deshacer.

- [ ] **Step 1: Tests que fallan.**
  - **(Review Focus 4)** `parseMm("12,5") === 12.5`, `parseMm("12.5") === 12.5`, `parseMm("  7 mm") === 7`, `parseMm("abc") === null`, `parseMm("") === null`, `parseMm("1e9") === null` y `parseMm("-3") === -3` (el campo de ancho lo lleva a 0).
  - Panel (jsdom) con un rect 20×10: escribir `8` en el radio vinculado y Enter → un `exec` con `radius: [5,5,5,5]` (recortado a la mitad del lado menor).
  - Escribir `abc` en el ancho y salir del campo → ningún `exec`, el campo vuelve a mostrar `20,00 mm` y queda marcado como inválido.
  - Documento CMYK: escribir M=80 en el relleno → `exec` con `fill: {space:"cmyk", c:0, m:80, y:…, k:…, a:1}`.
  - Dos rects con opacidades distintas → el campo de opacidad dice "mixto"; poner 50 → un solo `exec` con los dos.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/fields.test.ts test/properties-panel.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): properties panel with mm fields, fill, stroke, radius and opacity`

---

### Task 11: Editor — panel de capas y menú Objeto

**Files:**
- Modify: `packages/editor/src/ui/LayersPanel.tsx`
- Create: `src/actions/object.ts`
- Test: `packages/editor/test/layers-panel.test.tsx`, `test/object-actions.test.ts`

**Interfaces:**
- Consumes: `groupCommands`, `ungroupCommands`, `orderCommands`, `createLayer`, `Selection`.
- Produces:
  - Panel de capas (como en el diseño): capas con triángulo para plegar y sus nodos, con sangría por nivel y, a la derecha, el tipo (`rect`, `grupo`, `texto`, `recorte`, `elipse`, `línea`, `imagen`, `referencia`). Los nombres vacíos se muestran como el tipo.
    - Cada fila tiene íconos de visible (ojo) y bloqueado (candado) que mandan `updateNode`/`updateLayer` con las etiquetas `Visibilidad` y `Bloqueo`.
    - Clic selecciona (Shift suma); un objeto bloqueado no se selecciona. La capa clicada pasa a ser la activa.
    - Doble clic renombra (Enter confirma, Esc cancela; etiqueta `Renombrar`).
    - "+ Capa" crea `Capa N` arriba de la activa (`createLayer`).
    - Eliminar una capa pide confirmación si tiene objetos (`deleteLayer` después de borrar sus hijos, en un solo `exec`).
    - La fila seleccionada se pinta `#2f4673`. El orden es de arriba (frente) hacia abajo (fondo).
  - Menú Objeto: Agrupar (Ctrl+G, misma capa), Desagrupar (Ctrl+Shift+G), Traer adelante, Enviar atrás, Al frente y Al fondo, Bloquear y Ocultar (sobre la selección). Las acciones que no aplican quedan deshabilitadas (por ejemplo, Agrupar con objetos de capas distintas o Desagrupar sin un grupo seleccionado).
  - Reordenar arrastrando en el panel queda para 3b.

- [ ] **Step 1: Tests que fallan.**
  - El panel (jsdom) lista las capas en orden inverso al del documento y los hijos de cada una del último al primero.
  - Clic en el ojo de una capa → un `exec` `updateLayer {visible:false}`.
  - Doble clic, escribir "badge-numero" y Enter → `updateNode {name:"badge-numero"}`.
  - Agrupar dos rects de la misma capa → un `exec` con el batch de `groupCommands` y el grupo nuevo seleccionado; con rects de dos capas, Agrupar está deshabilitado.
  - "Al frente" del primer hijo → `moveNode` al último índice.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/layers-panel.test.tsx test/object-actions.test.ts` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): layers panel and object menu`

---

### Task 12: Editor — menú Archivo, diálogos y flujos de archivo

**Files:**
- Create: `packages/editor/src/ui/dialogs/{OpenDialog,SaveAsDialog,NewDialog,RecoveryDialog,FileChangedDialog,FileExistsDialog,UnsavedCloseDialog}.tsx`, `src/actions/file.ts`, `src/actions/help.ts`
- Modify: `src/ui/MenuBar.tsx`, `src/App.tsx`
- Test: `packages/editor/test/file-flows.test.tsx`

**Interfaces:**
- Consumes: `listDir`, `DocStore.open/create/fromTemplate/save/close`, `HubError`, los diálogos del diseño (*Diálogos y avisos*).
- Produces:
  - `MenuBar`: menús desplegables con las acciones del registro, sus atajos a la derecha, separadores como en el diseño y las de `plan3b` deshabilitadas con la etiqueta "3b". Alt+letra abre cada menú, flechas y Enter navegan y Esc cierra.
  - **Abrir… (Ctrl+O)**: diálogo con la ruta editable, botón para subir de carpeta y la lista de `listDir`. Muestra la marca "abierto por Claude" si `openedBy === "mcp"` y "abierto" si es `"editor"`. Doble clic en una carpeta entra; doble clic en un `.vct` (o Abrir) lo abre. La última carpeta se guarda en `localStorage` (`vector.lastDir`).
  - **Abrir reciente**: los últimos 8 documentos abiertos o guardados (`localStorage` `vector.recent`). Si uno ya no existe, se avisa y se saca de la lista.
  - **Nuevo… (Ctrl+N)**: nombre, ancho y alto en mm (por defecto 297 × 210), modo de color (RGB/CMYK, por defecto CMYK), carpeta donde guardarlo (con el mismo navegador que Abrir) y "Desde plantilla" (elige un `.vct` y usa `newFromTemplate`). Crea `<carpeta>/<nombre>.vct`.
  - **Guardar (Ctrl+S)** → `save()`. **Guardar como… (Ctrl+Shift+S)** → diálogo de carpeta y nombre → `save({saveAs})`.
  - Errores del guardado:
    - `FILE_CHANGED` → diálogo *El archivo cambió en disco*: Cancelar, Guardar como… o Sobrescribir (`force: true`).
    - `FILE_EXISTS` → diálogo *Ya existe un archivo con ese nombre*: Elegir otro nombre o Reemplazar (`overwrite: true`).
  - `pendingRecovery` → diálogo *Hay cambios sin guardar*: Recuperar (`open(path, true)`) o Descartar (`open(path, false)`).
  - **Cerrar documento (Ctrl+W)**: si hay cambios, diálogo Guardar / No guardar (`close(true)`) / Cancelar.
  - Al abrir otro documento con cambios sin guardar en el actual, se usa el mismo diálogo antes.
  - Barra superior: nombre del archivo, punto y "sin guardar" en `#f0b35a` si `dirty`, y la carpeta abreviada con `~`. El título de la pestaña es `<nombre> — Vector`, con `•` delante si hay cambios.
  - Sin documento abierto, el lienzo muestra un estado vacío con los botones Nuevo y Abrir y la lista de recientes.
  - **Ayuda**: "Atajos de teclado" (diálogo con la tabla de Global Constraints, armada desde el registro) y "Acerca de Vector" (versión del servidor, sacada de `/health`).
  - Menú Configuración en 3a: solo "Modo de color" (mismo flujo que en el panel); el resto de las entradas del diseño aparecen con la etiqueta "3b".

- [ ] **Step 1: Tests que fallan** (jsdom, con `DocStore` y `listDir` falsos):
  - Ctrl+S con un `save` que tira `FILE_CHANGED` → aparece el diálogo; "Sobrescribir" llama a `save({force:true})`.
  - Guardar como con un nombre que tira `FILE_EXISTS` → "Reemplazar" llama a `save({saveAs, overwrite:true})`.
  - `pendingRecovery` puesto → aparece el diálogo; "Descartar" llama a `open(path, false)`.
  - Ctrl+W con `dirty: true` → diálogo; "No guardar" llama a `close(true)`.
  - Diálogo Abrir: una entrada con `openedBy: "mcp"` muestra "abierto por Claude"; doble clic en una carpeta llama a `listDir` con esa ruta.
  - Nuevo con 0 de ancho → el botón Crear queda deshabilitado y el campo marcado.
- [ ] **Step 2:** `pnpm --filter @vector/editor exec vitest run test/file-flows.test.tsx` → FAIL.
- [ ] **Step 3: Implementar** según Interfaces.
- [ ] **Step 4:** `pnpm test && pnpm typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(editor): file menu, open/new/save dialogs, recovery and conflict flows`

---

### Task 13: Prueba punta a punta, documentación y cierre

**Files:**
- Create: `packages/editor/playwright.config.ts`, `packages/editor/e2e/editor.e2e.ts`
- Modify: `ROADMAP.md`, `docs/superpowers/specs/2026-12-13-vector-mvp-design.md` (sección *Servidor local y puente con el editor*: la autoridad pasa al servidor, con fecha y motivo), `packages/editor/package.json` (script `e2e`)
- Test: `packages/editor/e2e/editor.e2e.ts`

**Interfaces:**
- Consumes: todo lo anterior; `startServer` con `editorDir` = `packages/editor/dist`; un cliente MCP por `ws`.
- Produces: `pnpm --filter @vector/editor e2e` (no entra en `pnpm test`), que corre Chromium del sistema (`executablePath: "/usr/bin/chromium"`) contra un servidor en un puerto libre y una carpeta temporal.

- [ ] **Step 1: Escribir la prueba** (falla mientras falte algo). La prueba:
  1. Construye el editor y arranca el servidor.
  2. Crea un documento CMYK de 297×210 con el diálogo Nuevo.
  3. Dibuja un rectángulo con M y un arrastre.
  4. Lo mueve 10 mm con la herramienta Seleccionar.
  5. Pone M=80 en el relleno.
  6. Guarda con Ctrl+S.

  Después verifica, leyendo el `.vct` con `readVct`, que el rect existe, que está en la posición esperada (±0,01 mm) y que su relleno es `cmyk(0,80,…)`. Además:
  - un cliente MCP hace `createNode` de una elipse y el editor la muestra (aparece en el panel de capas) junto con el aviso "Claude editó";
  - Ctrl+Z en el editor la saca, y el MCP la ve sacada con `summary`.
- [ ] **Step 2:** `pnpm --filter @vector/editor e2e` → PASS. Si falla, corregir en la tarea correspondiente.
- [ ] **Step 3: Documentar.**
  - `ROADMAP.md`: plan 3a terminado, qué entregó, "Cómo usarlo" con `pnpm editor:build && pnpm vector serve` y abrir `http://127.0.0.1:7431`, y los pendientes para 3b. Los pendientes son:
    - lo marcado "3b" en los menús;
    - Preferencias (de la mesa *Menús y configuración* se dejan afuera: otras unidades que no sean mm, idioma inglés, autosave en la carpeta de la app y "pedir confirmación antes de cada edición de Claude", porque contradicen decisiones del diseño o necesitan su propio diseño);
    - reordenar capas arrastrando;
    - el lock entre procesos y el `embedFonts` en el historial.
  - Spec: nota fechada con la decisión de autoridad.
- [ ] **Step 4:** `pnpm test && pnpm typecheck && pnpm --filter @vector/editor e2e` → PASS.
- [ ] **Step 5: Commit** `test(editor): end-to-end editor + MCP flow; docs: roadmap and spec for plan 3a`
