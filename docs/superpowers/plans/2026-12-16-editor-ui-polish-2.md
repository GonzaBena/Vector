# Editor UI polish 2 (`docs/detalles.md`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cerrar los pendientes de `docs/detalles.md` (layout, inputs numéricos, menú Ventana, Alinear, capas, menú Imagen, guías, texto) y dejar `ROADMAP.md` y `detalles.md` alineados con el código.

**Architecture:** El estado de interfaz (paneles visibles, ancho, orden, colapsado) vive en una nueva `LayoutState` del editor, persistida en `localStorage` como las Preferencias de 3c; el menú `Ventana` la lista desde el registro de acciones. Lo que cambia el documento (alinear, guías, nombre/color de capa, tamaño de imagen) son comandos puros en `@vector/core` con deshacer, expuestos por `EditOperation` en el servidor solo cuando el MCP los necesite (aquí: solo guías). Pathfinder (booleanas) queda fuera: requiere operaciones booleanas de trazados, que el roadmap sitúa después del MVP.

**Tech Stack:** TypeScript, React, Vitest + Testing Library, zod, pnpm (nunca npm/yarn).

**Spec:** `docs/detalles.md` (lista de pendientes) y `ROADMAP.md` (sección "Para retomar").

## Global Constraints

- Siempre `pnpm`. Verificación por tarea: `pnpm --filter <paquete> test` y `pnpm typecheck`; al final `pnpm test`, `pnpm typecheck`, `pnpm editor:build` y `pnpm --filter @vector/editor e2e`.
- Textos de UI en español, como el resto del editor.
- Todo cambio de documento es un `Command` con deshacer en `@vector/core`; los componentes no mutan el documento.
- `formatVersion` sigue siendo `1`: los campos nuevos del documento son opcionales y los `.vct` viejos deben abrir sin cambios.
- Preferencias de interfaz en `localStorage` con prefijo `vector.` (igual que Preferencias de 3c).
- Un commit por tarea, con el trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

- Panel redimensionado más pequeño/grande que la ventana, o ventana que se achica después: el ancho se limita a `[200, 480]` y a la mitad del ancho de la ventana.
- Rueda sobre un input numérico sin foco o dentro de un panel con scroll: no debe cambiar valores ni bloquear el scroll del panel.
- Scrub (arrastrar) cancelado con `Esc` o con el puntero fuera de la ventana: restaura el valor original, sin edición a medias en el historial.
- Alinear con un solo objeto seleccionado, con objetos dentro de grupos rotados, o con objetos bloqueados/ocultos: no los mueve ni falla.
- Ocultar todos los paneles desde `Ventana` y recargar: debe poder volver a mostrarlos (el menú sigue accesible).
- Abrir un `.vct` sin `guides` y uno con guías, y guardar/recargar: las guías sobreviven y el viejo no cambia.
- "Tamaño de imagen" con ancho 0, negativo o vacío, o con una imagen enlazada a una variable: rechaza el valor y no rompe el enlace.

---

### Task 1: Alinear docs con el código

**Files:**
- Modify: `ROADMAP.md`, `docs/detalles.md`

- [ ] **Step 1: Verificar a mano qué de `detalles.md` ya está hecho.** Con `pnpm --filter @vector/editor dev` (o `vector serve`), comprobar cada uno: cursor/snap de cierre con la pluma, swatches de la toolbar que siguen la selección, botones sin reborde al hacer clic, `Alt` para zoom-out, overlay rojo `+` del texto, menú contextual propio, reordenar capas arrastrando. El ROADMAP (3c) dice que están; anotar los que fallen.
- [ ] **Step 2: Reescribir `docs/detalles.md`** dejando solo lo pendiente, agrupado por las tareas 2–10 de este plan (borrar lo ya hecho; los que fallaron en el paso 1 pasan a una sección `## Regresiones` arriba).
- [ ] **Step 3: Actualizar `ROADMAP.md`:** agregar una fila "Plan 4 — Pulido de UI 2" apuntando a este plan, y en "Plan 3c — qué entregó" o en una sección nueva "Entre 3c y Plan 4" registrar: herramienta Mesa de trabajo (`artboard`), `resizePage` (core `edit/page.ts`, operación del servidor, herramienta MCP `resize_page`, 23 herramientas MCP en total — contar con `grep -c "tool(" packages/mcp/src/tools.ts` antes de escribir la cifra) y los cambios de la herramienta Texto. Corregir "22 herramientas MCP" en "Plan 2 — qué entregó" aclarando que `resize_page` se sumó después.
- [ ] **Step 4: Commit** `docs: align roadmap and detalles with the code, add plan 4`.

### Task 2: Inputs numéricos: rueda y arrastre

**Files:**
- Modify: `packages/editor/src/ui/Field.tsx` (hoy solo flechas Arriba/Abajo, 159 líneas)
- Create: `packages/editor/src/ui/use-scrub.ts`
- Test: `packages/editor/test/field-wheel-scrub.test.tsx`

**Interfaces:**
- Produces: `useScrub(opts: { enabled: boolean; step: (deltaSteps: number) => void; begin: () => void; end: (committed: boolean) => void })` devuelve props de puntero para la etiqueta del campo (`Field` pasa `label` como zona de arrastre, como Illustrator/Figma).
- Reusa el paso de flechas de `Field` (1; Shift: 10) sin duplicarlo: extraer su cálculo a una función local `stepBy(n: number)`.

- [ ] **Step 1: Tests (fallan).** `wheel steps a focused numeric field`: foco + `wheel` con `deltaY=-100` sube 1 y llama `onCommit` una vez; con `shiftKey` sube 10. `wheel ignores an unfocused field` y `wheel on a non-numeric field does nothing`. `scrub label drag: +8px right = +8 steps (4 with alt held for ×0.1 fine mode)`. `Esc during scrub restores the value and commits nothing`. `pointercancel restores`.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test field-wheel-scrub` → FAIL.
- [ ] **Step 3: Rueda:** en `Field`, listener `wheel` (no pasivo, registrado con `addEventListener` en el `ref` del input) activo solo si el input es `document.activeElement` y el campo es `number`; `preventDefault()` solo en ese caso para no bloquear el scroll del panel cuando no hay foco; delta hacia arriba = +paso.
- [ ] **Step 4: Scrub:** `use-scrub.ts` con `setPointerCapture`, 1 paso por píxel, cursor `ew-resize` en la etiqueta; durante el arrastre se llama `onCommit` en cada paso con el valor acumulado desde el inicio (así un solo deshacer los agrupa si el historial agrupa por `begin/end`; si no lo hace, usar `History.applySilent` y un único commit final en `end(true)` — comprobar en `doc/` cuál de los dos existe y usar ese). `Esc`/`pointercancel` → `end(false)` y se reenvía el valor original.
- [ ] **Step 5: Correr** los tests nuevos y `pnpm --filter @vector/editor test` → PASS. **Step 6: Commit** `feat(editor): wheel and drag-to-scrub on numeric fields`.

### Task 3: Sidebars colapsables y redimensionables

**Files:**
- Create: `packages/editor/src/view/layout-state.ts`, `packages/editor/src/ui/PanelResizer.tsx`
- Modify: `packages/editor/src/App.tsx:131-153` (el `<aside className="side-panel">`), `packages/editor/src/theme.css:712` (`.side-panel`), `packages/editor/src/view/view-state.ts` (hoy tiene `panel: boolean`; migrar a `LayoutState` y dejar `view.togglePanel()` delegando)
- Test: `packages/editor/test/layout-state.test.ts`, `packages/editor/test/side-panel.test.tsx`

**Interfaces:**
- Produces: `class LayoutState { snap: { width: number; collapsed: boolean; sections: SectionId[]; hidden: Set<SectionId> }; setWidth(px: number): void; toggleCollapsed(): void; subscribe(fn): () => void }` con `type SectionId = "propiedades" | "variables" | "capas" | "alinear"` y `clampWidth(px: number, windowWidth: number): number` (límites `[200, 480]` y `≤ windowWidth/2`).
- Tasks 4–6 consumen `sections`/`hidden`.

- [ ] **Step 1: Tests.** `clampWidth(100, 1600) === 200`, `clampWidth(900, 1600) === 480`, `clampWidth(480, 800) === 400`. `LayoutState` persiste y restaura `width`/`collapsed` desde `localStorage` y descarta valores corruptos usando el default (`width: 280`). `PanelResizer`: arrastrar el borde cambia el ancho del `<aside>`; doble clic lo restablece a 280; con `collapsed` el panel no se dibuja y queda un botón-pestaña "Mostrar panel".
- [ ] **Step 2: Correr** → FAIL. **Step 3: Implementar** `LayoutState`, `PanelResizer` (borde izquierdo del `aside`, `role="separator"`, `aria-orientation="vertical"`, flechas ←/→ de 16 px cuando tiene foco) y el atajo existente de `view.panel` (`Tab`/lo que use hoy `togglePanel`) que ahora llama `toggleCollapsed`. **Step 4: Correr** suite del editor → PASS. **Step 5: Commit** `feat(editor): collapsible and resizable side panel`.

### Task 4: Menú `Ventana`

**Files:**
- Modify: `packages/editor/src/actions/registry.ts:56` (`MENUS`: insertar `{ id: "ventana", label: "Ventana", key: "N" }` entre `objeto` y `configuracion`; revisar que `key` no choque con las letras Alt existentes A,E,V,O,C,U), tipo `ActionMenu`, `packages/editor/src/actions/view.ts` (acciones nuevas), `packages/editor/src/App.tsx` (renderizar secciones según `LayoutState.hidden`/`sections`)
- Test: `packages/editor/test/window-menu.test.tsx`

**Interfaces:**
- Consumes: `LayoutState` (Task 3).
- Produces: acciones `ventana.propiedades`, `ventana.variables`, `ventana.capas`, `ventana.alinear` (casilla marcada si visible; el patrón de check ya lo usan `Ver › Reglas`, copiarlo) y `ventana.restablecer` ("Restablecer disposición").

- [ ] **Step 1: Tests.** El menú `Ventana` lista 4 secciones + restablecer; desmarcar `Capas` quita `LayersPanel` del DOM y persiste; `Restablecer` devuelve defaults; con todas las secciones ocultas el menú sigue operable (Review Focus). **Step 2: Correr** → FAIL. **Step 3: Implementar.** Reemplaza las pestañas "Propiedades | Variables" fijas por secciones apilables, cada una con encabezado que colapsa/expande (guardado en `LayoutState`). **Step 4: Correr** → PASS. **Step 5: Commit** `feat(editor): Ventana menu to show and hide panel sections`.

### Task 5: Reordenar secciones y separar Capas de Propiedades

**Files:**
- Modify: `packages/editor/src/App.tsx`, `packages/editor/src/view/layout-state.ts`, `packages/editor/src/theme.css`
- Test: `packages/editor/test/section-order.test.tsx`

**Interfaces:**
- Consumes: `LayoutState.sections` (orden). Produces: `LayoutState.moveSection(id: SectionId, toIndex: number): void` y opción de acoplar `capas` en un segundo panel (`dock: "right" | "left"` por sección, default `"right"`).

- [ ] **Step 1: Tests.** `moveSection("capas", 0)` pone Capas arriba; el orden persiste; arrastrar el encabezado de una sección sobre otra la reordena (drag con `pointer` events, no HTML5 DnD, para que se pruebe en jsdom); `dock: "left"` renderiza la sección en un `<aside>` izquierdo con su propio resizer. **Step 2: Correr** → FAIL. **Step 3: Implementar.** **Step 4: Correr** → PASS. **Step 5: Commit** `feat(editor): reorderable and dockable panel sections`.

### Task 6: Alinear y distribuir

**Files:**
- Create: `packages/core/src/edit/align.ts`, `packages/editor/src/ui/AlignSection.tsx`
- Modify: `packages/core/src/index.ts` (export), `packages/editor/src/App.tsx` (sección `alinear`)
- Test: `packages/core/test/edit-align.test.ts`, `packages/editor/test/align-section.test.tsx`

**Interfaces:**
- Produces (core): `type AlignMode = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom"`, `type DistributeMode = "hspace" | "vspace"`, `type AlignTo = "selection" | "page"`; `alignCommands(doc: VectorDocument, ids: string[], mode: AlignMode, to: AlignTo): Command[]` y `distributeCommands(doc, ids, mode: DistributeMode): Command[]`. Usan `nodeBounds` en coordenadas de página y reutilizan el helper de mover de `edit/transform.ts`; ignoran nodos bloqueados u ocultos (o dentro de capas bloqueadas) y devuelven `[]` si `to === "selection"` y hay menos de 2 objetos, o si `distribute` tiene menos de 3.

- [ ] **Step 1: Tests de core.** Tres rectángulos: `left` alinea sus `x` mínimas a la menor; `right`, `hcenter`, `top`, `vcenter`, `bottom` análogos; `to: "page"` alinea con `0..page.width`; `hspace` deja huecos iguales manteniendo extremos; un objeto dentro de un grupo rotado 90° se mueve en coordenadas de página (comprobar `nodeBounds` después); bloqueados y ocultos no se mueven; 1 objeto con `selection` → `[]`.
- [ ] **Step 2: Correr** `pnpm --filter @vector/core test edit-align` → FAIL. **Step 3: Implementar** `align.ts` + export. **Step 4: Test de UI:** la sección muestra 6 botones de alinear + 2 de distribuir + selector "Alinear a: Selección | Página"; los botones están deshabilitados según la cuenta de selección; un clic ejecuta un único `execEdit` (un solo deshacer). **Step 5: Implementar** `AlignSection.tsx` con `execEdit` de `edit/run-edit`. **Step 6: Correr** `pnpm test` → PASS. **Step 7: Commit** `feat: align and distribute section`.
- **Fuera de alcance, documentar en ROADMAP:** Pathfinder (unir/restar/intersectar) depende de booleanas de trazados.

### Task 7: Capas: renombrar, color de etiqueta y miniatura

**Files:**
- Modify: `packages/core/src/model/schema.ts:188` (`LayerSchema` y nodos: agregar `labelColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional()` a capa y a grupo), `packages/core/src/model/types.ts`, `packages/editor/src/ui/LayersPanel.tsx` (695 líneas; extraer filas a `LayerRow.tsx` antes de agregar lo nuevo), `packages/core/src/commands/` (comando `setLabelColor`, o extender `updateNode`/`updateLayer` si ya admiten parches: comprobar y reusar)
- Create: `packages/editor/src/ui/LayerThumb.tsx`
- Test: `packages/core/test/label-color.test.ts`, `packages/editor/test/layers-rename.test.tsx`, `packages/editor/test/layer-thumb.test.tsx`

**Interfaces:**
- Produces: `labelColor?: string` en `Layer` y `GroupNode`; `LayerThumb({ node, doc, size = 20 })` dibuja una vista reducida con el renderer a canvas de core (`render/canvas.ts`), cacheada por `node` (identidad de objeto inmutable) y redibujada solo si cambia.

- [ ] **Step 1: Tests.** Doble clic en el nombre abre edición en línea; Enter confirma (un comando, deshacible), Esc cancela, nombre vacío se rechaza y conserva el anterior. `labelColor` pasa el schema y un `.vct` sin él sigue válido; un valor `"rojo"` es rechazado. Elegir color desde el menú contextual de la fila (`Color de etiqueta ▸`) tiñe una franja de 3 px de la fila. `LayerThumb` no redibuja cuando el nodo es el mismo objeto; en filas fuera de pantalla no se dibuja (usar `IntersectionObserver`, con el mock del setup de tests).
- [ ] **Step 2: Correr** → FAIL. **Step 3: Implementar** (renombrar también por el menú contextual de capas ya existente, acción `Renombrar`, y F2 con la fila enfocada). **Step 4: Correr** `pnpm test` → PASS. **Step 5: Commit** `feat(editor): rename layers, label colors and thumbnails`.
- Nota: sacar/agregar elementos de un grupo con comodidad ya lo cubre el arrastre de 3c (`reparentCommands`); esta tarea solo agrega el renombrado que faltaba.

### Task 8: Menú `Imagen`: tamaño del lienzo y de la imagen

**Files:**
- Modify: `packages/editor/src/actions/registry.ts:56` (`MENUS`: `imagen` junto a `objeto`, tecla Alt libre, p. ej. `"I"`), `packages/editor/src/actions/object.ts` o archivo nuevo `actions/image.ts`
- Create: `packages/editor/src/ui/dialogs/CanvasSizeDialog.tsx`, `packages/editor/src/ui/dialogs/ImageSizeDialog.tsx`
- Test: `packages/editor/test/image-menu.test.tsx`

**Interfaces:**
- Consumes: `resizePageCommands`/`resizePageAnchorCommands` ya exportados por `@vector/core` (`edit/page.ts`), `PAGE_PRESETS` y `matchingPresetId` de `ui/page-presets.ts`, `PAGE_ANCHORS` para el selector 3×3 de ancla.
- Produces: acciones `imagen.tamano-lienzo` (siempre habilitada con documento abierto) e `imagen.tamano-imagen` (habilitada con exactamente 1 `ImageNode` seleccionado).

- [ ] **Step 1: Tests.** `Tamaño del lienzo…` abre el diálogo con ancho/alto actuales, preset detectado, 9 anclas; Aceptar envía `resizePageAnchorCommands(doc, {width, height}, anchor)` en una sola edición (un deshacer). `Tamaño de imagen…` con la imagen seleccionada muestra su ancho/alto en mm, cadena de proporción activa por defecto; cambiar el ancho recalcula el alto; Aceptar escala el nodo conservando su centro. Valores `0`, negativos o vacíos dejan el botón Aceptar deshabilitado y el diálogo abierto. Una imagen enlazada a una variable conserva su `binding` (Review Focus).
- [ ] **Step 2: Correr** → FAIL. **Step 3: Implementar** los dos diálogos con `Field` numérico y el patrón de diálogos de `ui/dialogs/` (ver `NewDialog.tsx`). **Step 4: Correr** → PASS. **Step 5: Commit** `feat(editor): Imagen menu with canvas size and image size`.

### Task 9: Escalar la caja de texto mientras se escribe

**Files:**
- Modify: `packages/editor/src/tools/text.ts`, `packages/editor/src/view/handles.ts`, `packages/editor/src/ui/TextEditor.tsx`
- Test: `packages/editor/test/text-tool.test.ts` (ampliar)

**Interfaces:**
- Consumes: `frameGeometry`/`handleAt` de `view/handles.ts` y el escalado de texto ya implementado en `core/src/edit/transform.ts`.

- [ ] **Step 1: Tests.** Con un texto en edición, un arrastre sobre un tirador de esquina de su caja escala el texto (misma edición que haría el selector) sin salir de la edición ni perder el cursor; `Shift` conserva proporción; el texto escrito hasta ese momento se confirma antes del escalado (un solo deshacer para el escalado, otro para el texto); clic fuera de caja y tiradores sigue terminando la edición.
- [ ] **Step 2: Correr** → FAIL. **Step 3: Implementar:** al editar, `text.ts` dibuja los tiradores de la caja vía `frameGeometry` y delega el arrastre a la misma ruta de transformación de `select.ts` (extraer función compartida en vez de duplicar). **Step 4: Correr** `pnpm --filter @vector/editor test` → PASS. **Step 5: Commit** `feat(editor): resize the text box with handles while typing`.

### Task 10: Guías editables

**Files:**
- Modify: `packages/core/src/model/schema.ts:222` (`DocumentBaseSchema`: `guides: z.array(GuideLineSchema).optional()`), `packages/core/src/model/types.ts`, `packages/core/src/edit/snap.ts` (incluir guías del documento en `SnapLines`), `packages/server/src/protocol.ts` (operaciones `addGuide`, `moveGuide`, `deleteGuide`), `packages/server/src/session.ts`, `packages/mcp/src/tools.ts` (herramienta `edit_guides`, opcional: solo si hay tiempo; la UI no depende de ella), `packages/editor/src/ui/CanvasView.tsx` (arrastre desde reglas), `packages/editor/src/view/draw.ts` (dibujo)
- Create: `packages/core/src/edit/guides.ts`
- Test: `packages/core/test/edit-guides.test.ts`, `packages/server/test/session.test.ts` (ampliar), `packages/editor/test/guides.test.tsx`

**Interfaces:**
- Produces (core): `type GuideLine = { id: string; axis: "x" | "y"; at: number }` (mm, en página), `addGuideCommand(guide: GuideLine): Command`, `moveGuideCommand(id: string, at: number): Command`, `deleteGuideCommand(id: string): Command`. `Guide` (transitorio de snapping, `{ axis, at }`) sigue existiendo y no se confunde con `GuideLine`.

- [ ] **Step 1: Tests de core.** Add/move/delete con deshacer; `moveGuide` de un id inexistente lanza `CommandError`; un documento sin `guides` valida y se serializa sin la clave; con `guides` ida y vuelta por `.vct` (`vct/`). `snapPoint`/`snapBox` se alinean a una `GuideLine` dentro de la tolerancia.
- [ ] **Step 2: Correr** `pnpm --filter @vector/core test` → FAIL. **Step 3: Implementar** schema, comandos y snap. **Step 4: Server:** test en `session.test.ts` de `addGuide`→`moveGuide`→`deleteGuide` con eventos de cambio; implementar en `protocol.ts`/`session.ts` siguiendo `resizePage`.
- [ ] **Step 5: Tests de editor.** Arrastrar desde la regla horizontal crea una guía `y`; arrastrarla fuera del lienzo o sobre la regla la elimina; doble clic en una guía abre un campo para su posición exacta; las guías se dibujan (color distinto de las guías de snap transitorias) y `Ver › Mostrar guías` / `Ver › Bloquear guías` las oculta/bloquea; las guías no se exportan a PDF/SVG/PNG (test en `export-svg.test.ts`: documento con guías == documento sin guías).
- [ ] **Step 6: Implementar** y correr `pnpm test`. **Step 7: Commit** `feat: editable guides`.

### Task 11: Pasada de estilo de la interfaz

**Files:**
- Modify: `packages/editor/src/theme.css`, `packages/editor/src/ui/PropertiesPanel.tsx`, `Toolbar.tsx`, `ContextBar.tsx`
- Test: capturas manuales (sin tests automáticos de estilo)

- [ ] **Step 1:** Invocar `frontend-design:frontend-design` con el objetivo "panel de propiedades con más estilo, no una columna de botones e inputs" y las restricciones: tema oscuro actual (`--app-bg`, `--accent`), sin tocar comportamiento ni roles ARIA.
- [ ] **Step 2:** Aplicar: tokens de espaciado/tipografía unificados en `:root`, encabezados de sección con chevron (de Task 4), iconos en lugar de texto en los botones de alinear/ordenar, agrupar campos en filas de 2 columnas con etiquetas cortas.
- [ ] **Step 3:** Con el skill `run`, levantar el editor y capturar el panel con y sin selección; revisar contra el estado anterior. **Step 4:** `pnpm test` y `pnpm --filter @vector/editor e2e` siguen en verde. **Step 5: Commit** `style(editor): refreshed panel styling`.

### Task 12: Verificación final y cierre

- [ ] **Step 1:** `pnpm test && pnpm typecheck && pnpm editor:build && pnpm --filter @vector/editor e2e` → todo en verde (si algo falla, corregir antes de seguir).
- [ ] **Step 2:** Añadir al E2E un recorrido corto: ocultar Capas desde `Ventana`, crear una guía, alinear dos rectángulos a la izquierda, cambiar el tamaño del lienzo; guardar y reabrir.
- [ ] **Step 3:** Actualizar `ROADMAP.md` (Plan 4 terminado + pendientes que queden: Pathfinder) y vaciar lo hecho de `docs/detalles.md`. **Step 4: Commit** `docs: close plan 4`.

## Orden y dependencias

1 → 2 (independiente) · 3 → 4 → 5 → 6 → 11 (layout primero) · 7, 8, 9, 10 son independientes entre sí y de 3–6 (7 toca `LayersPanel`, que 5 reubica: hacer 7 después de 5). Recomendado: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12.
