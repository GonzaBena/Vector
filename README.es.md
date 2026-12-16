<p align="center">
  <img src="packages/editor/public/icon-192.png" alt="Logo de Vector" width="84" />
</p>

<h1 align="center">Vector</h1>

<p align="center">
  <strong>Editor vectorial local-first con colaboración de IA en vivo (MCP), plantillas parametrizables (<code>.vctt</code>) y nube personal offline-first.</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Español</strong>
</p>

---

## Qué es Vector

Vector es un editor gráfico vectorial construido desde cero en TypeScript (React + HTML5 Canvas + Node.js) pensado para diseño de packaging y cajas listas para imprenta en **Linux y macOS**. Trabaja en **milímetros** exactos, soporta flujos **RGB y CMYK**, permite que asistentes de IA editen el documento abierto en vivo vía **Model Context Protocol (MCP)** con deshacer/rehacer completo, y sincroniza proyectos, plantillas globales y fuentes entre equipos mediante una **nube personal autoalojada** que sigue funcionando al 100 % sin internet.

---

## Características principales

### Editor visual (`@vector/editor`)
- **Dibujo vectorial y edición de trazados:** Selección, Nodos (`A`) con esquinas redondeables en vivo sobre rectángulos, Pluma Bézier continua (`P`), formas (Rectángulo, Elipse, Línea), herramienta Mesa de trabajo y Convertir a trayecto.
- **Tipografía y fuentes embebidas:** Edición de texto en el lienzo, escaneo nativo de fuentes en Linux (`fontconfig`) y macOS (escaneo de directorios con caché en disco), carga de fuentes de usuario (`.ttf`/`.otf`) e incrustación automática de fuentes en el archivo guardado.
- **Variables parametrizables:** Definí variables de documento (texto, color, número, imagen) y enlazalas a propiedades de objetos o marcadores `{{variable}}` dentro del texto para generar variantes en segundos.
- **Maquetación y precisión:** Reglas en milímetros, guías arrastrables, cuadrícula e imantado configurables, alinear y distribuir, máscaras de recorte, panel de capas con drag & drop, miniaturas y colores de etiqueta, paneles redimensionables/plegables e inputs numéricos con rueda y arrastre.
- **Importación y exportación:** Arrastrá o importá imágenes PNG/JPG y PDFs multipágina como capa de referencia bloqueada para calcar; exportá a **PDF**, **SVG** y **PNG**.
- **Atajos nativos:** Sistema completo de atajos con etiquetas automáticas `Ctrl` (Linux/Windows) y `⌘`/`⌥`/`⇧` (macOS).

### Colaboración con IA vía MCP (`@vector/mcp`)
- **28 herramientas MCP** para ciclo de vida de archivos, geometría de nodos, texto, variables, máscaras de recorte, historial (`undo`/`redo`), vista previa en PNG, exportación PDF/SVG/PNG y gestión de nube/plantillas.
- **Ediciones en vivo y deshacibles:** El `Workspace` del servidor es la única autoridad sobre los documentos abiertos: cualquier cambio que haga Claude u otro cliente MCP aparece al instante en el lienzo y se deshace con un solo `Ctrl/⌘+Z`.
- **Dos modos de transporte:**
  - **Local por `stdio`** (`pnpm vector-mcp`) para trabajo local y offline sin latencia.
  - **Remoto por Streamable HTTP** (`/api/cloud/mcp`) en tu servidor Linux, autenticado y estrictamente confinado dentro de `--cloud-dir`.

### Vector Cloud autoalojado y Plantillas globales (`.vctt`)
- **Local-first y 100 % offline:** Cada equipo corre su propia instancia local de `vector serve` para editar con latencia cero. Los proyectos de nube se guardan en caché local; si se corta internet, los cambios quedan en cola y al reconectar se valida con `SHA-256` (`409 CLOUD_CONFLICT`) ofreciendo 3 resoluciones seguras (*Sobrescribir la nube*, *Traer versión de la nube* o *Guardar como copia nueva*).
- **Plantillas globales (`.vctt`):** Mismo formato ZIP autocontenido que `.vct` (`document.json` + `assets/` embebidos + `preview.png`), replicado automáticamente en caché en todos tus equipos para usarlas incluso sin conexión. Abrir un `.vctt` crea un documento nuevo por defecto para evitar sobrescrituras accidentales.
- **Vinculación sin copiar tokens ni URLs:** Auto-descubrimiento por **Tailscale** y **red local LAN** (beacon UDP multicast). Soporta vinculación en **1 clic con Tailscale Serve** (`Tailscale-User-Login`) y **códigos temporales de 6 dígitos** por Wi-Fi.
- **Aislamiento estricto de red:** Al activar el servidor de nube en Linux (`--host 0.0.0.0`), los clientes de la red solo acceden a `/health` y `/api/cloud/*` autenticado; el editor local, el explorador de disco y el hub WebSocket quedan bloqueados exclusivamente a `127.0.0.1`.

---

## Arquitectura

```text
packages/
├── core/     Modelo de documento, comandos e historial inmutable, geometría Bézier,
│             layout de texto, variables, formato ZIP .vct/.vctt y export Canvas/SVG/PDF
├── server/   Autoridad Workspace (escritura atómica, autosave, locks entre procesos),
│             hub HTTP/WebSocket, fuentes (Linux y macOS), CloudStorage y CloudSyncManager
├── editor/   Editor visual React + Vite + Canvas 2D, menús, diálogos y galerías de nube
└── mcp/      28 herramientas MCP por stdio (local) y Streamable HTTP aislado (/api/cloud/mcp)
```

---

## Inicio rápido

### Requisitos
- Node.js 22+
- [pnpm](https://pnpm.io/)

### Instalar y ejecutar en local

```bash
git clone https://github.com/GonzaBena/Vector.git
cd Vector
pnpm install
pnpm editor:build
pnpm vector serve
```

Abrí **`http://127.0.0.1:7431`** en Chromium / Chrome / Safari.

Para desarrollar el editor con reconstrucción automática:
```bash
pnpm --filter @vector/editor dev
```

### Tests y verificación de tipos

```bash
pnpm typecheck
pnpm test
pnpm --filter @vector/editor e2e   # E2E con Playwright y Chromium del sistema
```

---

## Configurar Vector Cloud (PC Linux + MacBook)

La guía paso a paso completa (con `systemd --user` y `tailscale serve`) está en [`docs/vector-cloud-linux.md`](docs/vector-cloud-linux.md).

1. **En tu PC Linux:**
   ```bash
   pnpm vector serve --host 0.0.0.0 --cloud-dir ~/VectorCloud
   tailscale serve --bg 7431
   ```
2. **En tu MacBook (u otra PC):**
   ```bash
   pnpm vector serve
   ```
   Abrí `http://127.0.0.1:7431` → **Configuración › Nube…** — tu PC Linux aparece detectada automáticamente para conectar en **1 clic por Tailscale** o con **código de 6 dígitos por LAN**.

---

## Conectar Claude / MCP

- **Local por `stdio` (funciona offline, desde cualquier carpeta):**
  ```bash
  claude mcp add --scope user vector -- pnpm --dir /ruta/absoluta/a/Vector vector-mcp
  ```
- **Remoto por Streamable HTTP (sin instalar Vector en la otra PC):**
  ```bash
  claude mcp add --transport http vector https://<tu-pc-linux>.ts.net/api/cloud/mcp
  ```

---

## Documentación

- [`ROADMAP.md`](ROADMAP.md) — Etapas del proyecto y planes completados
- [`docs/superpowers/specs/2026-12-13-vector-mvp-design.md`](docs/superpowers/specs/2026-12-13-vector-mvp-design.md) — Especificación del núcleo y MVP
- [`docs/superpowers/specs/2026-12-16-vector-cloud-design.md`](docs/superpowers/specs/2026-12-16-vector-cloud-design.md) — Especificación de Vector Cloud y plantillas globales `.vctt`
- [`docs/vector-cloud-linux.md`](docs/vector-cloud-linux.md) — Guía de despliegue en Linux (`systemd` + Tailscale + MCP)
