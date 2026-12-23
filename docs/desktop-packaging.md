# Empaquetado y distribución de Vector Desktop

Vector Desktop (`packages/desktop`) empaqueta Electron + el editor (`@vector/editor`) + el servidor local compilado (`@vector/server`) + MCP (`@vector/mcp`) y sus dependencias nativas en instaladores autocontenidos que funcionan **sin requerir Node.js ni pnpm instalados** en la PC del cliente.

---

## Comandos de compilación

### Uso local / desarrollo en tu PC

```bash
pnpm build                 # compila server, mcp, editor y desktop
pnpm desktop               # abre Vector Desktop
pnpm desktop:install-linux # instala ~/.local/share/applications/Vector.desktop y asocia .vct / .vctt
```

### Generar instaladores distribuibles (`packages/desktop/release/`)

```bash
pnpm package:linux         # genera Vector-<ver>-x64.AppImage y vector_<ver>_amd64.deb
pnpm package:linux:dir     # genera solo la carpeta desempaquetada (rápido para probar)
pnpm package:mac           # genera Vector-<ver>-arm64.dmg / x64.dmg y .zip (ejecutar en macOS)
pnpm package:win           # genera Vector-Setup-<ver>-x64.exe (NSIS, ejecutar en Windows)
```

---

## Cómo funciona la arquitectura empaquetada

1. **Staging autocontenido (`packages/desktop/scripts/stage.mjs`):**
   - `stage/app/` → `app.asar` mínimo (`main.mjs` + `preload.cjs`).
   - `stage/resources/` → `extraResources` descomprimidos junto a la app:
     - `editor/` — build estático de Vite.
     - `server/` — bundle ESM con code-splitting (`dist/`), perfiles ICC (`assets/icc/`), `pty-helper.py` y `node_modules/` de producción desplegados con `pnpm deploy --prod`.
     - `mcp/` — bundle ESM de `@vector/mcp` y sus dependencias de producción.
     - `skills/vector/` — skill de IA para instalación MCP en 1 clic.
2. **Vector Cloud desacoplado sin requerir Node.js:**
   - En equipos con `node` instalado, `CloudServiceManager` ejecuta el daemon liviano con `node` (`~60 MB`).
   - En equipos de clientes sin Node.js, usa automáticamente el propio binario de Electron con `ELECTRON_RUN_AS_NODE=1` para correr `resources/server/dist/cli.mjs cloud`.
3. **Asociaciones de archivo:**
   - `.vct` (`application/x-vector-document`) y `.vctt` (`application/x-vector-template`) quedan declaradas en `packages/desktop/electron-builder.yml` para Linux, macOS y Windows.

---

## Firma de código y actualizaciones automáticas (para lanzamiento comercial)

- **macOS (Notarización):** definí `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` y `APPLE_TEAM_ID` en CI (GitHub Actions con runner `macos-latest`).
- **Windows (Authenticode):** definí `CSC_LINK` y `CSC_KEY_PASSWORD` (o proveedor cloud HSM) en runner `windows-latest`.
- **Auto-updates:** agregá `electron-updater` en `packages/desktop` y un bloque `publish: [{ provider: github, owner: ..., repo: ... }]` en `electron-builder.yml` para publicar releases firmadas y actualizar clientes automáticamente.
