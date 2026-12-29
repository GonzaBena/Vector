# Vector — Roadmap

Editor vectorial local-first (estilo Illustrator) con colaboración IA vía MCP, app de escritorio (Linux, macOS y Windows) y Vector Cloud personal.

## Próximas etapas

| Etapa | Qué incluye | Estado |
|---|---|---|
| **A futuro** | Exportación por lotes con Variables (CSV/JSON), capas no imprimibles / guía de troquel, marcas de registro, importar PDF → objetos editables, importar `.ai` | Sin plan |

---

## Detalle por etapa

### A futuro
- **Packaging y preimpresión:**
  - Exportación por lotes (Batch Export) con Variables (CSV / JSON) para generar múltiples variantes de PDF/PNG en 1 clic.
  - Capas marcables como "no imprimible / guía de troquel" y marcas de registro en PDF/X-4.
- **Importación avanzada:** importar PDF → objetos vectoriales editables; importar archivos `.ai`.

---

## Forma de trabajo y comandos

- Cada etapa arranca solo cuando el usuario lo indica. Gestión de paquetes siempre con **pnpm**.

```bash
pnpm install
pnpm typecheck
pnpm test                          # toda la suite
pnpm build                         # compila server, mcp, editor y desktop
pnpm desktop                       # abre la app de escritorio en desarrollo
pnpm package:mac                   # genera .dmg / .zip (macOS)
pnpm package:linux                 # genera .AppImage / .deb (Linux)
pnpm package:win                   # genera .exe (Windows)
pnpm --filter @vector/editor e2e   # prueba punta a punta con Chromium
```
