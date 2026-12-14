# Vector — Roadmap

Editor vectorial propio (estilo Illustrator) con MCP, para reemplazar Affinity en Linux
al diseñar plantillas de cajas tipo Funko. Diseño completo:
[`docs/superpowers/specs/2026-12-13-vector-mvp-design.md`](docs/superpowers/specs/2026-12-13-vector-mvp-design.md).

## Etapas

| Etapa | Qué incluye | Estado |
|---|---|---|
| **Plan 1 — Núcleo** (`@vector/core`) | Modelo de documento, comandos + deshacer/rehacer, geometría, texto con fuentes embebidas, variables, formato `.vct`, exportación SVG y PDF CMYK | ✅ Terminado, en `main` (2026-12-13) |
| **Plan 2 — Servidor + MCP** | Render a PNG; servidor local en Node (archivos, sirve el editor, puente WebSocket); servidor MCP para que la IA abra, edite y exporte; importar PDF como capa de referencia para calcar | ⏭️ Siguiente — plan por escribir |
| **Plan 3 — Editor visual** | Herramientas (seleccionar, nodos, rectángulo, elipse, línea, pluma, texto, mano/zoom), panel de propiedades, capas, variables, atajos, copiar/pegar | Plan por escribir |
| **Después del MVP** | PDF importado → objetos editables; perfiles ICC (FOGRA39); sangrado y marcas de corte; exportación por lotes; booleanas; app de escritorio (Tauri); importar SVG/AI | Sin plan |

## Para retomar

- **Próximo paso:** escribir el plan 2 en `docs/superpowers/plans/`, partiendo del diseño.
- **Pendientes heredados del núcleo** (entran en el plan 2):
  [`docs/superpowers/reviews/2026-12-13-vector-core-final-review.md`](docs/superpowers/reviews/2026-12-13-vector-core-final-review.md),
  sección *Resolution*. Entre ellos:
  - campo `exports` en el `package.json` del núcleo;
  - validar comandos con un esquema (hoy un comando mal formado da `TypeError`);
  - las fábricas usan RGB por defecto aunque el documento sea CMYK;
  - el servidor nunca debe extraer assets a disco usando la ruta del `.vct`.
- **Forma de trabajo:** el plan se ejecuta con subagentes, pero cada tarea arranca solo
  cuando el usuario lo dice. Paquetes siempre con **pnpm**.

## Comandos

```bash
pnpm install
pnpm test        # toda la suite
pnpm typecheck
```
