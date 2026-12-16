# Vector Cloud — Uso multi-PC (Linux + MacBook), nube propia y plantillas globales

**Fecha:** 2026-12-16 · **Estado:** Aprobado (extensión de plantillas confirmada: `.vctt`)

## Intención y por qué

Hoy Vector solo corre en la PC principal con Linux (escuchando en `127.0.0.1` y dependiendo de `fc-list`). El usuario también trabaja en una **MacBook** y quiere poder diseñar desde ambos equipos con el mismo flujo:

1. La PC principal (Linux) está encendida casi siempre, pero **internet no es 100% confiable**. No se puede depender de estar siempre conectado para abrir, editar o guardar.
2. Quiere un modelo estilo **Creality Cloud**, pero autoalojado en su PC Linux:
   - Poder trabajar y guardar **en local** en cualquiera de los dos equipos (incluso 100% offline).
   - Tener una **nube personal** alojada en la PC Linux donde guardar proyectos (`.vct`) accesibles desde ambos equipos.
   - Tener **plantillas globales** en la nube (y sincronizadas para uso offline) para crear cajas nuevas con las mismas plantillas en Linux y MacBook.
   - Mantener las **fuentes de usuario** disponibles en ambos equipos.

## Objetivos

- **Vector nativo en macOS:** correr `vector serve` y el editor en la MacBook sin depender de `fc-list`, con atajos y etiquetas acordes a macOS (`⌘`).
- **Arquitectura local-first:** el editor siempre habla con el servidor local (latencia cero, historial y autosave locales, inmune a cortes de internet).
- **PC Linux como servidor de nube personal:** un solo proceso `vector serve` que además de servir local puede activar el modo nube (`--cloud-dir`, `--host`, `--cloud-token`) accesible de forma segura por Tailscale (o LAN).
- **Proyectos locales y en la nube:** pestañas **Local** y **Mi Nube** en Abrir y Guardar, con miniaturas (`preview.png` que ya existe dentro de cada `.vct`).
- **Trabajo offline transparente:** los proyectos de la nube abiertos quedan en caché local; guardar sin internet guarda en local y los marca como *Pendiente de subir* para sincronizarlos al reconectar.
- **Detección segura de conflictos:** control optimista por hash (`SHA-256`) del archivo; nunca se pisa silenciosamente un cambio hecho en el otro equipo.
- **Plantillas globales (online y offline):** biblioteca compartida de plantillas con galería visual en `Nuevo` (`Ctrl/⌘+N`), acción `Guardar como plantilla global…`, y sincronización automática completa en caché local para que estén disponibles incluso sin internet.
- **Fuentes de usuario compartidas:** sincronización automática de `.ttf`/`.otf` subidas por el usuario entre la nube y cada equipo.
- **Descarga directa al exportar (opcional/útil en remoto):** mantener exportación al disco local de la máquina activa (como cada equipo corre su propio `vector serve`, exportar ya guarda directo en la MacBook).

## No objetivos (en esta etapa)

- Colaboración en tiempo real (edición simultánea del mismo documento desde Linux y MacBook al mismo segundo con CRDTs).
- Múltiples usuarios, cuentas, permisos por rol o exposición pública sin VPN/túnel.
- Empaquetado como app de escritorio nativa (Tauri/Electron) — queda para después; por ahora ambos equipos corren Node/pnpm.
- Sincronización delta a nivel de comandos individuales dentro de `.vct` (se sincroniza el archivo `.vct` completo con chequeo de hash).
- Historial ilimitado de versiones en la nube (solo versión actual + protección de conflictos).

## Anti-objetivos (sería un fracaso aunque funcione)

- Perder cambios hechos en la MacBook si internet se corta en medio de una sesión o al apretar `⌘+S`.
- Pisar silenciosamente un archivo modificado en la PC Linux al reconectar la MacBook (o viceversa).
- Generar archivos basura sincronizados (`.autosave`, `.vct.lock`) dentro de la carpeta de nube.
- Exponer todo el filesystem de la PC Linux a la red: la API de nube **solo** puede leer y escribir dentro de `--cloud-dir`.
- Romper el flujo actual de un solo PC: sin configurar la nube, Vector debe comportarse exactamente igual que hoy.

## Enfoques considerados

1. **A. Solo nube remota (navegador en MacBook → `vector serve` en Linux).**
   - Muy simple de implementar, pero falla apenas se corta internet o si la MacBook sale sin conexión. Descartado como solución principal.
2. **B. Vector independiente en cada PC + Syncthing/Drive externo.**
   - Funciona offline, pero no da galería de proyectos/plantillas en la UI, depende de excluir `.lock`/`.autosave` manualmente y los conflictos aparecen como archivos duplicados confusos en disco.
3. **C. Local-first + Nube propia en PC Linux (elegido).**
   - Ambos equipos corren `vector serve` local (velocidad instantánea y 100% offline). La PC Linux además expone `/api/cloud/*` sobre Tailscale/LAN. Vector maneja su propia caché offline, sincroniza plantillas y fuentes en segundo plano, y resuelve conflictos en la UI con el mismo modelo mental que Creality Cloud.

---

## Arquitectura general

```text
MacBook (offline o online)                        PC Linux (siempre encendida)
┌─────────────────────────────────┐               ┌──────────────────────────────────┐
│ Navegador (@vector/editor)      │               │ Navegador (@vector/editor)       │
│   ↕ WS local 127.0.0.1:7431     │               │   ↕ WS local 127.0.0.1:7431      │
│ @vector/server (local)          │               │ @vector/server (local + nube)    │
│  ├─ Workspace (archivos locales │               │  ├─ Workspace                    │
│  │   + caché de nube)           │               │  ├─ /api/cloud/* (autenticado)   │
│  ├─ CloudClient (HTTP + cola)   │ ──Tailscale──▶│  └─ ~/VectorCloud/               │
│  └─ cloud-cache/                │   (HTTPS/LAN) │      ├─ projects/                │
│      ├─ index.json              │               │      ├─ templates/               │
│      ├─ projects/               │               │      ├─ fonts/                   │
│      ├─ templates/              │               │      └─ .meta/ (índices/thumbs)  │
│      └─ fonts/                  │               └──────────────────────────────────┘
└─────────────────────────────────┘
```

- En la **PC Linux**, el propio editor local puede apuntar directo a su carpeta `--cloud-dir` (o usar el mismo `CloudClient` contra `127.0.0.1`, manteniendo un único camino de código sin casos especiales).
- En la **MacBook**, `CloudClient` se conecta a la URL configurada (ej. `https://pc-linux.<tailnet>.ts.net` o `http://100.x.y.z:7431`) con un token `Bearer`.

---

## Diseño por etapas

### Etapa 1 — Soporte nativo en macOS

Cambios mínimos para que `pnpm vector serve` y el editor funcionen igual de bien en macOS que en Linux:

1. **Fuentes del sistema en macOS ([`packages/server/src/fonts/system.ts`](../../../packages/server/src/fonts/system.ts)):**
   - Si `process.platform === "darwin"` (o si `fc-list` no está disponible con `ENOENT`), escanear recursivamente los directorios estándar de macOS:
     - `/System/Library/Fonts`
     - `/Library/Fonts`
     - `~/Library/Fonts`
   - Filtrar `.ttf` y `.otf` y extraer `{ family, weight, style }` usando `FontLibrary` de `@vector/core` (reutilizando la misma lógica que `scanUserFonts`), con una caché liviana en disco (`~/.cache/vector/fonts-cache.json` invalidada por `mtime` de directorios) para que el arranque en Mac no demore varios segundos escaneando cientos de fuentes.
   - Si fallara el escaneo del sistema, degradar con aviso a `userFontsDir` en vez de abortar el arranque del servidor.
2. **Etiquetas de atajos en macOS (`@vector/editor`):**
   - Los eventos ya aceptan `e.ctrlKey || e.metaKey`. Agregar un helper `isMac` para mostrar `⌘` / `⌥` / `⇧` en lugar de `Ctrl+` / `Alt+` en menús, tooltips y el diálogo de Atajos de teclado.
3. **Verificación:** correr `pnpm test`, `pnpm typecheck` y levantar `vector serve` en macOS (con pruebas unitarias del escáner de directorios sin `fc-list`).

---

### Etapa 2 — Servidor Nube en `@vector/server` (PC Linux)

#### Flags de CLI ([`packages/server/src/cli.ts`](../../../packages/server/src/cli.ts)) y entorno
- `--host <ip>` (o `VECTOR_HOST`, por defecto `127.0.0.1`): permite escuchar en una IP específica (ej. la IP de Tailscale `100.x.y.z` o `0.0.0.0`).
- `--allowed-host <host>` (repetible, o `VECTOR_ALLOWED_HOSTS` separado por comas): además de `127.0.0.1` y `localhost`, permite los hosts/dominios autorizados (ej. `pc-linux.tail1234.ts.net`, `100.64.0.5:7431`).
- `--cloud-dir <dir>` (o `VECTOR_CLOUD_DIR`): activa el almacenamiento de nube en esa carpeta (ej. `~/VectorCloud`). Si no se pasa, `/api/cloud/*` responde `404` y el servidor funciona solo en modo local como hoy.
- `--cloud-token <token>` (o `VECTOR_CLOUD_TOKEN` o archivo `--cloud-token-file`): token secreto requerido para acceder a `/api/cloud/*` desde fuera de `127.0.0.1` (y obligatorio si `--host` no es loopback).

#### Estructura en disco de `--cloud-dir`
```text
~/VectorCloud/
  projects/           # Proyectos .vct (soporta subcarpetas opcionales, ej. funko/tete.vct)
  templates/          # Plantillas globales .vctt (mismo formato ZIP que .vct)
  fonts/              # Fuentes de usuario compartidas (.ttf, .otf)
```

- **Seguridad de rutas:** toda ruta relativa recibida en la API se valida estrictamente (sin `..`, sin symlinks que escapen de `realpath(cloudDir)`, sin archivos ocultos `.`, solo extensiones permitidas).
- **Escritura atómica:** todas las subidas usan `writeAtomic` (`.tmp` + `rename`) y nunca se guardan `.autosave` ni `.vct.lock` en `cloudDir`.
- **Control de versiones optimista:** el `hash` de cada archivo es el `SHA-256` hexadecimal de sus bytes en disco.

#### API HTTP de Nube (`/api/cloud/*`)
Todas las rutas requieren `Authorization: Bearer <token>` (cuando hay token configurado).

| Método y ruta | Propósito |
|---|---|
| `GET /api/cloud/health` | Verifica conectividad, versión del servidor y si el token es válido. |
| `GET /api/cloud/items?kind=project\|template` | Lista proyectos o plantillas: `[{ id, name, folder, kind, hash, size, mtimeMs, widthMm, heightMm, colorMode, hasPreview }]`. |
| `GET /api/cloud/items/:kind/:id` | Descarga los bytes del archivo + header `ETag: "<hash>"`. |
| `GET /api/cloud/items/:kind/:id/preview` | Devuelve el `preview.png` embebido en el ZIP (`image/png`, cacheable por `ETag: "<hash>"`). |
| `PUT /api/cloud/items/:kind/:id` | Sube bytes del archivo. Acepta header opcional `If-Match: "<baseHash>"` (o `If-None-Match: "*"` para creación). Si el archivo en disco tiene otro hash, responde `409 Conflict` con `{ code: "CLOUD_CONFLICT", serverHash, serverMtimeMs }`. Devuelve `{ hash, size, mtimeMs }`. |
| `POST /api/cloud/items/:kind/:id/rename` | Renombra o mueve dentro del mismo `kind` (con chequeo de colisión `409 FILE_EXISTS`). |
| `DELETE /api/cloud/items/:kind/:id` | Borra el archivo (acepta `If-Match` opcional para no borrar una versión más nueva). |
| `GET /api/cloud/fonts` | Lista fuentes de usuario en `fonts/`: `[{ name, family, weight, style, hash, size }]`. |
| `GET /api/cloud/fonts/:name` | Descarga los bytes de una fuente. |
| `PUT /api/cloud/fonts/:name` | Sube una fuente de usuario (`.ttf`/`.otf`, máx. 15 MB, validada con `FontLibrary`). |

> Nota sobre metadatos (`widthMm`, `heightMm`, `colorMode`, `preview.png`): el servidor cachea en memoria (indexado por `path + mtimeMs + size`) el encabezado ligero leído del ZIP para que `GET /api/cloud/items` responda en milisegundos sin descomprimir todos los archivos en cada consulta.

#### Operación como servicio en Linux
Documentar una unidad `systemd --user` (`~/.config/systemd/user/vector-cloud.service`) para que la PC Linux arranque `vector serve` automáticamente con `--host`, `--cloud-dir` y `--cloud-token-file`, junto con la configuración recomendada de **Tailscale** (`tailscale serve` o IP Tailnet directa).

---

### Etapa 3 — Cliente de Nube, Caché Offline, Plantillas Globales y UI

#### Configuración en cada equipo
Archivo `$XDG_CONFIG_HOME/vector/cloud.json` (editado desde `Configuración › Nube…` en la UI):
```json
{
  "enabled": true,
  "url": "https://pc-linux.tail1234.ts.net",
  "token": "…",
  "autoSync": true
}
```
*(En la PC Linux donde corre la nube, puede apuntar a `http://127.0.0.1:7431` con su token, o usar el mismo `--cloud-dir` directamente.)*

#### Caché local y estado offline (`CloudSyncManager` en `@vector/server`)
Ubicado en `$XDG_DATA_HOME/vector/cloud-cache/` (`~/.local/share/vector/cloud-cache/`):
```text
cloud-cache/
  index.json          # Metadatos por ítem (kind, id, name, baseHash, localHash, status, updatedAt)
  projects/           # Copias locales de proyectos abiertos o creados en Mi Nube
  templates/          # Espejo local completo de todas las plantillas globales
```
Las fuentes descargadas de la nube se guardan directamente en `userFontsDir` (`~/.local/share/vector/fonts/`), así `SystemFonts` las reconoce automáticamente sin cambios extra.

Estados posibles de cada ítem en caché:
- `synced`: `localHash === baseHash` (al día con la nube).
- `pendingUpload`: modificado o creado en local, aún no subido (`localHash !== baseHash`).
- `pendingDelete`: borrado en local estando offline, pendiente de propagar.
- `conflict`: al intentar subir, la nube respondió `409 CLOUD_CONFLICT` (`serverHash !== baseHash`).

#### Flujos clave (online y offline)
1. **Al arrancar el servidor local y cada vez que vuelve la conexión (polling suave cada ~30 s + botón manual "Sincronizar"):**
   - Verifica `GET /api/cloud/health` → actualiza estado `online` / `offline` y notifica al editor por WebSocket (`cloudStatus`).
   - **Sincronización automática de plantillas globales:** descarga toda plantilla nueva o con `hash` distinto a `cloud-cache/templates/`, y sube cualquier plantilla en estado `pendingUpload`. Así **todas las plantillas globales están siempre disponibles offline**.
   - **Sincronización automática de fuentes:** descarga fuentes nuevas de `GET /api/cloud/fonts` a `userFontsDir` y recarga `SystemFonts`.
   - **Cola de proyectos:** intenta subir los proyectos marcados como `pendingUpload`. Si alguno devuelve `409`, lo marca `conflict` sin perder los cambios locales.
2. **Abrir proyecto de Mi Nube:**
   - Si está online y el `hash` remoto es más nuevo que la caché (y la caché no tiene cambios pendientes), descarga la última versión a `cloud-cache/projects/` y abre esa ruta local en `Workspace`.
   - Si está offline (o ya está al día), abre la copia en `cloud-cache/projects/`. Los proyectos nunca descargados se muestran deshabilitados con aviso `"Sin conexión — no está en caché"`.
3. **Guardar (`Ctrl/⌘+S`) sobre un proyecto de Mi Nube:**
   - Primero guarda atómicamente en `cloud-cache/projects/` (igual que cualquier documento local: rápido y seguro).
   - Luego intenta subir con `PUT /api/cloud/items/project/:id` y `If-Match: baseHash`:
     - **Éxito:** actualiza `baseHash = newHash`, estado `synced`.
     - **Sin red / timeout:** queda `pendingUpload` y muestra aviso discreto *"Guardado local · se subirá al volver internet"*.
     - **`409 CLOUD_CONFLICT`:** queda `conflict` y abre el diálogo de conflicto con 3 opciones claras:
       1. **Sobrescribir la nube** con mi versión local.
       2. **Traer la versión de la nube** (descartando el cambio local).
       3. **Guardar mi versión como copia nueva** (ej. `caja (copia MacBook)`).
4. **Plantillas globales:**
   - **`Nuevo` (`Ctrl/⌘+N` en [`NewDialog.tsx`](../../../packages/editor/src/ui/dialogs/NewDialog.tsx)):**
     - Muestra tres formas de empezar: *Documento en blanco*, *Plantillas globales* (galería visual con miniatura `preview.png`, medidas en mm y modo de color, funciona online y offline) y *Desde archivo local…*.
     - Permite elegir el destino del documento nuevo: **Mi Nube** o **Local**.
   - **`Archivo › Guardar como plantilla global…`:**
     - Guarda el documento actual como plantilla en `cloud-cache/templates/` y lo sube a la nube (o queda `pendingUpload` si no hay internet).
     - No cambia el archivo de proyecto que el usuario está editando (sigue trabajando en su caja, no pasa a editar la plantilla por accidente).
   - **Gestionar plantillas globales:** desde la pestaña *Plantillas* (en Abrir o en un diálogo dedicado) se puede **Editar plantilla**, **Renombrar** o **Eliminar** de forma explícita.
5. **UI en la barra superior:**
   - Pill discreta de estado: `Nube conectada` / `Offline (N pendientes)` / `Conflicto (N)` que abre el panel de sincronización o `Configuración › Nube…`.
   - En Abrir / Guardar como: selector de origen **Local** | **Mi Nube** (y **Plantillas** en Abrir).
6. **Soporte MCP (opcional en Etapa 3b):**
   - Permitir que `new_from_template` acepte tanto una ruta absoluta como una referencia `cloud:template/<nombre>` (resolviendo contra `cloud-cache/templates/`), más una herramienta `list_templates` para que Claude conozca las plantillas globales disponibles en cualquiera de las dos PCs.

---

## Decisiones cerradas y puntos menores

### 1. Extensión de las plantillas: `.vctt` (confirmado 2026-12-16)

- Las plantillas usan extensión **`.vctt`** (mismo formato ZIP interno que `.vct`, leído y escrito con `readVct` / `writeVct` de `@vector/core`).
- **Comportamiento en local y en la nube:**
  - Abrir un `.vctt` desde el flujo normal crea un documento nuevo a partir de la plantilla (`newFromTemplate`, pidiendo nombre/destino `.vct`) para evitar sobrescribir la plantilla por accidente.
  - Modificar una plantilla existente requiere la acción explícita **Editar plantilla** (en la pestaña *Plantillas* o desde el menú).
  - `Archivo › Guardar como plantilla global…` guarda con extensión `.vctt` en `templates/` (y en `cloud-cache/templates/`).
  - Las validaciones de extensión en `protocol.ts`, `api.ts`, `hub-client.ts`, `FolderBrowser` y `Workspace` aceptan `.vct` y `.vctt` según la operación.

### 2. ¿WebSocket `wss://` en el editor?
Aunque en el diseño local-first el editor habla con `127.0.0.1`, actualizar igualmente `connectStore` en [`store-context.ts`](../../../packages/editor/src/doc/store-context.ts) para usar `wss://` cuando `location.protocol === "https:"` (1 línea) deja abierta la puerta si alguna vez se accede directo al editor de la PC Linux desde un celular/tablet sin instalar Vector.

### 3. Organización dentro de `projects/` en la nube
- Arrancar soportando carpetas simples (un nivel o anidadas) dentro de `projects/` para poder agrupar por cliente/colección (ej. `funkos/`, `cajas-especiales/`), y `templates/` plano (o con subcarpetas opcionales más adelante).

---

## Plan de verificación

- **Etapa 1:** tests unitarios de escaneo de fuentes por directorio (sin `fc-list`) + verificación manual en la MacBook (`pnpm test`, `pnpm typecheck`, `pnpm vector serve`).
- **Etapa 2:** tests de integración de `/api/cloud/*`: auth con token, path traversal bloqueado, upload/download, `409 CLOUD_CONFLICT` con `If-Match`, extracción de `preview.png` y metadatos, subida de fuentes.
- **Etapa 3:** tests de `CloudSyncManager` simulando servidor caído/reconectado (guardar offline → `pendingUpload` → reconectar → `synced`; edición en ambos lados → `conflict` → las 3 resoluciones; sync automático de plantillas globales disponibles offline) + tests de UI de los diálogos de Nube y Plantillas.
