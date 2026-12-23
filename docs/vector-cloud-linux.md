# Vector Cloud en Linux (`systemd --user` + Tailscale / LAN)

Con auto-descubrimiento y vinculación en 1 clic (Tailscale) o código de 6 dígitos (red local), **no necesitás copiar ni escribir URLs ni tokens a mano**.

> **Forma rápida (recomendada desde Vector Desktop):** abrí **Configuración › Nube…** en Vector y elegí **Con el sistema** (o **Con la app**). Vector instala y gestiona automáticamente el servicio liviano `vector-cloud.service` (`~60 MB` de RAM, sin editor ni escaneo de fuentes).

Si preferís configurarlo manualmente por terminal:

---

## 1. Compilar el servidor, crear la carpeta de nube y el token

```bash
cd ~/Projects/Vector
pnpm server:build && pnpm mcp:build
mkdir -p ~/VectorCloud ~/.config/vector
test -s ~/.config/vector/cloud.token || (openssl rand -hex 32 > ~/.config/vector/cloud.token && chmod 600 ~/.config/vector/cloud.token)
```

---

## 2. Crear el servicio `systemd --user` liviano (`vector cloud`)

Creá `~/.config/systemd/user/vector-cloud.service` (ajustá la ruta de `node` según `which node`):

```ini
[Unit]
Description=Vector Cloud (servicio ligero de sincronización)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/Projects/Vector
Environment=VECTOR_PROJECT_DIR=%h/Projects/Vector
ExecStart=/usr/bin/node %h/Projects/Vector/packages/server/dist/cli.mjs cloud \
  --port 7431 \
  --host 0.0.0.0 \
  --cloud-dir %h/VectorCloud \
  --cloud-token-file %h/.config/vector/cloud.token
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

*(Si ya tenías un `pnpm vector serve` manual corriendo en el puerto 7431, cerralo antes de iniciar el servicio.)*

> Con `--host 0.0.0.0`, los clientes de la red **solo** pueden acceder a `/api/cloud/*` y `/health`; el editor local, `/api/fs/*` y `/hub` quedan bloqueados exclusivamente a `127.0.0.1`. Además se activa automáticamente el anuncio LAN (para vincular por Wi-Fi incluso sin internet) y la detección de tu usuario de Tailscale.

Activalo para que arranque solo:

```bash
systemctl --user daemon-reload
systemctl --user enable --now vector-cloud.service
loginctl enable-linger "$USER"
```

---

## 3. Activar HTTPS privado con Tailscale (1 clic desde la MacBook)

```bash
tailscale serve --bg 7431
```

---

## 4. Conectar desde tu PC Linux y desde tu MacBook (sin copiar tokens)

1. **En tu PC Linux:** abrí `http://127.0.0.1:7431` → `Configuración › Nube…` → tocá **Conectar** en **"Este equipo"** (1 clic).
2. **En tu MacBook:** corré `pnpm vector serve`, abrí `http://127.0.0.1:7431` → `Configuración › Nube…`:
   - Vector detecta automáticamente tu PC Linux en **"Equipos encontrados"**.
   - Si estás conectado con **Tailscale Serve**, tocás **Conectar** (1 clic, sin código ni token).
   - Si estás por **Red local (Wi-Fi)** sin Tailscale, en tu PC Linux tocás **Vincular otro equipo** para ver el **código de 6 dígitos** (`482-915`) y lo ingresás en la MacBook.

---

## 5. Usar el MCP de Claude en otra PC

- **Con Vector instalado (MacBook, funciona offline):**
  ```bash
  claude mcp add --scope user vector -- pnpm --dir /Users/TU_USUARIO/Projects/Vector vector-mcp
  ```
- **Sin instalar Vector (MCP remoto Streamable HTTP directo a tu PC Linux):**
  ```bash
  claude mcp add --transport http vector https://pc-linux.tailnet.ts.net/api/cloud/mcp
  ```
  Con `tailscale serve` se autentica automáticamente con tu cuenta de Tailscale (o podés pasar `--header "Authorization: Bearer $(cat ~/.config/vector/cloud.token)"`). Todas las operaciones remotas quedan estrictamente aisladas dentro de `--cloud-dir`.
