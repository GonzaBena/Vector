# Vector — Diseño del MVP

Fecha: 2026-12-13

## Intención y por qué

El usuario diseña cajas para figuras tipo Funko (desplegado con troquel, solapas,
fotos recortadas, textos, badges numerados, QR) y hoy usa Affinity 3, que en Linux
funciona mal. Quiere un editor vectorial propio, estilo Illustrator/Affinity, que:

1. Corra bien en Linux.
2. Permita que una IA (Claude, vía MCP) lea y edite los documentos.
3. Trate las cajas como **plantillas parametrizables**: el número (`07`), el nombre
   (`TETE`), textos (`MCC`), colores de fondo y fotos cambian por figura, y el resto
   del diseño se mantiene.

El MVP es la base; después se irán sumando funciones.

## Objetivos (MVP)

- Herramientas básicas: seleccionar, seleccionar nodo, rectángulo, elipse/círculo,
  línea, pluma/path Bézier, texto, mano/zoom.
- Edición de propiedades: posición, tamaño, rotación, radio de esquinas (por esquina),
  relleno, color y grosor de trazo, opacidad.
- Imágenes incrustadas (PNG/JPG) con recorte por máscara (una foto dentro de un rectángulo).
- Variables de documento (parametrización) enlazadas a propiedades de objetos.
- Importar PDF como **capa de referencia bloqueada** para calcar.
- Guardar/abrir proyectos y plantillas en formato propio `.vct`.
- Exportar a PDF (vectorial), SVG y PNG.
- Servidor MCP para que la IA opere sobre el documento.
- Deshacer/rehacer, copiar/pegar, capas, atajos de teclado.

## No-objetivos (MVP)

- Convertir el PDF importado en objetos editables (sí debe quedar preparado, ver abajo).
- Gestión de color con perfiles ICC (p. ej. FOGRA39), conversión de imágenes a CMYK y
  simulación de impresión en pantalla (etapa posterior; el MVP sí tiene modo CMYK básico).
- Sangrado y marcas de corte.
- Operaciones booleanas, offset de trazos, texto en trayecto, efectos (sombras, contornos).
- Múltiples mesas de trabajo/páginas (un documento = una página).
- Exportación por lotes (el modelo de variables debe permitirla después).
- Colaboración, plugins, empaquetado como app de escritorio (Tauri es un paso posterior).
- Importar SVG/AI/AFDesign.

## Anti-objetivos (sería un fracaso aunque funcione)

- Que una edición de la IA no se pueda deshacer o no se vea en el editor abierto.
- Perder trabajo: cierre del navegador o crash sin autosave.
- Un formato que se rompa entre versiones de la app (sin versión ni migraciones).
- Que el PDF exportado no coincida en medidas (mm) con lo que se ve en pantalla:
  las cajas se imprimen y se arman.

## Restricciones

- Linux (Omarchy/Hyprland) es la plataforma principal. Navegador objetivo: Chromium.
- Unidades del documento en **milímetros**; la impresión física de la caja depende de
  medidas exactas.
- Un solo desarrollador con asistencia de IA: priorizar simplicidad y un núcleo testeable.
- Producción: el PDF se manda a una imprenta y el usuario corta a mano con cutter. La
  imprenta acepta el PDF RGB tal como sale hoy de Affinity, con la línea de troquel
  impresa como un trazo normal. **No hace falta** tratamiento especial de la línea de
  corte (capa/tinta especial) en el MVP.

## Enfoques considerados

**Stack**
- *A. Web (TypeScript + Canvas)* — UI rápida de construir, rendimiento suficiente con
  render en Canvas (no DOM/SVG). **Elegido**, con la opción de envolverlo en Tauri más adelante.
- *B. Tauri (Rust + webview)* — mismo UI web con acceso nativo; queda como evolución de A.
- *C. Nativo (Rust/egui o C++/Qt)* — máximo rendimiento, pero el costo de construir la UI
  de un editor a mano es muy alto para un proyecto individual. Descartado.

**Formato de archivo**
- *1. Propio: `.vct` = zip con `document.json` + `assets/`.* **Elegido por el usuario**:
  es el único que conserva variables, radios por esquina, cajas de texto y capas de
  referencia, y le da a la IA un modelo limpio. Lo estándar se cubre con export SVG/PDF/PNG.
- *2. SVG nativo con datos propios* — otros programas borran los metadatos al guardar. Descartado.
- *3. PDF con datos incrustados (estilo `.ai`)* — demasiado complejo para un MVP. Descartado.

**Importación de PDF**
- Ahora: renderizar la página elegida como capa de referencia bloqueada, guardando el
  PDF original en `assets/`.
- Futuro: un comando "convertir a vectores" que lea los operadores de trazado del mismo
  PDF y genere objetos. Por eso se guarda el PDF original y no solo un raster.

## Arquitectura

Monorepo TypeScript con tres paquetes:

```
packages/
  core/     modelo de documento, comandos, undo, geometría, variables,
            lectura/escritura .vct, exportadores. Sin DOM: corre en navegador y Node.
  editor/   app web: canvas, herramientas, paneles. Usa core.
  mcp/      servidor MCP (stdio, Node). Usa core.
```

### Modelo de documento (core)

- `Document`: `formatVersion`, `id`, `name`, `page` (ancho/alto en mm), `layers`,
  `variables`, `assets` (índice), `isTemplate`, `metadata`.
- Árbol de nodos con **IDs estables** (cortos, únicos por documento) y `name` opcional
  legible (la IA y el usuario pueden referirse a "badge-numero").
- Tipos de nodo:
  - `group` (con `clip` opcional: el primer hijo actúa como máscara)
  - `rect` (ancho, alto, radio por esquina `[tl,tr,br,bl]`)
  - `ellipse`
  - `line`
  - `path` (subpaths de nodos Bézier: punto, handle in/out, tipo de nodo; cerrado o abierto)
  - `text` (punto o caja; contenido, familia, peso, tamaño, interlineado, alineación, color)
  - `image` (referencia a asset, tamaño)
  - `reference` (asset PDF + número de página, bloqueado por defecto, opacidad)
- Propiedades comunes: `transform` (x, y, rotación, escala), `opacity`, `visible`,
  `locked`, `style` (relleno: color o ninguno; trazo: color, grosor, cap, join, dash).
- Colores: objeto con espacio explícito más alpha:
  `{ space: "rgb", r, g, b, a }` o `{ space: "cmyk", c, m, y, k, a }` (valores 0–100 en CMYK).
- **Modo de color del documento** (`colorMode: "rgb" | "cmyk"`), elegido al crear y
  cambiable después:
  - En modo CMYK el selector de color trabaja en C/M/Y/K y los colores se guardan en CMYK.
  - Cambiar de modo convierte los colores existentes con una fórmula simple (sin perfil
    ICC) y avisa que la conversión es aproximada; se puede deshacer.
  - En pantalla los colores CMYK se muestran con esa misma conversión aproximada a RGB.
  - Las imágenes se mantienen en RGB en ambos modos.
- Capas: nodos de primer nivel con nombre, visibilidad y bloqueo.

### Variables (parametrización)

- `variables`: lista de `{ name, type: text | color | number | image, value }`.
- Enlaces (bindings) en los nodos: un nodo declara qué propiedad sale de qué variable.
  - Texto: el contenido admite interpolación `{{numero}}` (ej. `"#{{numero}}"`).
  - Color: `fill.color` o `stroke.color` ← variable de tipo color.
  - Imagen: `image.asset` ← variable de tipo image.
  - Número: cualquier propiedad numérica (ej. el radio).
- Panel "Variables" para editar valores; el cambio actualiza todos los nodos enlazados.
- **Ajuste al cambiar valores** (para no corregir cada figura a mano):
  - Imagen dentro de una máscara: opción por nodo `fit: fill | fit | keep`; por defecto
    `fill` (cubre la máscara, centrada).
  - Caja de texto: opción `overflow: shrink | visible`; por defecto `shrink` (reduce el
    tamaño de fuente hasta entrar). El editor marca visualmente el texto desbordado.
- La resolución de variables es una función pura en core (`resolve(document) → escena
  resuelta`), así la exportación por lotes futura es reemplazar `value` y exportar.

### Comandos y deshacer

- Toda mutación del documento pasa por **comandos** serializables (`createNode`,
  `updateNode`, `deleteNode`, `moveNode`, `group`, `setVariable`, ...).
- Pila de undo/redo basada en esos comandos. El editor y el MCP usan exactamente
  los mismos comandos; las ediciones de la IA quedan en el historial y se deshacen igual.

### Formato `.vct`

```
archivo.vct (zip)
├── document.json    formatVersion + documento completo
├── assets/          imágenes, PDFs importados, fuentes incrustadas
└── preview.png      miniatura
```

- `formatVersion` entero; core incluye migraciones de versiones anteriores al abrir.
- Plantilla = `.vct` con `isTemplate: true`. "Nuevo desde plantilla" crea una copia
  sin el flag y con nuevo `id`.
- Autosave periódico (IndexedDB en el navegador) y recuperación al reabrir.

### Render y editor

- Render en Canvas 2D detrás de una interfaz de renderer, para poder cambiar a
  CanvasKit/WebGL si el rendimiento lo pide.
- Vista con zoom/pan; regla y unidades en mm.
- Snapping básico: bordes y centros de otros objetos, y bordes de la página.
- Paneles: herramientas, capas, propiedades del objeto seleccionado, variables.
- Atajos estilo Illustrator/Affinity: V seleccionar, A nodo, M rectángulo, L elipse,
  P pluma, T texto, H/espacio mano, Ctrl+Z/Shift+Ctrl+Z, Ctrl+G, Ctrl+C/V, Supr.
- Hit-testing de objetos y nodos para selección.

### Texto y fuentes

- Fuentes: las del sistema (el servidor local las lista y las sirve) y archivos que cargue
  el usuario.
- **Toda fuente usada en el documento se incrusta automáticamente** en `assets/` del
  `.vct`, para que el archivo sea autocontenido y el MCP/servidor puedan renderizar y
  exportar sin el editor. (Uso personal: el licenciamiento no es un bloqueo en el MVP.)
- El layout de texto (shaping, saltos de línea, medidas) vive en **core**, con una
  librería de fuentes propia, no en Canvas: así pantalla, preview del MCP y exportación
  dan exactamente el mismo resultado.
- La exportación convierte o incrusta el texto (a criterio del constructor) siempre que
  coincida con pantalla.

### Importación

- PDF: elegir página → nodo `reference` con el PDF original en `assets/`, renderizado
  a la escala correcta en mm. Se puede ocultar, bloquear y cambiar opacidad.
- Imágenes PNG/JPG: nodo `image` con el archivo en `assets/`.

### Exportación

- **PDF vectorial**, tamaño de página en mm exacto, imágenes incrustadas, texto fiel.
  Los colores CMYK se escriben como DeviceCMYK con sus valores exactos; los RGB como
  DeviceRGB. Las imágenes van en RGB.
  Las capas `reference` no se exportan por defecto.
- **SVG**, con las mismas reglas.
- **PNG** con DPI elegible.
- Los exportadores viven en core para que el MCP pueda exportar sin el editor.

### Servidor local y puente con el editor

Un navegador no puede escuchar puertos ni leer rutas arbitrarias del disco, así que hay
un **servidor local Node** (`vector serve`, paquete `server/` que usa core):

- Sirve la app del editor en `localhost`.
- Hace todo el I/O de archivos `.vct` (abrir, guardar, autosave a disco junto al
  archivo, p. ej. `archivo.vct.autosave`), importación y exportación.
- Aloja un hub WebSocket al que se conectan **el editor y el servidor MCP** como clientes.
- Es la pieza que Tauri reemplazaría más adelante.

Reglas de autoridad sobre el documento:

- Si un `.vct` está abierto en el editor, **el editor es la autoridad**: los comandos del
  MCP se reenvían al editor por el hub, se aplican con el sistema de comandos (visibles
  y deshacibles) y el editor responde con el resultado.
- Si no está abierto en el editor, el servidor local opera sobre el archivo con core.
- `save_document` desde el MCP sobre un documento abierto le pide al editor que guarde
  (mismo camino que Ctrl+S). Nunca se escribe en disco un archivo abierto en el editor
  por fuera de él.
- El servidor sabe qué rutas tiene abiertas el editor porque el editor las registra al
  conectarse/abrir.

> **Cambio del 2026-12-14 (plan 3a): la autoridad pasa al servidor.** Las reglas de arriba quedan
> reemplazadas. El `Workspace` del servidor local es la autoridad sobre todo documento abierto:
> tiene el documento, el historial de deshacer y el autosave. El editor y el MCP son clientes
> iguales del hub: mandan operaciones (`commands`, `undo`, `save`…), se suscriben a una ruta y
> reciben un evento por cada cambio; el editor entonces pide el estado (`state`). Durante un
> arrastre el editor aplica los comandos localmente solo para la vista previa y los manda en una
> sola operación al soltar (una entrada de deshacer). Las ediciones de Claude siguen siendo
> visibles en vivo y deshacibles desde el editor (Ctrl+Z), porque el historial es uno solo.
>
> **Motivo:** con el editor como autoridad, el documento viviría en una pestaña del navegador: al
> cerrarla o recargarla se habría perdido el estado en memoria, el hub tendría que reenviar cada
> operación del MCP y esperar al editor (timeouts, registros, conflictos de `opened`), y habría
> dos implementaciones de las reglas operación → comandos (la del servidor y la que habría
> necesitado el navegador). Ese diseño nunca se construyó: del plan 2 solo existía el reenvío del
> hub. Con el servidor como autoridad hay un solo lugar que edita, guarda y autoguarda,
> el MCP funciona igual con o sin editor abierto, y el editor se reconecta y recarga el estado sin
> perder nada. Sigue valiendo que nunca se escribe en disco un documento abierto por fuera del
> `Workspace`.

### Servidor MCP

- Proceso Node por stdio, lanzado por el cliente de IA (Claude Code). Se conecta al hub
  del servidor local; si el servidor local no está corriendo, opera directo sobre
  archivos con core (sin editor en vivo).
- Herramientas MCP (mínimo):
  - `open_document`, `save_document`, `new_from_template`
  - `get_document_summary` (árbol con ids, nombres, tipos, bounds, variables)
  - `get_node`, `create_node`, `update_node`, `delete_node`, `group_nodes`, `reorder_node`
  - `list_variables`, `set_variable`, `bind_variable`
  - `render_preview` (PNG del documento o de un nodo, para que la IA vea el resultado)
  - `export` (pdf/svg/png a una ruta)
- Validación de entradas contra el esquema del modelo; errores claros (id inexistente,
  tipo inválido).

### Calidad

- Tests unitarios en core: modelo, comandos/undo, variables, serialización y
  migraciones `.vct`, geometría (bounds, hit-testing de Bézier).
- Test de ida y vuelta: guardar → abrir → documento idéntico.
- Test de exportación: dimensiones del PDF en mm coinciden con la página.
- Test de exportación CMYK: un color `cmyk(0,0,0,100)` sale en el PDF como DeviceCMYK
  `0 0 0 1`, sin pasar por RGB.

## Decisiones del usuario

- Stack web en TypeScript (con Tauri como opción futura).
- Formato propio, extensión `.vct`, zip con JSON.
- PDF: calcar ahora, diseñado para poder convertir a editable después.
- MVP: herramientas básicas con sus ediciones, parametrización, importar PDF, exportar.
- Impresión en imprenta, corte a mano: la línea de troquel es un trazo común.
- Modo de color por documento RGB o CMYK (básico, sin perfiles ICC); colores CMYK
  exactos en el PDF, imágenes en RGB. Gestión de color completa queda para después.

## Decisiones propias (corregibles)

- Monorepo `core` / `editor` / `server` / `mcp`, con core sin dependencias de DOM.
- Servidor local Node como puente e I/O; el editor es la autoridad sobre documentos abiertos.
- Fuentes usadas se incrustan siempre; layout de texto en core.
- Imágenes enlazadas por defecto `fill`; texto enlazado por defecto `shrink`.
- Unidades internas en mm.
- Conversión RGB↔CMYK con fórmula simple; el PDF lleva el color en el espacio del documento.
- Variables con bindings e interpolación `{{nombre}}`.
- Un documento = una página; exportación por lotes fuera del MVP.
- Chromium como navegador objetivo.

## Queda a criterio del constructor

- Framework de UI para paneles, librerías concretas (zip, PDF de lectura y escritura,
  esquema/validación), herramienta de build y test runner.
- Estilo visual del editor.
- Formato exacto de IDs y detalles internos de serialización.
