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
  - los menores diferidos de la revisión final (plan 2) y los heredados del núcleo:
    [`docs/superpowers/reviews/2026-12-13-vector-core-final-review.md`](docs/superpowers/reviews/2026-12-13-vector-core-final-review.md),
    sección *Resolution*.
- **Forma de trabajo:** el plan se ejecuta con subagentes, pero cada tarea arranca solo
  cuando el usuario lo dice. Paquetes siempre con **pnpm**.

## Cómo usarlo

- **Servidor:** `pnpm vector serve [--port N]` (puerto por defecto 7431, o `VECTOR_PORT`). Sirve el
  editor y el hub WebSocket.
- **MCP:** Claude Code toma `.mcp.json` solo al abrir el proyecto y pide aprobación la primera vez.
- **Con o sin servidor:** el MCP funciona sin el servidor (edita los archivos directamente) y pasa
  a usarlo si aparece uno.
- **Autosave:** los cambios sin guardar se autoguardan en `<archivo>.autosave`; al abrir, si
  quedó uno, `open_document` falla con `RECOVERY_AVAILABLE` y se elige `recover:true` (recuperar) o
  `recover:false` (descartar).

## Comandos

```bash
pnpm install
pnpm test        # toda la suite
pnpm typecheck
```
