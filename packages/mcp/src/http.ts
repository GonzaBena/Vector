import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, realpath } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  canonicalPath,
  VectorError,
  type CloudItemKind,
  type CloudStorage,
  type Operation,
  type OperationResult,
  type Workspace,
} from "@vector/server";
import type { Backend } from "./backend";
import { registerTools, VECTOR_MCP_INSTRUCTIONS, type CloudToolsBridge } from "./tools";

const PATH_FIELDS = ["path", "templatePath", "saveAs", "outPath", "imagePath", "pdfPath"] as const;

const isInside = (root: string, target: string): boolean =>
  target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);

const bucketOf = (kind: CloudItemKind) => (kind === "project" ? "projects" : "templates");

/**
 * Validates that every path field of `op` resolves strictly inside `rootDir` (never escaping
 * `--cloud-dir` via `..` or symlinks), and executes it in `workspace` with `source: "mcp"`.
 */
export class SandboxedCloudBackend implements Backend {
  readonly kind = "local" as const;
  private resolvedRoot: string | undefined;
  private clientName: string | undefined;

  constructor(
    private readonly workspace: Workspace,
    private readonly storage: CloudStorage,
  ) {}

  setClientName(name: string): void {
    const trimmed = name.trim();
    if (trimmed !== "") this.clientName = trimmed;
  }

  private async root(): Promise<string> {
    if (this.resolvedRoot !== undefined) return this.resolvedRoot;
    await mkdir(join(this.storage.rootDir, "projects"), { recursive: true });
    await mkdir(join(this.storage.rootDir, "templates"), { recursive: true });
    this.resolvedRoot = await realpath(this.storage.rootDir);
    return this.resolvedRoot;
  }

  async send(op: Operation): Promise<OperationResult> {
    const root = await this.root();
    const record = { ...op } as Record<string, unknown>;
    for (const key of PATH_FIELDS) {
      const val = record[key];
      if (typeof val !== "string") continue;
      const canon = await canonicalPath(val);
      if (!isInside(root, canon)) {
        throw new VectorError("INVALID_PATH", `${key}: acceso remoto restringido al directorio de nube (--cloud-dir)`);
      }
      record[key] = canon;
    }
    return this.workspace.handle(record as Operation, {
      source: "mcp",
      ...(this.clientName !== undefined ? { clientName: this.clientName } : {}),
    });
  }

  async close(): Promise<void> {
    // Shared workspace is owned by the HTTP server.
  }
}

/** Adapts `CloudStorage` directly for remote `/api/cloud/mcp` cloud tools. */
export function cloudStorageBridge(storage: CloudStorage): CloudToolsBridge {
  const resolveBucketRoot = async (kind: CloudItemKind): Promise<string> => {
    const dir = join(storage.rootDir, bucketOf(kind));
    await mkdir(dir, { recursive: true });
    return realpath(dir);
  };

  const validateAndJoin = async (kind: CloudItemKind, rawId: string): Promise<{ id: string; absPath: string }> => {
    const id = rawId.trim();
    if (id === "" || id.includes("\\") || id.includes("\0") || id.startsWith("/") || id.endsWith("/")) {
      throw new VectorError("INVALID_PATH", `id inválido: ${rawId}`);
    }
    for (const part of id.split("/")) {
      if (part === "" || part === "." || part === ".." || part.startsWith(".")) {
        throw new VectorError("INVALID_PATH", `segmento inválido: ${rawId}`);
      }
    }
    const ext = kind === "project" ? ".vct" : ".vctt";
    if (!id.toLowerCase().endsWith(ext)) {
      throw new VectorError("INVALID_PATH", `se esperaba extensión ${ext}: ${rawId}`);
    }
    const bucketRoot = await resolveBucketRoot(kind);
    const absPath = resolve(bucketRoot, ...id.split("/"));
    if (!isInside(bucketRoot, absPath)) throw new VectorError("INVALID_PATH", `fuera de nube: ${rawId}`);
    return { id, absPath };
  };

  return {
    listItems: async (kind) => {
      const bucketRoot = await resolveBucketRoot(kind);
      const items = await storage.listItems(kind);
      return items.map((it) => ({
        id: it.id,
        name: it.name,
        folder: it.folder,
        widthMm: it.widthMm,
        heightMm: it.heightMm,
        colorMode: it.colorMode,
        status: "synced",
        localPath: join(bucketRoot, ...it.id.split("/")),
      }));
    },
    prepareOpen: async (kind, rawId) => {
      // Confirm the item exists and passes storage sandbox validation.
      await storage.getItem(kind, rawId);
      const { id, absPath } = await validateAndJoin(kind, rawId);
      return { id, path: await canonicalPath(absPath) };
    },
    prepareTarget: async (kind, rawId) => {
      const { id, absPath } = await validateAndJoin(kind, rawId);
      await mkdir(dirname(absPath), { recursive: true });
      return { id, path: await canonicalPath(absPath) };
    },
  };
}

export type CloudMcpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/**
 * Creates a stateless MCP Streamable HTTP handler (`/api/cloud/mcp`) backed by the Linux server's
 * shared `Workspace` (so edits appear live in the local editor too) and strictly sandboxed inside
 * `storage.rootDir` (`--cloud-dir`).
 */
export function createCloudMcpHandler(opts: { workspace: Workspace; storage: CloudStorage; version?: string }): CloudMcpHandler {
  const cloud = cloudStorageBridge(opts.storage);
  const version = opts.version ?? "0.1.0";

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const backend = new SandboxedCloudBackend(opts.workspace, opts.storage);
    const server = new McpServer({ name: "vector", version }, { instructions: VECTOR_MCP_INSTRUCTIONS });
    server.server.oninitialized = () => {
      const client = server.server.getClientVersion();
      if (client?.name) backend.setClientName(client.name);
    };
    registerTools(server, backend, { cloud });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  };
}
