# Vector Cloud en Linux (`systemd --user` + Tailscale)

Esta guía deja corriendo `vector serve` en tu PC principal con Linux como servicio en segundo plano, exponiendo **únicamente** `/api/cloud/*` y `/health` a tu red privada de Tailscale (el editor local, `/api/fs/*` y `/hub` siguen restringidos a `127.0.0.1`).

---

## 1. Crear la carpeta de nube y el token secreto

```bash
mkdir -p ~/VectorCloud ~/.config/vector
openssl rand -hex 32 > ~/.config/vector/cloud.token
chmod 600 ~/.config/vector/cloud.token
```

Guardá el valor de `~/.config/vector/cloud.token` para configurarlo después en tu MacBook.

---

## 2. Compilar el editor (para usar también el editor en esta PC)

```bash
cd ~/Projects/Vector
pnpm editor:build
```

---

## 3. Crear el servicio `systemd --user`

Creá `~/.config/systemd/user/vector-cloud.service`:

```ini
[Unit]
Description=Vector (editor local + Vector Cloud)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/Projects/Vector
# Ajustá --allowed-host con el nombre MagicDNS o IP Tailscale de tu PC Linux
ExecStart=/usr/bin/env pnpm vector serve \
  --port 7431 \
  --host 0.0.0.0 \
  --allowed-host pc-linux.tailnet.ts.net \
  --cloud-dir %h/VectorCloud \
  --cloud-token-file %h/.config/vector/cloud.token
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

> Si en vez de `0.0.0.0` querés escuchar solo en la interfaz de Tailscale, podés pasar `--host 100.x.y.z` (tu IP Tailscale) — tené en cuenta que en ese caso el editor local en tu PC Linux también se abre en `http://127.0.0.1:7431` solo si escuchás en `0.0.0.0`. Con `--host 0.0.0.0` tenés **ambos** (editor local en `127.0.0.1:7431` y API de nube en Tailscale), porque `hub.ts` bloquea cualquier acceso no-loopback a rutas locales.

Activalo para que arranque solo al iniciar sesión (y siga corriendo aunque cierres tu sesión gráfica):

```bash
systemctl --user daemon-reload
systemctl --user enable --now vector-cloud.service
loginctl enable-linger "$USER"
```

Verificá que levantó bien:

```bash
systemctl --user status vector-cloud.service
journalctl --user -u vector-cloud.service -n 20 --no-pager
```

---

## 4. Conectar con Tailscale (HTTPS automático recomendado)

En tu PC Linux, exponé el puerto local solo dentro de tu Tailnet con HTTPS automático de Tailscale:

```bash
tailscale serve --bg 7431
```

Tailscale te muestra la URL HTTPS privada (por ejemplo `https://pc-linux.tail1234.ts.net`). Asegurate de que ese dominio coincida con `--allowed-host` en el archivo `.service`.

Probá desde tu MacBook (con Tailscale activo):

```bash
curl -H "Authorization: Bearer $(cat cloud.token)" \
  https://pc-linux.tail1234.ts.net/api/cloud/health
```

Respuesta esperada:

```json
{"ok":true,"name":"vector-cloud","version":"0.1.0"}
```

Y si probás una ruta local desde la MacBook (por ejemplo `/api/fs/list`), debe devolver `403 forbidden`.
