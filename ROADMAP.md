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
| **Plan 3c — Editor visual, lo que falta** | Preferencias, menús contextuales, reordenar capas arrastrando y los pendientes de abajo | ⏭️ Siguiente — plan escrito ([`docs/superpowers/plans/2026-12-15-vector-editor-polish.md`](docs/superpowers/plans/2026-12-15-vector-editor-polish.md)) |
| **Después del MVP** | PDF importado → objetos editables; perfiles ICC (FOGRA39); sangrado y marcas de corte; exportación por lotes; booleanas; app de escritorio (Tauri); importar SVG/AI | Sin plan |

## Plan 2 — qué entregó

- `@vector/server`: `Workspace` (sesiones por archivo, deshacer/rehacer, autosave y recuperación),
  render a PNG, exportación PDF/SVG/PNG, importación de imágenes y de PDF como capa de referencia,
  y el hub local (HTTP + WebSocket `/hub`) que enruta las operaciones al editor o al `Workspace`.
- `@vector/mcp`: 22 herramientas MCP (archivo, lectura, edición, variables, historial, render,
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
- **Después de 3b — rectángulos en Nodos:** la herramienta Nodos (A) edita los rectángulos sin
  enlaces de tamaño directamente (se convierten a trayecto con el primer cambio) y redondea sus
  esquinas arrastrando los tiradores circulares (solo las esquinas con nodo seleccionado, o las
  cuatro).
  - Pendientes: tiradores de esquina en trazados (opción B), en elipses, y convertir rectángulos
    con enlaces de tamaño.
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

## Para retomar

- **Próximo paso:** ejecutar el plan 3c ([`docs/superpowers/plans/2026-12-15-vector-editor-polish.md`](docs/superpowers/plans/2026-12-15-vector-editor-polish.md)), tarea por tarea (Task 1 → Task 10).
- **Siguiente: plan 3c.** Pendientes:
  - Preferencias: paso de las flechas configurable, cuadrícula configurable (tamaño) y lo de
    Configuración que se dejó afuera en 3a (otras unidades que no sean mm, idioma inglés, autosave en
    la carpeta de la app y "pedir confirmación antes de cada edición de Claude", porque contradicen
    decisiones del diseño o necesitan su propio diseño);
  - menús contextuales (clic derecho) en el lienzo, en los objetos y en el panel de capas (pedido
    del usuario), y atajos para desplazarse por el lienzo;
  - reordenar capas y objetos arrastrando en el panel de capas;
  - el lock del documento entre procesos (o un archivo de descubrimiento del hub): dos procesos
    sin servidor solo se enteran al guardar, con `FILE_CHANGED`;
  - la entrada de deshacer `embedFonts` que crean `save`/`export` (ensucia el historial y el
    documento queda "sin guardar" si el guardado falla);
  - soltar un PDF sobre el lienzo;
  - continuar un trazado abierto con la pluma;
  - fuentes cargadas por el usuario;
  - de antes, siguen abiertos: volver a local ante `HUB_UNAVAILABLE`; el tope de 16384 px del export
    PNG (~1 GiB de RAM); los menores diferidos de las revisiones finales del plan 2
    ([`docs/superpowers/reviews/2026-12-13-vector-server-mcp-final-review.md`](docs/superpowers/reviews/2026-12-13-vector-server-mcp-final-review.md))
    y del núcleo
    ([`docs/superpowers/reviews/2026-12-13-vector-core-final-review.md`](docs/superpowers/reviews/2026-12-13-vector-core-final-review.md),
    sección *Resolution*).
- **Forma de trabajo:** el plan se ejecuta con subagentes, pero cada tarea arranca solo
  cuando el usuario lo dice. Paquetes siempre con **pnpm**.

## Cómo usarlo

- **Editor:** `pnpm editor:build && pnpm vector serve` y abrir `http://127.0.0.1:7431` en Chromium.
  Mientras se trabaja en el editor, `pnpm --filter @vector/editor dev` lo reconstruye solo.
- **Servidor:** `pnpm vector serve [--port N]` (puerto por defecto 7431, o `VECTOR_PORT`). Sirve el
  editor y el hub WebSocket.
- **MCP:** Claude Code toma `.mcp.json` solo al abrir el proyecto y pide aprobación la primera vez.
- **Puerto propio:** si usás `--port N` o `VECTOR_PORT`, poné también
  `"env": {"VECTOR_PORT": "N"}` en la entrada del servidor en `.mcp.json`. Si no, el MCP no encuentra
  el servidor y trabaja directo sobre los archivos.
- **Con o sin servidor:** el MCP funciona sin el servidor (edita los archivos directamente) y pasa
  a usarlo si aparece uno. El cambio es de ida: si después el servidor se detiene, el MCP responde
  `HUB_UNAVAILABLE` hasta que lo vuelvas a iniciar (mismo puerto) o reinicies el MCP (`/mcp`).
- **Dos sesiones de Claude sobre el mismo archivo, sin servidor:** no se coordinan mientras editan,
  pero al guardar se detecta `FILE_CHANGED` (otro proceso guardó el archivo) y no se pisa nada: se
  cierra y se vuelve a abrir para ver la otra versión, o se guarda con `force:true` para
  sobrescribirla. `saveAs` sobre un archivo existente falla con `FILE_EXISTS` salvo `overwrite:true`.
- **Autosave:** los cambios sin guardar se autoguardan en `<archivo>.autosave`; al abrir, si
  quedó uno, `open_document` falla con `RECOVERY_AVAILABLE` y se elige `recover:true` (recuperar) o
  `recover:false` (descartar).

## Comandos

```bash
pnpm install
pnpm test        # toda la suite
pnpm typecheck
pnpm --filter @vector/editor e2e   # prueba punta a punta con /usr/bin/chromium (no entra en pnpm test)
```
