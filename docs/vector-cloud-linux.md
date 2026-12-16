# Vector Cloud en Linux (`systemd --user` + Tailscale / LAN)

Con auto-descubrimiento y vinculación en 1 clic (Tailscale) o código de 6 dígitos (red local), **no necesitás copiar ni escribir URLs ni tokens a mano**.

---

## 1. Compilar el editor y crear la carpeta de nube

```bash
cd ~/Projects/Vector
pnpm editor:build
mkdir -p ~/VectorCloud ~/.config/vector
```

*(Si no existe `~/.config/vector/cloud.token`, Vector crea uno seguro automáticamente la primera vez que arrancás con `--cloud-dir`, o podés generarlo ahora con `openssl rand -hex 32 > ~/.config/vector/cloud.token && chmod 600 ~/.config/vector/cloud.token`.)*

---

## 2. Crear el servicio `systemd --user`

Creá `~/.config/systemd/user/vector-cloud.service`:

```ini
[Unit]
Description=Vector (editor local + Vector Cloud)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/Projects/Vector
ExecStart=/usr/bin/env pnpm vector serve \
  --port 7431 \
  --host 0.0.0.0 \
  --cloud-dir %h/VectorCloud \
  --cloud-token-file %h/.config/vector/cloud.token
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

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
