# Vector — Roadmap

Editor vectorial propio (estilo Illustrator) con MCP, para reemplazar Affinity en Linux
al diseñar plantillas de cajas tipo Funko. Diseño completo:
[`docs/superpowers/specs/2026-12-13-vector-mvp-design.md`](docs/superpowers/specs/2026-12-13-vector-mvp-design.md).

## Etapas

| Etapa | Qué incluye | Estado |
|---|---|---|
| **Plan 1 — Núcleo** (`@vector/core`) | Modelo de documento, comandos + deshacer/rehacer, geometría, texto con fuentes embebidas, variables, formato `.vct`, exportación SVG y PDF CMYK | ✅ Terminado, en `main` (2026-12-13) |
| **Plan 2 — Servidor + MCP** | Render a PNG; servidor local en Node (archivos, sirve el editor, puente WebSocket); servidor MCP para que la IA abra, edite y exporte; importar PDF como capa de referencia para calcar | ✅ Terminado (2026-12-14) |
| **Plan 3a — Editor visual, base** (`@vector/editor`) | Editor en el navegador servido por `vector serve`: abrir/crear/guardar, rectángulo, elipse, línea, seleccionar/mover/escalar/rotar, propiedades, capas, atajos, ediciones de Claude en vivo y deshacibles | ✅ Terminado (2026-12-14) |
| **Plan 3b — Editor visual, resto** | Cuadrícula y snapping, entrar a grupos y máscaras de recorte, Nodos y Pluma, Texto, importar/exportar desde la UI, panel de Variables, cortar/copiar/pegar y soltar imágenes | ✅ Terminado (2026-12-15) |
| **Plan 3c — Editor visual, lo que falta** | Preferencias, menús contextuales, reordenar capas arrastrando, pluma continua, soltar PDF, fuentes de usuario, lock entre procesos y pulido | ✅ Terminado (2026-12-15) |
| **Plan 4 — Pulido de UI 2** | Paneles colapsables y redimensionables, menú Ventana, Alinear, color y miniatura de capas, menú Imagen, guías, texto escalable al escribir, inputs con rueda y arrastre, Pathfinder / Buscatrazos | ✅ Terminado (`docs/superpowers/plans/2026-12-16-editor-ui-polish-2.md`) |
| **Vector Cloud — Multi-PC + Plantillas globales** | Soporte nativo macOS (escaneo de fuentes con caché + `⌘`), plantillas `.vctt`, servidor nube en Linux (`--cloud-dir`, `--cloud-token`, aislamiento de red), caché offline, sincronización automática de plantillas/fuentes y UI Mi Nube + conflictos | ✅ Terminado (2026-12-16, `docs/superpowers/specs/2026-12-16-vector-cloud-design.md`) |
| **Sidebar de Agente / Terminal integrado** | Panel lateral PTY local (`@xterm/xterm` + `/ws/terminal` loopback-only), múltiples conversaciones (listado, renombrar, cerrar, pantalla completa), detección de CLIs (`claude`, `agy`, `opencode`, `codex`, `pi`, `aider`, shell), agentes personalizados con nombre propio, instalador MCP en 1 clic y `Preferencias › Agente / Terminal` | ✅ Terminado (2026-12-21) |
| **Sinergia IA ↔ Lienzo** | Sincronización en vivo de documento activo y selección entre editor, hub y MCP (`get_active_document`, `get_selection`, `set_selection` con medidas combinadas en mm), barra de contexto rápido en la sidebar (`Doc`, `Selección`, `Vista PNG`, `@ Mencionar` + drag & drop desde Capas y Variables), panel visual de Historial con salto a cualquier paso y "Deshacer turno de IA" en 1 clic | ✅ Terminado (2026-12-21) |
| **Biblioteca de efectos + Edición vectorial** | Biblioteca de estilos/presets de efectos guardados (local + Vector Cloud), Pathfinder (Unir, Restar, Intersecar, Excluir), importar `.svg` como objetos vectoriales editables, degradados (lineales y radiales) + opciones avanzadas de trazo (`dash`, `dashOffset`, `miterLimit`), y Nodos en elipses, trazados (esquinas) y rectángulos con enlaces | ✅ Terminado (2026-12-21) |
| **App de escritorio (Electron) + Vector Cloud desacoplado + Empaquetado** | `packages/desktop` con hub embebido (~0.5 s de arranque: bundle `esbuild`, fuentes diferidas, lazy-load de módulos nativos/PDF), asociación `.vct`/`.vctt`, System Tray estilo Creative Cloud, daemon liviano `vector cloud` (~60 MB) gestionable desde `Configuración › Nube…` (`Con el sistema / Con la app / Desactivado`), y empaquetado comercial `electron-builder` (`.AppImage`/`.deb`, `.dmg`, `.exe`) | ✅ Terminado (2026-12-22, `docs/desktop-packaging.md`) |
| **Barra flotante** | Las acciones más usadas del objeto seleccionado, al lado del objeto (estilo Illustrator): imagen (Calcar, Quitar fondo, Reemplazar), texto (fuente, tamaño, negrita, cursiva, alineación, color), formas (relleno, trazo, grosor), grupos, máscaras y varios objetos. Se puede fijar en un lugar o apagar | ✅ Terminado (2026-12-23, `docs/superpowers/specs/2026-12-23-floating-toolbar-design.md`) |
| **Después del MVP** | PDF importado → objetos editables; exportación por lotes; importar AI | Sin plan |

## Plan 2 — qué entregó

- `@vector/server`: `Workspace` (sesiones por archivo, deshacer/rehacer, autosave y recuperación),
  render a PNG, exportación PDF/SVG/PNG, importación de imágenes y de PDF como capa de referencia,
  y el hub local (HTTP + WebSocket `/hub`) que enruta las operaciones al editor o al `Workspace`.
- `@vector/mcp`: 22 herramientas MCP (23 desde `resize_page`, agregada después de 3c) (archivo, lectura, edición, variables, historial, render,
  export, importación) con backend local, backend hub y cambio automático entre ambos.
- Prueba punta a punta (`packages/mcp/test/e2e-box.test.ts`): la IA arma una caja completa solo
  con herramientas MCP, con el backend local y a través del hub.
- Pendientes que quedan:
  - la prueba punta a punta usa Noto Sans 400 (la fuente de los fixtures) en vez de 700;
  - los menores diferidos de la revisión final del plan 2.

## Plan 3a — qué entregó

- **Autoridad en el servidor** (decisión del 2026-12-14, ver el diseño): el `Workspace` de
  `vector serve` tiene el documento, el historial y el autosave; el editor y el MCP son clientes
  iguales del hub, que manda operaciones y recibe un evento por cada cambio. Rutas canónicas
  (`realpath`), versión del documento y operaciones `state` y `commands` (un arrastre o un campo =
  una entrada de deshacer).
- `@vector/core`: geometría de edición pura (hit-testing, selección por recuadro, mover, escalar,
  rotar, duplicar, eliminar, orden, agrupar/desagrupar horneando la transformación).
- `@vector/editor` (React + Vite, servido por `vector serve`): lienzo con zoom, mano y reglas;
  herramientas Seleccionar, Rectángulo, Elipse, Línea, Mano y Zoom; barra de contexto (X, Y, An, Al,
  Rot); panel de propiedades (radio, relleno y trazo en el modo del documento con selector de color,
  opacidad); panel de capas (visibilidad, bloqueo, nombre, capas nuevas y eliminar); menús y atajos
  del diseño (los de 3b visibles y deshabilitados); diálogos Nuevo, Abrir, Guardar como,
  recuperación, `FILE_CHANGED`/`FILE_EXISTS`; reconexión sola con el servidor; aviso
  "Claude editó «…» · Ctrl+Z deshace" cuando el MCP cambia el documento abierto.
- Regla de selección: los objetos ocultos siguen seleccionados y editables (el clic, el recuadro y
  Ctrl+A no los toman); los bloqueados nunca se seleccionan.
- Limitación conocida: desagrupar un grupo con opacidad menor a 1 cambia cómo se ve. La opacidad
  del grupo se dibuja como un grupo de transparencia (sus superposiciones no se transparentan);
  al desagrupar, cada hijo se queda con la opacidad multiplicada y las superposiciones se ven.
- Prueba punta a punta (`packages/editor/e2e/editor.e2e.ts`, `pnpm --filter @vector/editor e2e`,
  fuera de `pnpm test`): Chromium del sistema crea un documento, dibuja, mueve, colorea y guarda; un
  cliente MCP crea una elipse que el editor muestra y que Ctrl+Z en el editor saca.

## Plan 3b — qué entregó

- **Lienzo:** cuadrícula (Ctrl+') y ajuste a objetos y cuadrícula (Ctrl+Shift+'); entrar a grupos y
  máscaras de recorte con doble clic; crear (Ctrl+7) y soltar (Ctrl+Alt+7) máscaras de recorte.
- **Trazados:** herramienta Nodos (A: mover puntos y manijas, agregar, borrar, cambiar tipo),
  Convertir a trayecto (Ctrl+Shift+O) y Pluma (P) para dibujar trazados con curvas.
- **Después de 3b — rectángulos en Nodos:** la herramienta Nodos (A) edita rectángulos (incluyendo los que tienen enlaces de tamaño, descartando los enlaces de tamaño al convertir), elipses y trazados directamente, y redondea esquinas con tiradores circulares tanto en rectángulos (radio vivo) como en vértices agudos de trazados (opción B: arco Bézier cúbico).
- **Texto:** herramienta Texto (T) con edición en el lienzo, sección de propiedades de texto con
  selector de fuente (`/api/fonts`, `/api/fonts/file`) y variables `{{nombre}}` dentro del texto.
- **Archivos:** Importar (Ctrl+I: PNG/JPG, o una página de PDF como referencia) y Exportar
  (Ctrl+E: PDF, SVG, PNG) desde la UI, con el explorador de carpetas del servidor.
- **Variables:** panel de Variables (crear, editar, renombrar, eliminar con aviso) y botón para
  enlazar una propiedad a una variable.
- **Portapapeles:** cortar, copiar y pegar (Ctrl+X/C/V, Ctrl+Shift+V pega en el mismo lugar) y soltar
  PNG/JPG sobre el lienzo; las imágenes del sistema también se pegan.
- Prueba punta a punta ampliada (`pnpm --filter @vector/editor e2e`): importa una imagen, la recorta
  con un rectángulo, escribe un texto con variable, dibuja y copia un trazado, guarda y exporta a PDF.
- Lo que no se hizo en Configuración (Preferencias, Atajos de teclado, Unidades, Tema, Autoguardado,
  Servidor, Claude) sigue en el menú, deshabilitado y con la etiqueta "3c".
- Pendientes menores:
  - sin la fuente de un texto, el lienzo no avisa con un cartel y debería dibujarlo con una fuente de
    reemplazo;
  - si se cierra la pestaña mientras se edita un texto, se pierde lo escrito en esa sesión;
  - la herramienta MCP `import_image` no acepta `maxWidth` (el editor sí lo usa);
  - el selector de fuentes no se maneja con el teclado (flechas);
  - Editar › Pegar desde el menú no alcanza las imágenes del sistema (solo Ctrl+V).

## Plan 3c — qué entregó

- **`@vector/core`**: comando `moveLayer`, `reparentCommands` (reubica entre capas/grupos preservando posición en página), `History.applySilent`, render con fuente de reemplazo (`fallbackFont`/`allowMissingFonts`), invariantes en `DocumentSchema`, `walkVisibleNodes` y menores de la revisión del Plan 1.
- **`@vector/server` y `@vector/mcp`**:
  - `embedFonts` silencioso (no crea entrada de deshacer ni ensucia documentos limpios), tope de 64 MP en exportación PNG, `importPdf` desde bytes base64 (`pdfData`) + `POST /api/pdf/info`, subida de fuentes de usuario (`POST /api/fonts/upload` en `$XDG_DATA_HOME/vector/fonts/`), `GET /api/server/info`, y menores de la revisión del Plan 2 (`CropBox ∩ MediaBox`, `/UserUnit`, descartes de autosave con timestamp, reserva de memoria raster).
  - Descubrimiento del hub (`hub.json` con verificación de PID), lock entre procesos (`<archivo>.vct.lock` atómico con `FILE_LOCKED`), fallback automático de `AutoBackend` a `LocalBackend` si el servidor se detiene (sin quedar trabado en `HUB_UNAVAILABLE`), y `maxWidth` en `import_image` MCP.
- **`@vector/editor`**:
  - **Configuración y Preferencias (`Ctrl+,`)**: paso de flechas y cuadrícula configurables (`localStorage`), menú `Configuración` definitivo (`Preferencias…`, `Atajos de teclado…`, `Modo de color`, `Servidor…`, `Claude…`) sin etiquetas `"3c"`.
  - **Menús contextuales y navegación**: clic derecho en lienzo, Nodos y Capas; paneo por teclado (`PageUp`/`PageDown`, `Shift+PageUp/Down`, `Alt+Flechas` y flechas sin selección).
  - **Panel de capas**: drag & drop de capas (`moveLayer`) y de objetos/multiselección entre capas y grupos (`reparentCommands`), desplegando automáticamente el destino.
  - **Pluma y PDF**: continuar trazados abiertos desde cualquiera de sus extremos (`updateNode`), cursor y snap magnético con halo de cierre; soltar `.pdf` sobre el lienzo (importa directo si tiene 1 página o abre `DropPdfDialog` si es multipágina, tope 45 MB).
  - **Fuentes y pendientes de 3b**: navegación por teclado en `FontPicker`, botón `"Cargar fuente (.ttf / .otf)…"`, banner no bloqueante con fuente de reemplazo cuando falta una familia en el lienzo, protección `beforeunload` con edición de texto activa, y `Editar › Pegar` con soporte a imágenes del portapapeles del sistema vía `navigator.clipboard.read()`.
  - **Pulido de UX**: swatches de relleno/trazo de la toolbar sincronizados con la selección (`color`, `none`, `mixed`), zoom-out confiable en Linux/Hyprland (`Alt`/`AltGraph`/`Shift` + toggle `Acercar (+)` / `Alejar (−)` en la barra de contexto), foco limpio solo con `:focus-visible`, y marcador rojo `+` de desborde visible solo cuando la caja está seleccionada o en edición.
- **Verificación**: suite completa (`pnpm test`, `pnpm typecheck`, `pnpm editor:build`) y E2E ampliada (`packages/editor/e2e/editor.e2e.ts`, 3/3 en verde).

## Entre 3c y Plan 4

- **Mesa de trabajo y tamaño de página:** herramienta `artboard` y tamaños predefinidos (`ui/page-presets.ts`), comandos de core `edit/page.ts` (`resizePageRectCommands`, `resizePageAnchorCommands`, `fitPageToContentCommands`), operación `resizePage` del servidor y herramienta MCP `resize_page` (23 herramientas MCP en total).
- **Nuevo documento y sangrado:** diálogo `NewDialog` de dos columnas (categorías Recientes, Impresión, Packaging, Pantalla y Plantillas, buscador y panel de detalles) y sangrado por lado con candado de uniformidad (`bleed` opcional en el documento, `ui/BleedFields.tsx`). Exportación PDF/SVG con `includeBleed` (cajas `MediaBox`/`BleedBox`/`TrimBox`) y marcas de corte en PDF (`cropMarks`); operación `setBleed` y herramienta MCP `set_bleed`. Mesas múltiples (un solo árbol de capas), etapa 1 hecha: formato v2 con `artboards` (la primera mesa está en 0,0 y fija el tamaño de `page`), migración v1→v2, comandos `addArtboard`/`removeArtboard`/`updateArtboard` y helpers en `edit/artboards.ts`. Etapa 2 hecha: el lienzo dibuja todas las mesas (nombre, sangrado, grilla y encuadre `Ctrl+0` sobre todas), el snap incluye sus bordes y centros, la herramienta Mesa de trabajo selecciona, mueve (con su arte; `Alt` sola) y redimensiona la mesa activa, y su menú contextual crea y elimina mesas; el diálogo del documento gestiona la lista. Etapa 3 hecha: el PDF sale con una página por mesa (o solo las elegidas con `artboards`), con sangrado y marcas por página; SVG y PNG exportan una mesa por archivo; el diálogo Exportar elige mesas y la op `export` y la tool MCP `export` aceptan `artboards`. Etapa 4 hecha: ops `addArtboard`/`updateArtboard`/`removeArtboard` y tools MCP `list_artboards`, `create_artboard`, `update_artboard`, `delete_artboard` (el resumen siempre lista las mesas). Etapa 5 hecha: el modal Nuevo crea varias mesas (cantidad, cuadrícula/fila/columna, separación) y `create_document` acepta `artboards`. Mesas múltiples completas. Nota: las versiones viejas de Vector rechazan los `.vct` v2 (formatVersion mayor al soportado).
- **Texto:** mejoras de la herramienta Texto (`tools/text.ts`, `edit/text-edit.ts`) y del panel de propiedades.

## Plan 4 — qué entregó

- **Paneles:** ancho redimensionable y colapsable (`view/layout-state.ts`, `ui/PanelResizer.tsx`), secciones plegables y reordenables (Propiedades, Variables, Capas, Alinear) y menú Ventana para mostrarlas u ocultarlas; el diseño se guarda en localStorage.
- **Inputs numéricos:** rueda con el campo enfocado y arrastre sobre la unidad (`ui/use-scrub.ts`).
- **Alinear y distribuir:** `edit/align.ts` en core y `ui/AlignSection.tsx`.
- **Capas:** color de etiqueta (`labelColor`, opcional en capa y grupo) y miniaturas esquemáticas.
- **Menú Imagen:** Tamaño del lienzo (con ancla) y Tamaño de imagen.
- **Guías:** `guides` opcional en el documento (`edit/guides.ts`), se arrastran desde las reglas, imantan, se muestran y bloquean desde Ver; no se exportan.
- **Texto:** escalar la caja mientras se escribe ya existía.
- **Pathfinder / Buscatrazos:** operaciones booleanas (`unite`, `subtract`, `intersect`, `exclude`) en `@vector/core` (`edit/boolean.ts`), botones en `Alinear` y submenú `Objeto › Buscatrazos`.

## Vector Cloud — qué entregó

- **Soporte nativo macOS:** escaneo recursivo de fuentes con caché en disco (`packages/server/src/fonts/system.ts`, sin depender de `fc-list`), etiquetas `⌘`/`⇧`/`⌥` en el editor (`actions/registry.ts`) y `wss://` automático en `store-context.ts`.
- **Plantillas `.vctt`:** mismo formato ZIP que `.vct`, validación protegida contra sobrescritura accidental (`Abrir` crea documento nuevo con *Usar plantilla…* salvo *Editar plantilla* explícito), `save({ copy: true })` y menú `Archivo › Guardar como plantilla…`.
- **Servidor nube en Linux:** `CloudStorage` (`packages/server/src/cloud/storage.ts`, carpetas `projects/`, `templates/`, `fonts/`), router `/api/cloud/*` autenticado con token Bearer (`packages/server/src/cloud/api.ts`), control de conflictos optimista (`If-Match` / `If-None-Match` → `409 CLOUD_CONFLICT`), aislamiento de red en `hub.ts` (endpoints locales siempre restringidos a loopback) y guía `systemd --user` + Tailscale en `docs/vector-cloud-linux.md`.
- **Cliente offline y UI:** `CloudSyncManager` (`packages/server/src/cloud/sync.ts`) con caché local (`~/.local/share/vector/cloud-cache/`), espejo automático offline de plantillas globales `.vctt` y fuentes compartidas, cola de subida offline, resolución de conflictos (`overwriteCloud` / `useCloud` / `saveAsCopy`), `Configuración › Nube…`, indicador en la barra superior y pestañas **Local / Mi Nube / Plantillas globales** en Abrir, Nuevo y Guardar como.

## Para retomar

- **Estado actual:** MVP completo + Plan 4 + Vector Cloud (Linux + MacBook, nube personal offline-first y plantillas globales `.vctt`) + PDF/X-4:2008 con ICC CMYK + Calco de imagen + Quitar fondo híbrido (IA local ONNX/WASM + por color) + Efectos no destructivos + **Biblioteca de estilos de efectos guardados** (local + Vector Cloud) + Variables con chips atómicos y drag & drop + Smart guides y soporte WebP + Sidebar de Terminal / Agente IA integrado + Sinergia IA ↔ Lienzo + **Edición vectorial avanzada** (Pathfinder booleano, importar `.svg` editable, degradados lineales/radiales con Shading nativo en PDF, opciones avanzadas de trazo y Nodos en trazados/elipses/rectángulos enlazados).
- **Lista priorizada de próximas mejoras (en orden):**
  1. **Sidebar de Terminal / Agente IA integrado (PTY local):** ✅ Implementado (2026-12-21)
     - Panel lateral a la izquierda por defecto estilo VS Code (redimensionable, colapsable con `Ctrl/⌘+J` o botón `Agente`), terminal real embebida (`@xterm/xterm` + PTY local en `/ws/terminal` y `/api/terminal/*`, estrictamente loopback `127.0.0.1`).
     - Detección automática de CLIs (`claude`, `agy`, `opencode`, `codex`, `pi`, `aider`, shell), inyectando `VECTOR_PORT` y abriendo en la carpeta del documento activo.
     - **Agentes personalizados con nombre propio:** perfiles editables (nombre, comando y ruta MCP opcional) que aparecen con su nombre en el selector por defecto, menú `+ Nueva`, tarjetas rápidas y pestañas de conversación.
     - **Instalación de MCP en 1 clic:** instala/actualiza/quita `vector` en Claude Code (`~/.claude.json`), Antigravity CLI (`~/.gemini/config/mcp_config.json`), OpenCode (`opencode.jsonc`/`json`), Codex CLI (`~/.codex/config.toml`), Pi (`~/.pi/agent/mcp.json`) y archivos JSON/JSONC de agentes personalizados desde Preferencias, `Configuración › IA (MCP)…` y la sidebar.
     - Listado de conversaciones, crear/cambiar/renombrar/cerrar sesiones (persisten ante recargas o cambio de pestaña), modo pantalla completa dentro de la conversación y pestaña `Preferencias › Agente / Terminal` (posición izquierda/derecha, fuente, `fontSize`, interlineado, agente por defecto).
  2. **Sinergia IA ↔ Lienzo:** ✅ Implementado (2026-12-21)
     - **Sincronización de documento activo y selección con el hub y MCP:** el editor publica su documento activo y selección en vivo al hub (`editorState`) y recibe selecciones remotas (`selection`); `@vector/mcp` expone `get_active_document`, `get_selection` y `set_selection` con IDs, detalle de cada objeto y medidas combinadas (`x`, `y`, `width`, `height`, `rotation` en mm).
     - **Barra de contexto rápido en la sidebar:** barra en 1 clic (`Doc`, `Selección`, `Vista PNG` renderizada en archivo temporal, y popover `@ Mencionar` con filtro de capas, objetos y variables), más soporte para arrastrar capas/objetos y variables (o usar "Mencionar en Agente" en el menú contextual) directamente hacia la terminal.
     - **Historial visual / "Deshacer turno de IA":** `@vector/core` registra metadatos por paso (`source`, `clientName`, `label`, `timestamp`), salto directo (`historyJump`) y agrupación de turnos consecutivos de IA (`undoAiTurn`); nuevo panel `Historial` en el dock lateral + botones de 1 clic `Deshacer turno (N)` en Historial, toasts y barra superior.
  3. **Biblioteca de efectos guardados (estilos/presets reutilizables):** ✅ Implementado (2026-12-21)
     - Almacenamiento local persistente (`EffectPresetStore` en `~/.local/share/vector/effect-presets.json`) + sincronización bidireccional LWW con tombstones en Vector Cloud (`/api/cloud/presets/effects` y `CloudSyncManager`).
     - UI en `Efectos` y `Propiedades` (`EffectPresetsBar`): aplicar en 1 clic con conversión automática RGB↔CMYK, guardar nuevo estilo, actualizar desde los efectos actuales, renombrar y eliminar.
  4. **Edición vectorial avanzada:** ✅ Implementado (2026-12-21)
     - **Pathfinder / Operaciones booleanas** (`booleanSubpaths` / `divideSubpaths` / `booleanCommands` en `@vector/core` con ajuste de curvas Bézier): Unir, Restar (Menos frente), Intersecar, Excluir y Dividir (genera un grupo con cada región como figura independiente), accesible desde `Objeto › Buscatrazos` y el panel `Alinear`.
     - **Importar `.svg` como objetos vectoriales editables** (`importSvgToNodes` + operación `importSvg` + soporte en `Importar…` y drag & drop al lienzo), preservando formas, grupos, estilos, trazos punteados y degradados.
     - **Degradados (lineales y radiales) y opciones avanzadas de trazo:** `Style.fillGradient` (Canvas 2D, SVG `<linearGradient>`/`<radialGradient>`, PDF Shading nativo Axial/Radial, conversión RGB↔CMYK, editor inline en `Propiedades`) y controles de patrón de guiones (`dash`), desfase (`dashOffset`) y límite de inglete (`miterLimit`).
     - **Nodos:** tiradores de esquina en vértices agudos de trazados (opción B con arco Bézier cúbico exacto), edición directa de nodos en elipses y conversión automática en rectángulos con enlaces de tamaño.
  5. **Otras mejoras de alto impacto pendientes:**
     - **Packaging y preimpresión:**
       - **Exportación por lotes (Batch Export) con Variables (CSV / JSON):** generar múltiples variantes de PDF/PNG en un solo clic a partir de una tabla de valores.
       - **Preimpresión avanzada:** sangrado configurable (`bleedMm`), marcas de corte/registro en exportación PDF/X-4 y capas marcables como "no imprimible / guía de troquel".
     - **Importar PDF → objetos editables** (a futuro).
     - **Experiencia tipo app nativa:**
       - **PWA instalable (`manifest.json`):** paso previo rápido para abrir Vector en ventana propia sin barra de navegador ni choques de atajos (`Ctrl+W`, `Ctrl+N`, `Ctrl+T`), antes de evaluar Tauri.
- **Forma de trabajo:** cada tarea arranca solo cuando el usuario lo dice. Paquetes siempre con **pnpm**.

## Cómo usarlo

- **Editor:** `pnpm editor:build && pnpm vector serve` y abrir `http://127.0.0.1:7431` en Chromium.
  Mientras se trabaja en el editor, `pnpm --filter @vector/editor dev` lo reconstruye solo.
- **Servidor:** `pnpm vector serve [--port N]` (puerto por defecto 7431, o `VECTOR_PORT`). Sirve el
  editor y el hub WebSocket, y escribe `hub.json` para descubrimiento automático.
- **MCP:** Claude Code toma `.mcp.json` solo al abrir el proyecto y pide aprobación la primera vez.
- **Puerto propio:** si usás `--port N` o `VECTOR_PORT`, el MCP descubre el puerto automáticamente
  desde `hub.json` (o podés fijar `"env": {"VECTOR_PORT": "N"}` en `.mcp.json`).
- **Con o sin servidor:** el MCP funciona sin el servidor (edita los archivos directamente con
  lock entre procesos `<archivo>.vct.lock`), pasa a usar el hub si aparece uno, y vuelve
  automáticamente a modo local si el servidor se detiene.
- **Dos sesiones simultáneas sin servidor:** el archivo `<archivo>.vct.lock` evita colisiones activas
  (`FILE_LOCKED`), y al guardar se detecta `FILE_CHANGED` si el archivo cambió en disco. `saveAs`
  sobre un archivo existente falla con `FILE_EXISTS` salvo `overwrite:true`.
- **Autosave:** los cambios sin guardar se autoguardan en `<archivo>.autosave` hasta 1 s después de
  editar (y siempre al cerrar el documento o el servidor): un crash pierde como mucho ese segundo. Si
  falla la escritura avisan el evento `autosaved` y la edición siguiente. Al abrir, si
  quedó uno, `open_document` falla con `RECOVERY_AVAILABLE` y se elige `recover:true` (recuperar) o
  `recover:false` (descartar).

## Comandos

```bash
pnpm install
pnpm test        # toda la suite
pnpm typecheck
pnpm --filter @vector/editor e2e   # prueba punta a punta con /usr/bin/chromium (no entra en pnpm test)
```
