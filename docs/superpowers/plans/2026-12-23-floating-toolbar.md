# Barra flotante de acciones — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Una barra compacta sobre el lienzo, junto a lo seleccionado, con las acciones más usadas de cada tipo de objeto, que se puede mover y fijar.

**Architecture:** `FloatingToolbar` es un componente React montado en `.canvas-stage`, hermano de `CanvasView`. Una función pura decide la posición; otra decide qué ítems van según la selección. Las acciones salen del `ActionRegistry`; la lógica de fuente, relleno y trazo se extrae del panel a módulos que usan los dos.

**Tech Stack:** React 19, TypeScript, Vitest + Testing Library, Playwright, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-23-floating-toolbar-design.md` · Maqueta: <https://claude.ai/artifact/URohambaSaxvTmp5DsE14z>

## Global Constraints

- Siempre `pnpm`, nunca npm/yarn. Sin dependencias nuevas.
- Rutas relativas a `packages/editor/`. Trabajar en la rama `floating-toolbar`, creada desde `main`.
- Textos de UI en español rioplatense, exactos como figuran acá.
- Separación con el objeto: 12 px. Margen con el borde del lienzo: 8 px. Alto de la barra: 36 px; botones: 28 px.
- Pasos: 1 pt (tamaño) y 0,25 mm (grosor). Negrita se ve activa desde el peso 600.
- Colores, menús y tipografía de `src/theme.css`; animaciones solo bajo `prefers-reduced-motion: no-preference`.
- Un cambio hecho desde la barra = un `exec` = un paso de deshacer.
- El panel de Propiedades no cambia cómo se ve ni cómo se comporta; sus tests no se modifican.
- Antes de cada commit: `pnpm --filter @vector/editor typecheck` sin errores.

## Review Focus

- Teclas con el foco en la barra: las flechas mueven entre botones y **no** desplazan el objeto; Espacio aprieta el botón y no activa la Mano (Task 4).
- Objeto rotado o dentro de un grupo rotado: la barra queda debajo de su contorno visible, no de su caja sin rotar (Task 3).
- Claude u otro cliente borra el objeto con la barra o el selector de color abiertos: ambos desaparecen sin error (Tasks 4 y 8).
- Tocar ⋯ con su menú abierto lo cierra; no lo cierra y vuelve a abrir (Task 4).
- Disposición guardada por una versión anterior, o con una posición fija inválida: el editor abre con los valores por defecto de la barra y conserva el resto (Task 2).

## Archivos

| Archivo | Responsabilidad |
|---|---|
| `src/view/floating-bar.ts` (nuevo) | Posición de la barra y cuántos ítems entran. Puro |
| `src/view/layout-state.ts` | Visible y posición fija, guardadas |
| `src/view/view-state.ts` | `gesture`: hay un arrastre en curso en el lienzo |
| `src/ui/dialogs/Dialog.tsx` | Suscripción a "hay un diálogo abierto" |
| `src/edit/node-edits.ts` (nuevo) | Editar los objetos seleccionados, con previsualización |
| `src/edit/replace-image.ts` (nuevo) | `replaceImagePatch`, movido de `ImageSection` |
| `src/edit/style-patches.ts` (nuevo) | Parches de relleno y trazo |
| `src/ui/use-text-fonts.ts` (nuevo) | Familias, variantes y cambios de fuente |
| `src/ui/floating/items.ts` (nuevo) | Qué ítems van según la selección |
| `src/ui/floating/FloatingToolbar.tsx` (nuevo) | La barra: visibilidad, posición, arrastre, teclado, menús |
| `src/ui/floating/TextControls.tsx`, `StyleControls.tsx` (nuevos) | Controles de la etapa 2 |

---

## Etapa 1 — Barra y acciones

### Task 1: Posición de la barra

**Files:**
- Create: `src/view/floating-bar.ts`
- Test: `test/floating-bar.test.ts`

**Interfaces:**
- Produces:
  - `type Size = { width: number; height: number }`
  - `type Placement = { left: number; top: number; side: "below" | "above" | "inside" | "pinned" }`
  - `placeBar(target: Box, bar: Size, stage: Size, pin: Point | null): Placement | null` — px del `canvas-stage`. `null`: la selección está fuera de la vista y la barra no está fijada.
  - `fitCount(widths: readonly number[], moreWidth: number, available: number): number` — cuántos ítems entran desde el primero, reservando `moreWidth` siempre.

- [ ] **Step 1: Escribir los tests que fallan**

```ts
const bar = { width: 300, height: 36 }, stage = { width: 1000, height: 700 };
const at = (x: number, y: number, width = 100, height = 100) => ({ x, y, width, height });

it("va centrada debajo, a 12 px", () =>
  expect(placeBar(at(400, 200), bar, stage, null)).toEqual({ left: 300, top: 312, side: "below" }));
it("pasa arriba si abajo no entra", () =>
  expect(placeBar(at(400, 580), bar, stage, null)).toEqual({ left: 300, top: 532, side: "above" }));
it("queda adentro si no entra en ningún lado", () =>
  expect(placeBar(at(400, 10, 100, 680), bar, stage, null)).toEqual({ left: 300, top: 656, side: "inside" }));
it("no se sale por los costados", () => {
  expect(placeBar(at(0, 200), bar, stage, null)!.left).toBe(8);
  expect(placeBar(at(900, 200), bar, stage, null)!.left).toBe(692);
});
it("fuera de la vista: null, salvo fijada", () => {
  expect(placeBar(at(-300, 200), bar, stage, null)).toBeNull();
  expect(placeBar(at(-300, 200), bar, stage, { x: 50, y: 60 })).toEqual({ left: 50, top: 60, side: "pinned" });
});
it("la posición fija se acomoda al lienzo", () =>
  expect(placeBar(at(400, 200), bar, stage, { x: 5000, y: 5000 })).toEqual({ left: 692, top: 656, side: "pinned" }));
it("fitCount reserva lugar para ⋯", () => {
  expect(fitCount([100, 100, 100], 30, 330)).toBe(3);
  expect(fitCount([100, 100, 100], 30, 329)).toBe(2);
  expect(fitCount([100], 30, 50)).toBe(0);
});
```

- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test floating-bar` → FALLA (el módulo no existe).
- [ ] **Step 3: Implementar** las dos funciones. Si la barra es más ancha que el lienzo, `left` es 8.
- [ ] **Step 4: Correr** → PASA.
- [ ] **Step 5: Commit** `feat(editor): place the floating toolbar next to the selection`

### Task 2: Estado: visible, fijada, arrastre y diálogo abierto

**Files:**
- Modify: `src/view/layout-state.ts` (`LayoutData`, `DEFAULTS`, `sanitize`, `resetSections`, `update`)
- Modify: `src/view/view-state.ts` (junto a `CursorStore`)
- Modify: `src/ui/dialogs/Dialog.tsx:6-12` y sus dos lugares que cambian `modalStack`
- Modify: `src/ui/CanvasView.tsx` (`onMove`, `onUp`, `onCancel`, desmontaje)
- Modify: `src/actions/view.ts` (`registerWindowActions`)
- Test: `test/layout-state.test.ts`, `test/window-menu.test.tsx`, `test/canvas-view.test.tsx`, `test/dialog-open.test.tsx` (nuevo)

**Interfaces:**
- Produces:
  - `LayoutData.floatingBar: { visible: boolean; pin: { x: number; y: number } | null }`, por defecto `{ visible: true, pin: null }`
  - `LayoutState.toggleFloatingBar(): void`, `LayoutState.setFloatingBarPin(pin: Point | null): void`
  - `ViewState.gesture: FlagStore`, con `class FlagStore { subscribe; get(): boolean; set(v: boolean): void }`; avisa solo cuando cambia
  - `useModalOpen(): boolean` en `Dialog.tsx`, sobre `subscribeModal(fn: () => void): () => void`
  - Acción `window.floatingBar`, "Barra flotante", menú `ventana`, con `checked`, antes de `window.reset`

- [ ] **Step 1: Tests que fallan**
  - `layout-state`: `it("la barra flotante se guarda y se recupera")`: tras `toggleFloatingBar()` y `setFloatingBarPin({x:40,y:50})`, un `LayoutState` nuevo sobre el mismo storage tiene `{ visible: false, pin: { x: 40, y: 50 } }`.
  - `layout-state`: `it("una disposición anterior o una posición inválida usa los valores por defecto")`: con `{"mainWidth":400}` y con `{"mainWidth":400,"floatingBar":{"visible":"si","pin":{"x":null,"y":3}}}` guardados, `floatingBar` es `{ visible: true, pin: null }` y `mainWidth` es 400.
  - `layout-state`: `it("restablecer vuelve a mostrar y suelta la barra")` tras `resetSections()`.
  - `window-menu`: Ventana lista "Barra flotante" tildada; un clic la destilda.
  - `dialog-open`: un componente que muestra `useModalOpen()` da `false`; al montar un `<Dialog>` da `true`; al desmontarlo, `false`.
  - `canvas-view`: `it("gesture avisa solo mientras se arrastra")`: apretar y soltar sin mover no avisa; mover 10 px da `true`; soltar da `false`; `pointercancel` también da `false`.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test layout-state window-menu dialog-open canvas-view` → FALLAN los nuevos.
- [ ] **Step 3: Implementar.** En `update()`, sumar `floatingBar` a la comparación `same`. En `CanvasView`, `gesture.set(true)` va donde hoy se detecta que un clic pasó a ser arrastre (distancia ≥ 5 px), para que un clic no haga parpadear la barra.
- [ ] **Step 4: Correr** los mismos y `render-rate` → PASAN.
- [ ] **Step 5: Commit** `feat(editor): state for the floating toolbar`

### Task 3: Contenido según la selección y acciones que faltan

**Files:**
- Create: `src/edit/node-edits.ts` (mover `PatchFor`, `commandsFor`, `edits` y `Edits` desde `PropertiesPanel.tsx`), `src/edit/replace-image.ts` (mover `replaceImagePatch` y `maskedByGroup` desde `ImageSection.tsx`), `src/ui/floating/items.ts`
- Modify: `src/ui/PropertiesPanel.tsx`, `src/ui/ImageSection.tsx` (importan lo movido; `ImageSection` reexporta `replaceImagePatch`), `src/actions/image.ts`, `src/actions/object.ts`
- Test: `test/floating-items.test.ts`, `test/image-menu.test.tsx`, `test/object-actions.test.ts`

**Interfaces:**
- Consumes: nada de tareas anteriores.
- Produces:
  - `nodeEdits(store: DocStore, ids: readonly string[]): Edits` (antes `edits`)
  - Acción `image.replace`, "Reemplazar imagen…", menú `imagen`: abre el mismo `flows.show({ kind: "import", … })` que hoy abre el panel, y el panel pasa a usarla
  - Acción `object.enter`, "Entrar al grupo", sin menú: habilitada con un solo grupo seleccionado; corre `selection.enter(id)`, que ya deja la selección vacía
  - `type BarKind = "image" | "text" | "shape" | "group" | "clip" | "multi" | "other"`
  - `barKind(doc: VectorDocument, ids: readonly string[]): BarKind | null` — `null` sin objetos o si todos están ocultos (ellos o un contenedor)
  - `type BarItem = { id: string; label: string; tip: string; icon: IconName | null; disabled: boolean; run?(): void; menu?: ContextMenuEntry[] }`
  - `barItems(kind: BarKind, registry: ActionRegistry, state: EditorState, ctx: ActionContext, measure: MeasureText): BarItem[]`
  - `moreItems(kind: BarKind, registry, state, ctx, measure): ContextMenuEntry[]`
  - `selectionScreenBox(doc: VectorDocument, ids: readonly string[], viewport: Viewport, measure: MeasureText): Box | null` — caja alineada a la pantalla que envuelve las cuatro esquinas de `selectionBox(...)` pasadas por su `matrix`

Contenido de `barItems` (etiqueta ← acción):

| Tipo | Ítems |
|---|---|
| `image` | Calcar… ← `image.trace` · Quitar fondo… ← `image.removeBackground` · Reemplazar… ← `image.replace` |
| `group` | Desagrupar ← `object.ungroup` · Entrar ← `object.enter` |
| `clip` | Soltar máscara ← `object.releaseClip` · Entrar ← `object.enter` |
| `multi` | Agrupar ← `object.group` · Alinear ▾ · Unir ▾ ← submenú de `object.pathfinder` · Recorte ← `object.clip` |
| `shape` | A trayecto ← `object.toPath` |
| `text`, `other` | ninguno |

`moreItems`: Duplicar, Ordenar ▸ (`orderSubmenu`), Efectos ▸ (`effectsSubmenu`), Bloquear, separador, Eliminar (`danger`). Con varios textos se suman al principio Agrupar y Alinear ▸. Alinear tiene los seis modos y etiquetas de `AlignSection` (exportar su constante `ALIGN`) y aplica `alignCommands(doc, ids, mode, "selection", measure)` con `execGuardedEdit` y la etiqueta del modo.

- [ ] **Step 1: Tests que fallan** en `floating-items.test.ts`
  - `barKind`: imagen → `image`; texto y dos textos → `text`; rect, línea y trazado → `shape`; grupo → `group`; grupo con `clip` → `clip`; dos rects, y rect + texto → `multi`; referencia → `other`; `[]` y un rect oculto → `null`.
  - `barItems("image", …)`: etiquetas `["Calcar…", "Quitar fondo…", "Reemplazar…"]`; `run()` del primero llama `flows.show({ kind: "imageTrace" })`.
  - `barItems("multi", …)` con dos textos en grupos distintos: Agrupar deshabilitado; con una imagen y un rect: Unir deshabilitado.
  - Alinear › "Alinear a la izquierda" sobre dos rects: un solo `exec`, y los dos quedan con la misma X.
  - `moreItems("text", …)` con dos textos empieza por Agrupar y Alinear; con uno, por Duplicar.
  - `selectionScreenBox` de un rect de 40×20 mm rotado 90° con zoom 1: ancho 20·`PX_PER_MM` y alto 40·`PX_PER_MM` (`toBeCloseTo`). Repetir con el rect sin rotar dentro de un grupo rotado 90°: mismo resultado.
  - `object-actions`: `object.enter` deja `selection.scope` en el grupo y está deshabilitada con un rect.
  - `image-menu`: Imagen › "Reemplazar imagen…" abre el diálogo "Reemplazar imagen".
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test floating-items image-menu object-actions` → FALLAN.
- [ ] **Step 3: Implementar.** Ayuda de un ítem: el `title(state)` de su acción o, si no hay, su `label` y atajo.
- [ ] **Step 4: Correr** los mismos y `properties-panel` → PASAN.
- [ ] **Step 5: Commit** `feat(editor): floating toolbar content and shared image and group actions`

### Task 4: La barra en pantalla

**Files:**
- Create: `src/ui/floating/FloatingToolbar.tsx`, `src/ui/floating/icons.tsx`
- Modify: `src/App.tsx` (dentro de `.canvas-stage`, entre `CanvasView` y `Toasts`), `src/ui/ContextMenu.tsx` (prop opcional `label`, por defecto "Menú contextual"), `src/ui/CanvasView.tsx` (`onKeyDown`), `src/theme.css`
- Test: `test/floating-toolbar.test.tsx`

**Interfaces:**
- Consumes: todo lo producido en las Tasks 1 a 3.
- Produces: `FloatingToolbar({ selection, registry, state, ctx, measure, fonts, flows })`. Raíz: `<div class="floating-bar" role="toolbar" aria-label="Acciones del objeto">`; asa: botón "Mover la barra"; menú: botón "Más acciones".

Se dibuja solo si: `layout.floatingBar.visible`, `!useModalOpen()`, `!view.gesture`, `barKind !== null`, `placeBar !== null`, y la herramienta es `select`, o es `text` con `barKind === "text"`.

- [ ] **Step 1: Tests que fallan**, con `<App>` y `FakeDocStore` como en `test/context-menu.test.tsx`
  - Seleccionar una imagen muestra la barra con "Calcar…"; sin selección no hay barra.
  - `it("no queda encima de un diálogo")`: clic en "Calcar…" → existe el diálogo "Calco de imagen" y no existe la barra; al cancelarlo, la barra vuelve.
  - Durante un arrastre no está; al soltar vuelve.
  - Con Nodos, Pluma, Rectángulo, Mano, Zoom y Mesa de trabajo no está. Con Texto y un texto seleccionado, sí.
  - Al borrar el objeto desde el store (`store.exec` de `deleteNode`) con el menú ⋯ abierto, desaparecen la barra y el menú.
  - ⋯ abre su menú; un segundo clic (con su `pointerdown`) lo cierra.
  - Arrastrar el asa 30 px guarda `pin`, y seleccionar otro objeto no mueve la barra; doble clic en el asa deja `pin: null`.
  - Teclado: con el foco en "Calcar…", `ArrowRight` enfoca "Quitar fondo…" y no hay ningún `exec`; Espacio no activa la Mano; Escape saca el foco de la barra. Solo un botón tiene `tabindex="0"`.
  - Aparecer no cambia `document.activeElement`.
  - Con el lienzo a 260 px de ancho, los ítems que no entran están en ⋯, antes de Duplicar y con un separador.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test floating-toolbar` → FALLA.
- [ ] **Step 3: Implementar.**
  - Posición: en `useLayoutEffect` y al avisar `viewport.onChange`, escribir `transform: translate(…)` en el elemento, sin volver a renderizar. Sumar el desplazamiento del lienzo dentro del `canvas-stage` cuando hay reglas (`RULER_SIZE`). Usa `store.displayDocument`. Un `ResizeObserver` sobre la barra y el `canvas-stage` la recalcula.
  - Que `placeBar` dé `null` oculta con `visibility: hidden`, para poder medir y volver sin renderizar.
  - Los `pointerdown`, `wheel` y `contextmenu` de la barra no llegan al lienzo.
  - El `onKeyDown` de `CanvasView` (fase de captura en `window`) ignora los eventos cuyo destino está dentro de `.floating-bar`. La barra hace `preventDefault` de las flechas, Inicio, Fin y Escape que usa.
  - Correr acciones como hoy el menú: `action.run(ctx)`, que ya espera a los `pendingGuards`.
  - `z-index`: por encima del lienzo y por debajo de `.toasts` y `.menu`.
- [ ] **Step 4: Correr** `pnpm --filter @vector/editor test` completo → PASA.
- [ ] **Step 5: Commit** `feat(editor): floating toolbar with the selection's actions`

### Task 5: Prueba punta a punta de la etapa 1

**Files:**
- Modify: `e2e/editor.e2e.ts`

- [ ] **Step 1: Agregar** `test("barra flotante: imagen → Calcar…")`: crear documento, importar un PNG con los ayudantes del segundo test, seleccionarlo. Comprobar con `boundingBox()` que la barra está debajo de la imagen y dentro del lienzo; tocar "Calcar…"; el diálogo se ve y la barra no; cancelar; la barra vuelve. Después desplazar con la rueda y comprobar que la barra se movió lo mismo que la imagen.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor e2e` → PASA.
- [ ] **Step 3: Mirar la barra** en el editor real con una captura por tipo (imagen, grupo, máscara, varios) y compararla con la maqueta. Corregir lo que se vea mal.
- [ ] **Step 4: Commit** `test(editor): floating toolbar end to end`

**Punto de control:** mostrarle la etapa 1 al usuario antes de seguir.

---

## Etapa 2 — Texto y color

### Task 6: Lógica de fuente, relleno y trazo compartida

**Files:**
- Create: `src/ui/use-text-fonts.ts` (desde `TextSection.tsx`: `facesOf`, `closest`, `setFont`, `snap`, `pickFamily`, `handleUploadFont` y la carga de la lista), `src/edit/style-patches.ts` (desde `PropertiesPanel.tsx`: `FILLED`, `STROKED`, `fillPatch`, `strokePatch`)
- Modify: `src/ui/TextSection.tsx`, `src/ui/PropertiesPanel.tsx`
- Test: `test/use-text-fonts.test.tsx`

**Interfaces:**
- Produces:
  - `useTextFonts({ doc, texts, fonts, apply }): TextFonts`, donde `TextFonts = { embedded: string[]; system: string[]; family: string | undefined; weights: number[]; missing: string[]; hasItalic: boolean; hasBold: boolean; bold: boolean | undefined; italic: boolean | undefined; pickFamily(name: string): void; setWeight(w: number): void; setItalic(on: boolean): void; toggleBold(): void; stepSize(delta: number): void; setSize(pt: number): void; upload(file: File): Promise<void> }`
  - `fillPatch(update: ColorUpdate): PatchFor`, `strokePatch(change: (s: Stroke) => Stroke | null): PatchFor`
  - `hasBold`: alguna familia elegida tiene una variante de peso ≥ 600. `bold`/`italic`: `undefined` si es mixto

- [ ] **Step 1: Tests que fallan** (familias de `test/text-section.test.tsx`)
  - `toggleBold` en Noto Sans 400 → 700; de nuevo → 400. En Noto Serif 400 → 600, y `bold` es `true`.
  - Selección mixta (400 y 700): `toggleBold` pone todos en negrita, en un solo `exec`.
  - Familia solo con 400: `hasBold` es `false`.
  - `stepSize(1)` sobre 12 y 20 pt → 13 y 21 en un `exec`; no baja de 1 ni pasa de 1000.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test use-text-fonts` → FALLA.
- [ ] **Step 3: Extraer e implementar.** Un solo cambio nuevo de comportamiento: `toggleBold` y `stepSize`. El resto se mueve tal cual.
- [ ] **Step 4: Correr** `pnpm --filter @vector/editor test use-text-fonts text-section properties-panel gradients-stroke` → PASAN sin editar los tres últimos.
- [ ] **Step 5: Commit** `refactor(editor): share font, fill and stroke edits`

### Task 7: Controles de texto

**Files:**
- Create: `src/ui/floating/TextControls.tsx`, `src/ui/floating/Stepper.tsx`
- Modify: `src/ui/floating/FloatingToolbar.tsx`, `src/theme.css`
- Test: `test/floating-text.test.tsx`

**Interfaces:**
- Consumes: `useTextFonts`, `nodeEdits`.
- Produces: `Stepper({ label, number, value, onCommit, onStep })`: `Field` entre los botones "Reducir {label}" y "Aumentar {label}".

Orden: `FontPicker` · Stepper "tamaño" · N · K · Izquierda/Centro/Derecha. Los controles van antes de ⋯. Si no entran, los últimos pasan a ⋯ como ítems con tilde: alineación, luego K y N. Fuente y tamaño no pasan: quedan siempre.

- [ ] **Step 1: Tests que fallan**
  - Elegir una familia, N, K, Centro y + producen cada uno un `exec` con el mismo comando que el control equivalente del panel.
  - Con una fuente sin negrita, N está deshabilitado y su ayuda es "{familia} no tiene negrita"; sin cursiva, "{familia} no tiene cursiva".
  - Tamaños distintos: el campo muestra "mixto" y + suma 1 a cada uno.
  - Con un texto en edición, N confirma primero lo escrito y después cambia la fuente; el texto queda seleccionado y la barra sigue visible.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test floating-text` → FALLA.
- [ ] **Step 3: Implementar.** La lista de `FontPicker` abre hacia arriba cuando la barra está en la mitad inferior del lienzo, y no se corta contra sus bordes.
- [ ] **Step 4: Correr** → PASA.
- [ ] **Step 5: Commit** `feat(editor): text controls in the floating toolbar`

### Task 8: Relleno, trazo y color

**Files:**
- Create: `src/ui/floating/StyleControls.tsx`
- Modify: `src/ui/floating/FloatingToolbar.tsx`, `src/theme.css`
- Test: `test/floating-style.test.tsx`

**Interfaces:**
- Consumes: `fillPatch`, `strokePatch`, `nodeEdits`, `Stepper`, `ColorPicker`, `bindState`, `selectionSwatches`.

Formas: Relleno · Trazo · Stepper "grosor" · A trayecto. Texto: "Color del texto" (relleno), al final. Una línea no muestra Relleno. Si no entran, Relleno, Trazo y Color pasan a ⋯ como ítems que abren el selector; el grosor se oculta.

- [ ] **Step 1: Tests que fallan**
  - Relleno abre el selector y la barra se oculta; Aplicar da un `exec` con el color y la barra vuelve; Cancelar no da ninguno y limpia la previsualización.
  - Con degradado, la muestra lo dibuja y elegir un color deja `fillGradient: null`.
  - Sin relleno muestra la muestra de "ninguno"; con colores distintos, la de "mixto".
  - Relleno enlazado a la variable `fondo`: botón deshabilitado con la ayuda "Enlazado a la variable fondo".
  - + sobre un trazo de 1 mm da 1,25 mm; − sobre 0,1 mm da 0; un objeto sin trazo recibe el trazo por defecto con el paso aplicado.
  - Borrar el objeto desde el store con el selector abierto cierra el selector y no deja previsualización.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test floating-style` → FALLA.
- [ ] **Step 3: Implementar.** El estado "eligiendo color" y el `ColorPicker` viven en `FloatingToolbar`, fuera de la parte que se oculta, para que el selector no se desmonte cuando la barra desaparece.
- [ ] **Step 4: Correr** `pnpm --filter @vector/editor test` completo → PASA.
- [ ] **Step 5: Commit** `feat(editor): fill and stroke in the floating toolbar`

### Task 9: Cierre

**Files:**
- Modify: `e2e/editor.e2e.ts`, `ROADMAP.md` (fila nueva en Etapas), `docs/detalles.md`

- [ ] **Step 1: Agregar al e2e** un texto: tocarlo, N, +, cambiar el color, guardar, y comprobar en el `.vct` el peso, el tamaño y el relleno. Tres Ctrl+Z lo devuelven a como estaba.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor e2e` y `pnpm test` → PASAN.
- [ ] **Step 3: Mirar** las barras de texto y forma en el editor real, con zoom, paneles abiertos y ventana angosta.
- [ ] **Step 4: Documentar** la barra (uso, fijarla, apagarla) en `docs/detalles.md` y la etapa en `ROADMAP.md`.
- [ ] **Step 5: Commit** `docs: floating toolbar`
