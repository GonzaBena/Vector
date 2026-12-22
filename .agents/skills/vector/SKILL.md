---
name: vector
description: >-
  OBLIGATORIA / REQUIRED para cualquier tarea en el editor vectorial Vector o
  al usar cualquier herramienta del MCP `vector`. Activá esta skill
  automáticamente cuando el usuario pida inspeccionar, diseñar, crear, editar,
  alinear, recolorear, vectorizar/calcar, parametrizar o exportar gráficos
  vectoriales, cajas, packaging, etiquetas, troqueles/bordes de corte, capas,
  tipografía o plantillas (.vct/.vctt), cuando se refiera al lienzo ("esto",
  "lo seleccionado", "este archivo", "exportar a PDF/SVG/PNG") o cuando la
  sesión esté abierta dentro de Vector (VECTOR_PORT / VECTOR_ACTIVE_DOC).
---

# Vector (Editor Vectorial vía MCP)

Usá esta skill cuando trabajes con el editor vectorial **Vector** conectado por MCP (`vector`).
Para esquemas JSON exactos de nodos, colores, estilos, efectos, trazados Bézier, texto, variables y opciones de calco/exportación, leé [references/schema.md](./references/schema.md) antes de crear o parchear nodos complejos.

## 1. Contexto en vivo antes de actuar

Cuando el usuario diga "esto", "lo seleccionado", "el documento actual", "cambiá el texto", "qué estoy viendo" o no pase rutas ni IDs:

1. Llamá primero a `get_active_document` para conocer `path`, tamaño de página en mm, `colorMode` (`rgb` o `cmyk`), selección actual y documentos abiertos.
2. Llamá a `get_selection` (no requiere `path`) para ver IDs, nombres, texto y medidas combinadas (`x`, `y`, `width`, `height`, `rotation` en mm) de lo que el usuario tiene seleccionado.
3. Usá `get_document_summary` para ver capas, árbol de nodos y variables; usá `get_node` para inspeccionar un nodo completo antes de parchear propiedades anidadas (`style`, `effects`, `subpaths`, `font`).
4. Usá `set_selection` si querés señalar o seleccionar nodos en el lienzo del usuario.

> Nunca digas que no podés ver el lienzo ni la selección sin llamar primero a `get_active_document` o `get_selection`.

## 2. Reglas de oro de Vector

- **Unidades:** Todas las coordenadas, dimensiones, radios, grosores de trazo y efectos están en **milímetros (mm)**, con origen `(0, 0)` en la esquina superior izquierda de la página. **Única excepción:** `font.size` en nodos `text` está en **puntos tipográficos (pt)** (`1 pt ≈ 0.3528 mm`).
- **Posición siempre en `transform`:** Nunca pongas `x` o `y` en el primer nivel del nodo (falla con `INVALID_VALUE`). Usá `transform: { x, y, rotation, scaleX, scaleY }` (puede ser parcial al crear o editar).
- **Colores como objetos, nunca `#hex`:** Respetá siempre el `colorMode` del documento:
  - RGB: `{ "space": "rgb", "r": 0..255, "g": 0..255, "b": 0..255, "a": 0..1 }`
  - CMYK: `{ "space": "cmyk", "c": 0..100, "m": 0..100, "y": 0..100, "k": 0..100, "a": 0..1 }`
  - *(Solo `labelColor` de capas/grupos y `palette` de `trace_image` usan `#rrggbb`.)*
- **Parches superficiales:** `create_node` y `update_node` combinan solo 1 nivel en `transform`, `style` y `font`.
  - Si modificás `style.stroke`, pasá el objeto completo `{ color, width, cap, join, dash }` (o `null` para quitarlo).
  - Si modificás `effects`, pasá el objeto completo de efectos que querés activos (leé antes con `get_node`), o `effects: null` para quitarlos todos.
- **Verificación visual obligatoria:** Después de crear o modificar diseño/maquetación, llamá a `render_preview` para mirar el PNG renderizado y comprobar alineación, márgenes, contraste, recortes y desbordes de texto antes de dar la tarea por terminada.
- **Historial seguro:** Cada edición aparece en vivo en el lienzo y se puede deshacer con `undo` / `redo`.
- **Borrar y cerrar:** `delete_node` elimina un nodo (deshacible con `undo`); `close_document` cierra un documento abierto sin guardarlo, así que guardá antes con `save_document` si hay cambios.

## 3. Flujos de trabajo frecuentes

### Crear y componer gráficos
1. Verificá `colorMode` y dimensiones con `get_active_document` / `get_document_summary`.
2. Creá formas (`rect`, `ellipse`, `line`, `path`), texto (`text`) o importá imágenes (`import_image`).
3. Para agrupar, creá primero los nodos hermanos y luego llamá a `group_nodes` (no se puede pasar `children` dentro de `create_node` con `type: "group"`).
4. **Máscara de recorte (`clip: true`):** Todos los `ids` pasados a `group_nodes` deben ser hermanos (mismo padre). Vector los ordena por su índice en el padre y **el primero (índice más bajo, más atrás) se convierte en la máscara de recorte** (no se dibuja, recorta a los demás). Si hace falta, usá `reorder_node` antes de agrupar para poner la forma máscara en la posición más baja.
5. Usá `render_preview` (opcionalmente con `nodeId` para inspeccionar una zona específica) y corregí hasta que se vea limpio.

### Mesas de trabajo (artboards) y sangrado
- Un documento tiene una o más **mesas** que comparten el mismo lienzo y el mismo árbol de capas. La primera es la **página** (`page`): está fija en `(0, 0)` y las coordenadas de todos los nodos son absolutas del lienzo, no relativas a la mesa.
- `list_artboards` devuelve `{ id, name, x, y, width, height }` (mm) de cada mesa; `get_document_summary` también las lista en `artboards`.
- `create_artboard` agrega una mesa (por defecto a la derecha de las demás y del tamaño de la página; devuelve el id en `ids`). Para crear un documento con varias mesas iguales: `create_document` con `artboards: { count, columns?, gap? }`.
- `update_artboard` renombra, redimensiona o mueve. **Mover lleva el arte cuyo centro cae dentro de la mesa**; con `withContent: false` se mueve solo la mesa. La primera mesa no se mueve (cambiar su tamaño equivale a `resize_page`).
- `delete_artboard` quita la mesa pero **el arte queda en el lienzo**; no se puede borrar la única. Si borrás la primera, la siguiente pasa a ser la página.
- Para ubicar arte en una mesa, sumá `x`/`y` de la mesa a la posición deseada dentro de ella.
- **Sangrado:** `set_bleed` define `{ top, right, bottom, left }` en mm (o `null` para quitarlo); `create_document` acepta `bleed`. Se aplica a cada mesa al exportar con `includeBleed`.

### Plantillas parametrizables (`.vctt`) y variables
- Creá variables con `add_variable` (`name` en minúsculas `^[a-z][a-z0-9_]*$`; `type`: `text` | `number` | `color` | `image`).
- Para texto dinámico, insertá `{{nombre_variable}}` dentro de `content` de un nodo `text` (admite variables `text` y `number`). En `mode: "box"` con `overflow: "shrink"`, el tamaño de fuente se reduce automáticamente si el texto no entra en la caja.
- `list_variables` muestra las variables del documento (nombre, tipo, valor) antes de editarlas.
- Para propiedades dinámicas, usá `bind_variable` (`style.fill`, `style.stroke.color`, `asset`, `width`, `height`, `radius`, `opacity`, `transform.x`, `transform.y`, `transform.rotation`).
- Para generar variantes rápidas desde una plantilla:
  - Local: `new_from_template`
  - Nube (incluso offline): `list_global_templates` → `new_from_global_template` (pasando `cloudId` para guardar en Mi Nube o `path` para ruta local) → `set_variable` para cada variable → `render_preview` → `save_document` / `export`.
- Para guardar el documento actual como plantilla global reutilizable: `save_global_template`.

### Calco vectorial (`trace_image`) y referencias PDF (`import_pdf`)
- `import_pdf` importa una página como capa de referencia bloqueada al 50 % en `(0, 0)` para calcar encima. Se ve en `render_preview` y se omite al exportar salvo `includeReferences: true`.
- `import_image` coloca una imagen raster como nodo `image` (usá `width` o `maxWidth` en mm).
- `trace_image` vectoriza un nodo `image` en un grupo de `path` editables alineados a la imagen original:
  - Logos simples / íconos: `preset: "logo_bw"`, `"silhouette"`, `"colors_3"` o `"colors_6"`.
  - Ilustraciones / personajes: `preset: "colors_16"`, `"grayscale"`, `"illustration"` o `"high_fidelity"`.
  - Tips útiles: `ignoreWhite: true` quita fondos blancos; `palette: ["#rrggbb", ...]` fija colores exactos; `groupByColor: true` agrupa por color para recolorear fácil; `sourceAction: "hide"` (defecto) conserva la imagen oculta por si hay que reintentar.

### Líneas de corte / troquel (`outline` + `expand_outline`)
- Para generar un contorno vectorial alrededor de un logo, silueta o texto (típico de stickers o troqueles):
  1. Aplicá `effects.outline` con `update_node` (o pasá `outline` directo a `expand_outline`) indicando `width` (grosor de línea en mm), `distance` (separación desde el objeto en mm), `color` y `fill` (`null` para transparente).
  2. Llamá a `expand_outline` sobre ese `nodeId`: convierte el borde en un `PathNode` Bézier editable ubicado detrás del objeto.

### Vector Cloud y manejo de archivos
- Proyectos en nube: `list_cloud_projects` → `open_cloud_project` (devuelve `path` local de caché para pasar a todas las demás tools) → editar → `save_document`.
- Limpieza de peso: `prune_assets` borra imágenes/PDFs huérfanos sin tocar fuentes (y es deshacible con `undo`).
- Errores frecuentes de archivo:
  - `RECOVERY_AVAILABLE`: hay un autosave más reciente. Preguntá al usuario o reintentá `open_document` con `recover: true` (recuperar) o `recover: false` (descartar a `.autosave.discarded`).
  - `FILE_CHANGED`: otro proceso guardó el archivo; no uses `force: true` sin confirmar con el usuario.
  - `FILE_LOCKED` / `HUB_UNAVAILABLE`: asegurate de que `pnpm vector serve` esté corriendo si querés edición en vivo compartida con el editor.

### Exportación para imprenta y web
- **Imprenta (defecto):** `export` con `format: "pdf"`, `pdfStandard: "pdf-x4"` (PDF/X-4:2008), `colorProfile`: `"swop-v2"` (defecto), `"us-swop-v2"` o `"fogra39"` (Europa/ISO Coated v2 300 %), y `convertImagesToCmyk: true`.
- **PDF digital / pantalla:** `format: "pdf"`, `pdfStandard: "standard"` o `colorProfile: "srgb"`.
- **SVG / PNG:** `format: "svg"` o `format: "png"` (indicando `dpi`, p. ej. `300` para alta resolución o `150` para vista previa).
- **Mesas y sangrado en `export`:** `artboards: [ids]` elige mesas. PDF: una página por mesa (todas por defecto, en orden del documento). SVG y PNG: **una sola mesa por archivo** (la primera por defecto), así que exportá cada mesa con su propio `outPath`. `includeBleed: true` (pdf/svg) amplía cada mesa con el sangrado del documento y `cropMarks: true` (solo pdf) agrega marcas de corte; PNG no incluye sangrado.
- La extensión de `outPath` debe coincidir con `format` (`.pdf`, `.svg`, `.png`) y nunca puede apuntar a `.vct`/`.vctt`/`.autosave`/`.tmp`.
