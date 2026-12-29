# Vector — Roadmap

Editor vectorial local-first (estilo Illustrator) con colaboración IA vía MCP, app de escritorio (Linux, macOS y Windows) y Vector Cloud personal.

## Próximas etapas

| Etapa | Qué incluye | Estado |
|---|---|---|
| **Plan 5 — Pulido de UI y flujo diario** | Propiedades vacío sin selección, nuevos iconos de herramientas (incl. Pluma), snap compacto (imán objetos/página + imán cuadrícula independiente) y Distribuir según selección u hoja | ⏳ Planificado |
| **Plan 6 — Relleno/Trazo interactivo, Modos de dibujo y Panel de Color/Paletas** | Widget estilo Illustrator en la toolbar (activo, swap, B/N, sólido/degradado/ninguno, dibujar adelante/atrás/dentro) + sección Color & Paletas con picker circular/rectangular/triangular y HEX/RGB/HSL/CMYK | ⏳ Planificado |
| **Plan 7 — Modos de fusión (Blend Modes)** | Modos de fusión en capas y objetos (Multiplicar, Aclarar/Trama, Superponer, Diferencia, etc.) en Canvas 2D, SVG, PDF (`/ExtGState`), UI y MCP | ⏳ Planificado |
| **Plan 8 — Herramientas de dibujo libre, selección y medición** | Pincel vectorial (`B`), Selección por Lazo (`Q`), Goma/Borrador (`Shift+E`) y Herramienta de Medidas (estilo Illustrator) | ⏳ Planificado |
| **Plan 9 — Herramientas vectoriales avanzadas** | Shape Builder (`Shift+M`), Transformación libre / Distorsión / Perspectiva (`E`) y Fusión / Blend (`W`) entre figuras | ⏳ Planificado |
| **A futuro** | Exportación por lotes con Variables (CSV/JSON), capas no imprimibles / guía de troquel, marcas de registro, importar PDF → objetos editables, importar `.ai` | Sin plan |

---

## Detalle por etapa

### Plan 5 — Pulido de UI y flujo diario
1. **Propiedades sin selección:** dejar la sección `Propiedades` vacía (sin repetir los datos del documento/hoja que ya muestra la barra de contexto superior) cuando no hay objetos seleccionados.
2. **Renovación de iconos de herramientas:** mejorar el set de iconos de la barra de herramientas (`Toolbar.tsx`) con un trazo consistente y más reconocible, reemplazando especialmente el icono de **Pluma** (actualmente un rombo) por una punta de pluma clásica.
3. **Snap compacto + ajuste a cuadrícula independiente:** resumir `"Ajustar a: objetos · página"` a un botón compacto con icono de **imán**, y agregar un segundo botón independiente con icono para **ajustar a la cuadrícula (grid)**.
4. **Distribuir según selección u hoja:** extender `distributeCommands` en `@vector/core` y `AlignSection.tsx` para que la distribución horizontal y vertical respete el selector **Según selección / Según hoja** (permitiendo distribuir elementos tanto entre sí como respecto a la mesa/hoja activa).

### Plan 6 — Widget Relleno/Trazo interactivo, Modos de dibujo y Panel de Color/Paletas
1. **Control interactivo Relleno / Trazo en la toolbar (abajo-izquierda, estilo Illustrator):**
   - Swatches clicables de **Relleno** (arriba-izquierda) y **Trazo** (abajo-derecha) para elegir cuál está activo (`X` alterna).
   - **Intercambiar relleno y trazo** (`Shift+X`, flecha curva).
   - **Colores base blanco/negro** (`D`: relleno blanco, trazo negro).
   - **Selector rápido de tipo:** Color sólido (`,`), Degradado (`.`) y Ninguno (`/`).
   - **Modos de dibujo (`Shift+D`):** *Dibujar normal* (adelante), *Dibujar detrás* (atrás en la capa/debajo) y *Dibujar dentro* (recorta automáticamente dentro de la figura seleccionada).
2. **Sección Color y Paletas (`SideDock` + menú `Ventana`):**
   - **Color picker inline multi-modo:** conmutador entre selector **Circular (rueda)**, **Rectangular** y **Triangular**, sincronizado en vivo con el Relleno o Trazo activo.
   - **Valores editables:** `HEX`, `RGB`, `HSL` (y `CMYK` según el modo del documento) con sliders e inputs numéricos.
   - **Paletas / Muestras (Swatches):** colores usados en el documento, paletas predefinidas y biblioteca de muestras personalizadas del usuario.

### Plan 7 — Modos de fusión de capa y objeto (Blend Modes)
- Agregar `blendMode` en capas y objetos de `@vector/core` (`normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `color-dodge`, `color-burn`, `hard-light`, `soft-light`, `difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity`).
- Soporte completo en:
  - Render Canvas 2D (`globalCompositeOperation`).
  - Exportación SVG (`mix-blend-mode`).
  - Exportación PDF (`/ExtGState` con `/BM`).
  - Controles en `Propiedades` y `Capas`, y soporte en herramientas MCP.

### Plan 8 — Herramientas de dibujo libre, selección y medición
- **Selección por Lazo (`Q`):** trazo libre para seleccionar objetos (o nodos específicos cuando se edita un trazado).
- **Pincel (`B`):** dibujo vectorial a mano alzada con suavizado y ajuste automático a curvas Bézier cúbicas.
- **Goma / Borrador (`Shift+E`):** borrado vectorial por sustracción booleana (`booleanSubpaths`) sobre el área barrida.
- **Herramienta de Medidas (Regla):** medir entre dos puntos con snap a nodos/bordes/centros mostrando `ΔX`, `ΔY`, distancia en `mm` y ángulo en tiempo real (estilo Illustrator).

### Plan 9 — Herramientas vectoriales avanzadas
- **Creador de formas / Shape Builder (`Shift+M`):** detección interactiva de regiones cerradas a partir de la selección (reutilizando `divideSubpaths`), arrastrar para unir regiones y `Alt` + clic/arrastre para eliminar regiones.
- **Transformación libre / Distorsión / Perspectiva (`E`):** mover esquinas independientemente (distorsión libre, perspectiva simétrica, sesgado) proyectando vértices y manijas Bézier.
- **Fusión / Blend (`W`):** interpolar pasos intermedios (por cantidad o distancia) entre dos o más formas interpolando geometría, relleno, trazo y opacidad, editable y expandible a trazados.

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
