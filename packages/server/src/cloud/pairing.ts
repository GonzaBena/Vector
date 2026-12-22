import { execFile } from "node:child_process";
import { randomInt, timingSafeEqual } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import type { IncomingMessage } from "node:http";
import { hostname } from "node:os";

export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const PAIRING_MAX_ATTEMPTS = 5;
export const LAN_DISCOVERY_ADDR = "239.255.74.31";
export const LAN_DISCOVERY_PORT = 7432;
const DISCOVER_PROBE = "VECTOR_CLOUD_DISCOVER_V1";
const DISCOVER_REPLY_TYPE = "VECTOR_CLOUD_HERE_V1";

export type ActivePairing = {
  /** Formatted 6-digit code, e.g. `482-915`. */
  code: string;
  expiresAt: number;
};

export type DiscoveredCloudServer = {
  url: string;
  name: string;
  version: string;
  via: "local" | "tailscale-serve" | "tailscale" | "lan";
  /** True when the server accepts 1-click pairing (local cloud or Tailscale identity). */
  oneClick: boolean;
  pairingActive: boolean;
};

const digitsOnly = (s: string): string => s.replace(/\D/g, "");

/** Formats 6 digits as `123-456`. */
export function formatPairCode(sixDigits: string): string {
  const d = digitsOnly(sixDigits).padStart(6, "0").slice(0, 6);
  return `${d.slice(0, 3)}-${d.slice(3)}`;
}

/**
 * Manages short-lived, single-use, rate-limited 6-digit pairing codes for a Vector Cloud server.
 */
export class CloudPairingManager {
  private codeDigits: string | null = null;
  private expiresAt = 0;
  private failedAttempts = 0;
  private readonly now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** Starts (or replaces) a 6-digit pairing session valid for `ttlMs` (default 5 minutes). */
  start(ttlMs: number = PAIRING_TTL_MS): ActivePairing {
    const digits = String(randomInt(0, 1_000_000)).padStart(6, "0");
    this.codeDigits = digits;
    this.expiresAt = this.now() + ttlMs;
    this.failedAttempts = 0;
    return { code: formatPairCode(digits), expiresAt: this.expiresAt };
  }

  /** Returns true when a valid, unexpired pairing session is currently open. */
  isActive(): boolean {
    if (this.codeDigits === null) return false;
    if (this.now() >= this.expiresAt) {
      this.clear();
      return false;
    }
    return true;
  }

  clear(): void {
    this.codeDigits = null;
    this.expiresAt = 0;
    this.failedAttempts = 0;
  }

  /**
   * Verifies a submitted 6-digit code in constant time.
   * Consumes the code on success; invalidates it after `PAIRING_MAX_ATTEMPTS` failed attempts.
   */
  claim(submitted: string | undefined): boolean {
    if (!this.isActive() || this.codeDigits === null) return false;
    const clean = digitsOnly(submitted ?? "");
    if (clean.length !== 6) {
      this.recordFailure();
      return false;
    }
    const ok = timingSafeEqual(Buffer.from(clean, "utf8"), Buffer.from(this.codeDigits, "utf8"));
    if (ok) {
      this.clear();
      return true;
    }
    this.recordFailure();
    return false;
  }

  private recordFailure(): void {
    this.failedAttempts++;
    if (this.failedAttempts >= PAIRING_MAX_ATTEMPTS) this.clear();
  }
}

/**
 * Verifies a Tailscale Serve identity header (`Tailscale-User-Login`).
 * ONLY trusts the header when the TCP socket came from loopback (where `tailscale serve` proxies),
 * preventing spoofing by any LAN peer.
 */
export function isTrustedTailscaleUser(
  req: IncomingMessage,
  expectedUser: string | undefined,
  isLoopbackRemote: boolean,
): boolean {
  if (!expectedUser || expectedUser.trim() === "" || !isLoopbackRemote) return false;
  const raw = req.headers["tailscale-user-login"];
  if (typeof raw !== "string" || raw.trim() === "") return false;
  return raw.trim().toLowerCase() === expectedUser.trim().toLowerCase();
}

// ---------- Tailscale CLI helper (optional, zero deps) ----------

type TailscaleStatusJson = {
  Self?: {
    HostName?: string;
    DNSName?: string;
    TailscaleIPs?: string[];
    UserID?: number;
  };
  User?: Record<string, { LoginName?: string }>;
  Peer?: Record<
    string,
    {
      HostName?: string;
      DNSName?: string;
      TailscaleIPs?: string[];
      Online?: boolean;
    }
  >;
};

const TAILSCALE_BINARIES = [
  "tailscale",
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
] as const;

function execTailscaleStatus(bin: string, timeoutMs: number): Promise<TailscaleStatusJson | null> {
  return new Promise((resolve) => {
    execFile(bin, ["status", "--json"], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        resolve(JSON.parse(stdout) as TailscaleStatusJson);
      } catch {
        resolve(null);
      }
    });
  });
}

/** Runs `tailscale status --json`, checking standard macOS App Store & Homebrew paths when not in PATH. */
export async function readTailscaleStatus(timeoutMs = 2500): Promise<TailscaleStatusJson | null> {
  for (const bin of TAILSCALE_BINARIES) {
    const res = await execTailscaleStatus(bin, timeoutMs);
    if (res !== null) return res;
  }
  return null;
}

/** Detects the local Tailscale account login name (for 1-click `tailscale serve` auth), or `undefined`. */
export async function detectTailscaleUser(): Promise<string | undefined> {
  const st = await readTailscaleStatus();
  const uid = st?.Self?.UserID;
  if (uid === undefined || !st?.User) return undefined;
  const login = st.User[String(uid)]?.LoginName;
  return typeof login === "string" && login.trim() !== "" ? login.trim() : undefined;
}

// ---------- LAN UDP multicast beacon (zero deps, works without internet) ----------

export type LanBeacon = { close(): Promise<void> };

/**
 * Listens on UDP multicast `239.255.74.31:7432` and replies to `VECTOR_CLOUD_DISCOVER_V1` probes
 * with the local server's friendly name and HTTP port. Silently degrades if UDP multicast is unavailable.
 */
export async function startLanBeacon(opts: {
  httpPort: number;
  serverName?: string;
  version: string;
  udpPort?: number;
  multicastAddr?: string;
}): Promise<LanBeacon | null> {
  const udpPort = opts.udpPort ?? LAN_DISCOVERY_PORT;
  const multicastAddr = opts.multicastAddr ?? LAN_DISCOVERY_ADDR;
  const name = opts.serverName ?? hostname();

  return new Promise((resolve) => {
    let sock: Socket;
    try {
      sock = createSocket({ type: "udp4", reuseAddr: true });
    } catch {
      return resolve(null);
    }

    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(null);
    };

    sock.once("error", fail);
    sock.on("message", (msg, rinfo) => {
      if (msg.toString("utf8").trim() !== DISCOVER_PROBE) return;
      const reply = Buffer.from(
        JSON.stringify({
          type: DISCOVER_REPLY_TYPE,
          name,
          port: opts.httpPort,
          version: opts.version,
        }),
      );
      sock.send(reply, rinfo.port, rinfo.address, () => {});
    });

    sock.bind(udpPort, () => {
      if (settled) return;
      settled = true;
      sock.off("error", fail);
      sock.on("error", () => {});
      try {
        sock.addMembership(multicastAddr);
      } catch {
        // Multicast membership may fail in isolated sandboxes; unicast/broadcast probes still work.
      }
      sock.unref?.();
      resolve({
        close: () =>
          new Promise<void>((done) => {
            try {
              sock.close(() => done());
            } catch {
              done();
            }
          }),
      });
    });
  });
}

async function probeLanServers(opts: {
  udpPort?: number;
  multicastAddr?: string;
  timeoutMs?: number;
}): Promise<{ host: string; port: number; name: string; version: string }[]> {
  const udpPort = opts.udpPort ?? LAN_DISCOVERY_PORT;
  const multicastAddr = opts.multicastAddr ?? LAN_DISCOVERY_ADDR;
  const timeoutMs = opts.timeoutMs ?? 450;

  return new Promise((resolve) => {
    let sock: Socket;
    try {
      sock = createSocket({ type: "udp4", reuseAddr: true });
    } catch {
      return resolve([]);
    }

    const found = new Map<string, { host: string; port: number; name: string; version: string }>();
    const done = () => {
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve([...found.values()]);
    };

    sock.on("error", done);
    sock.on("message", (msg, rinfo) => {
      try {
        const parsed = JSON.parse(msg.toString("utf8")) as {
          type?: string;
          name?: string;
          port?: number;
          version?: string;
        };
        if (parsed.type !== DISCOVER_REPLY_TYPE || typeof parsed.port !== "number") return;
        const key = `${rinfo.address}:${parsed.port}`;
        found.set(key, {
          host: rinfo.address,
          port: parsed.port,
          name: typeof parsed.name === "string" && parsed.name !== "" ? parsed.name : rinfo.address,
          version: typeof parsed.version === "string" ? parsed.version : "1.0.0",
        });
      } catch {
        // ignore noise
      }
    });

    sock.bind(0, () => {
      try {
        sock.setBroadcast(true);
      } catch {
        // ignore
      }
      const probe = Buffer.from(DISCOVER_PROBE);
      sock.send(probe, udpPort, multicastAddr, () => {});
      sock.send(probe, udpPort, "255.255.255.255", () => {});
      const timer = setTimeout(done, timeoutMs);
      timer.unref?.();
    });
  });
}

async function probeCloudInfo(
  url: string,
  via: DiscoveredCloudServer["via"],
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<DiscoveredCloudServer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${url}/api/cloud/info`, { method: "GET", signal: controller.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      ok?: boolean;
      name?: string;
      version?: string;
      tailscaleAuth?: boolean;
      pairingActive?: boolean;
    };
    if (!body.ok) return null;
    return {
      url,
      name: typeof body.name === "string" && body.name !== "" ? body.name : url,
      version: typeof body.version === "string" ? body.version : "1.0.0",
      via,
      oneClick: via === "local" || (via === "tailscale-serve" && body.tailscaleAuth === true),
      pairingActive: body.pairingActive === true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discovers Vector Cloud servers automatically across:
 * 1. Local server itself (when `--cloud-dir` is enabled on this machine).
 * 2. Online Tailscale peers (trying `https://<DNSName>` for 1-click Tailscale Serve, then `http://<IP>:7431`).
 * 3. Local network LAN (UDP multicast/broadcast beacon on port 7432 — works even without internet).
 */
export async function discoverCloudServers(
  opts: {
    localCloudUrl?: string;
    localName?: string;
    defaultPort?: number;
    fetchImpl?: typeof fetch;
    tailscaleStatus?: () => Promise<TailscaleStatusJson | null>;
    lanProbe?: () => Promise<{ host: string; port: number; name: string; version: string }[]>;
    probeTimeoutMs?: number;
  } = {},
): Promise<DiscoveredCloudServer[]> {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const defaultPort = opts.defaultPort ?? 7431;
  const probeTimeoutMs = opts.probeTimeoutMs ?? 4000;
  const results: DiscoveredCloudServer[] = [];
  const seenUrls = new Set<string>();

  const add = (item: DiscoveredCloudServer | null) => {
    if (item === null || seenUrls.has(item.url)) return;
    seenUrls.add(item.url);
    results.push(item);
  };

  const probes: Promise<void>[] = [];

  if (opts.localCloudUrl) {
    probes.push(
      probeCloudInfo(opts.localCloudUrl, "local", fetchFn, probeTimeoutMs).then((found) => {
        if (found) add({ ...found, name: opts.localName ?? `${found.name} (este equipo)`, oneClick: true });
      }),
    );
  }

  // Tailscale peers
  const getTs = opts.tailscaleStatus ?? readTailscaleStatus;
  probes.push(
    getTs().then(async (ts) => {
      if (!ts?.Peer) return;
      const peerProbes: Promise<void>[] = [];
      for (const peer of Object.values(ts.Peer)) {
        if (peer.Online === false) continue;
        const dns = peer.DNSName?.replace(/\.+$/, "");
        const ip = peer.TailscaleIPs?.find((x) => x.includes("."));
        peerProbes.push(
          (async () => {
            if (dns) {
              const httpsFound = await probeCloudInfo(`https://${dns}`, "tailscale-serve", fetchFn, probeTimeoutMs);
              if (httpsFound) {
                add(httpsFound);
                return;
              }
            }
            if (ip) {
              const ipFound = await probeCloudInfo(`http://${ip}:${defaultPort}`, "tailscale", fetchFn, probeTimeoutMs);
              if (ipFound) add(ipFound);
            }
          })(),
        );
      }
      await Promise.all(peerProbes);
    }),
  );

  // LAN peers
  const runLan = opts.lanProbe ?? (() => probeLanServers({}));
  probes.push(
    runLan().then(async (lanPeers) => {
      await Promise.all(
        lanPeers.map(async (p) => {
          const url = `http://${p.host}:${p.port}`;
          const verified = await probeCloudInfo(url, "lan", fetchFn, probeTimeoutMs);
          if (verified) add(verified);
        }),
      );
    }),
  );

  await Promise.all(probes);
  // Sort: local -> tailscale-serve (1-click) -> tailscale -> lan
  const order: Record<DiscoveredCloudServer["via"], number> = {
    local: 0,
    "tailscale-serve": 1,
    tailscale: 2,
    lan: 3,
  };
  return results.sort((a, b) => order[a.via] - order[b.via] || a.name.localeCompare(b.name));
}
