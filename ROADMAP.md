# Vector — Roadmap

Editor vectorial propio (estilo Illustrator) con MCP, para reemplazar Affinity en Linux
al diseñar plantillas de cajas tipo Funko. Diseño completo:
[`docs/superpowers/specs/2026-12-13-vector-mvp-design.md`](docs/superpowers/specs/2026-12-13-vector-mvp-design.md).

## Etapas

| Etapa | Qué incluye | Estado |
|---|---|---|
| **Plan 1 — Núcleo** (`@vector/core`) | Modelo de documento, comandos + deshacer/rehacer, geometría, texto con fuentes embebidas, variables, formato `.vct`, exportación SVG y PDF CMYK | ✅ Terminado, en `main` (2026-12-13) |
| **Plan 2 — Servidor + MCP** | Render a PNG; servidor local en Node (archivos, sirve el editor, puente WebSocket); servidor MCP para que la IA abra, edite y exporte; importar PDF como capa de referencia para calcar | ✅ Terminado (2026-12-14) |
| **Plan 3 — Editor visual** | Herramientas (seleccionar, nodos, rectángulo, elipse, línea, pluma, texto, mano/zoom), panel de propiedades, capas, variables, atajos, copiar/pegar | ⏭️ Siguiente — plan por escribir |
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

## Para retomar

- **Próximo paso:** escribir el plan 3 (el editor visual) en `docs/superpowers/plans/`, partiendo del diseño.
- **Pendientes para el plan 3:**
  - sacar las reglas puras operación → comandos de `session.ts`/`protocol.ts` (que usa `node:path`)
    a `@vector/core` o a un módulo compartido, antes de que el editor del navegador las necesite;
  - el editor debe seguir las notas del protocolo del hub, en el docblock de
    `packages/server/src/hub.ts` (`hello`, `opened`/`registered`/`conflict`, `closed`, timeouts);
  - el editor debe respetar `force` y `overwrite` en `save` (el hub se los reenvía tal cual) y
    mostrarle al usuario `FILE_CHANGED`/`FILE_EXISTS` en vez de tragárselos;
  - normalizar rutas con `realpath`: hoy un symlink o una ruta escrita con otras mayúsculas
    (en sistemas de archivos que no las distinguen) esquiva el registro del hub;
  - un lock del documento entre procesos o un archivo de descubrimiento del hub (hoy dos procesos
    sin servidor solo se enteran al guardar, con `FILE_CHANGED`);
  - volver a local ante `HUB_UNAVAILABLE`, una vez que el re-registro del editor verifique el
    archivo en disco (hasta entonces el cambio al hub es definitivo);
  - el `maxPx` de 16384 del export PNG puede pedir ~1 GiB de RAM: bajar el tope o renderizar por
    franjas;
  - la entrada de deshacer `embedFonts` que crea `save`/`export` (ensucia el historial y el
    documento queda "sin guardar" si el guardado falla);
  - los menores diferidos de la revisión final del plan 2:
    [`docs/superpowers/reviews/2026-12-13-vector-server-mcp-final-review.md`](docs/superpowers/reviews/2026-12-13-vector-server-mcp-final-review.md);
  - y los heredados del núcleo:
    [`docs/superpowers/reviews/2026-12-13-vector-core-final-review.md`](docs/superpowers/reviews/2026-12-13-vector-core-final-review.md),
    sección *Resolution*.
- **Forma de trabajo:** el plan se ejecuta con subagentes, pero cada tarea arranca solo
  cuando el usuario lo dice. Paquetes siempre con **pnpm**.

## Cómo usarlo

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
```
