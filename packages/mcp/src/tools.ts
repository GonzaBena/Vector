import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { parseOperation, toVectorError, type VectorError } from "@vector/server";
import type { Backend } from "./backend";

const HINTS: Partial<Record<VectorError["code"], string>> = {
  RECOVERY_AVAILABLE:
    "Hay cambios sin guardar de una sesión anterior: reintentá con recover:true para recuperarlos o recover:false para descartarlos (se guardan como .autosave.discarded).",
  FILE_CHANGED:
    "Otro proceso guardó este archivo. Cerralo y volvé a abrirlo para ver su versión, o reintentá con force:true para sobrescribirla.",
  FILE_LOCKED:
    "Otro proceso tiene abierto este documento. Cerralo en ese proceso o usá `pnpm vector serve` para que el editor y el MCP compartan la sesión.",
  BUSY: "El documento está ocupado con otra operación: reintentá en unos instantes.",
  HUB_UNKNOWN:
    "Hay algo en el puerto que no es Vector, o el hub no responde: revisá que `vector serve` esté corriendo y el puerto (VECTOR_PORT).",
  HUB_UNAVAILABLE:
    "El servidor de Vector no está corriendo o no responde: iniciá `pnpm vector serve` (mismo puerto) o reiniciá el MCP con /mcp para trabajar sin servidor.",
};

type ToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
};

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

function errorResult(e: unknown): ToolResult {
  const err = toVectorError(e);
  const base = err.detail === undefined ? err.code : `${err.code}: ${err.detail}`;
  const hint = HINTS[err.code];
  return { isError: true, content: [{ type: "text", text: hint ? `${base}\n${hint}` : base }] };
}

const path = z.string().describe("Ruta ABSOLUTA del archivo .vct (o plantilla .vctt) del documento.");
const id = z.string().describe("Id del nodo.");
const mmNote = "Todas las medidas están en mm.";

export function registerTools(server: McpServer, backend: Backend): void {
  /** Registers a tool that builds `{op, ...args}`, validates it with parseOperation and sends it. */
  const tool = <S extends z.ZodRawShape>(
    name: string,
    op: string,
    description: string,
    shape: S,
    post?: (result: any) => ToolResult,
  ) => {
    server.registerTool(name, { description: `${description} \`path\` es absoluta.`, inputSchema: shape }, (async (args: Record<string, unknown>) => {
      try {
        const operation = parseOperation({ op, ...args });
        const result = await backend.send(operation);
        return post ? post(result) : text(JSON.stringify(result));
      } catch (e) {
        return errorResult(e);
      }
    }) as never);
  };

  // ---------- archivo ----------
  tool(
    "create_document",
    "create",
    `Crea un documento .vct nuevo (falla con FILE_EXISTS si ya existe) y lo abre. ${mmNote}`,
    {
      path,
      name: z.string().describe("Nombre del documento."),
      width: z.unknown().optional().describe("Ancho en mm (número > 0, obligatorio)."),
      height: z.unknown().optional().describe("Alto en mm (número > 0, obligatorio)."),
      colorMode: z.string().describe("Modo de color: rgb o cmyk."),
    },
  );
  tool(
    "open_document",
    "open",
    "Abre un documento .vct existente (ruta absoluta). Si quedaron cambios sin guardar de una sesión anterior (autosave) y no se indica `recover`, falla con RECOVERY_AVAILABLE sin abrir nada. recover:true abre el contenido recuperado del autosave (queda sin guardar); recover:false descarta el autosave (se guarda como .autosave.discarded) y abre el archivo en disco. Si no hay autosave, ambos abren normalmente.",
    { path, recover: z.boolean().optional().describe("true: recuperar el autosave; false: descartarlo.") },
  );
  tool(
    "save_document",
    "save",
    "Guarda el documento. Con `saveAs` (ruta absoluta .vct) lo guarda en otra ruta y sigue trabajando sobre ella. Si otro proceso guardó el archivo desde que se abrió, falla con FILE_CHANGED sin escribir nada (los cambios siguen en el autosave). Si `saveAs` ya existe en disco, falla con FILE_EXISTS salvo `overwrite:true`.",
    {
      path,
      saveAs: z.string().optional().describe("Ruta absoluta .vct o .vctt de destino."),
      force: z
        .boolean()
        .optional()
        .describe("true: guardar aunque otro proceso haya guardado el archivo. CUIDADO: sobrescribe y pierde los cambios de ese otro proceso."),
      overwrite: z
        .boolean()
        .optional()
        .describe("true: permitir que `saveAs` reemplace un archivo existente (su autosave se guarda como .autosave.discarded)."),
    },
  );
  tool(
    "new_from_template",
    "newFromTemplate",
    "Crea un documento nuevo en `path` (absoluta, .vct) a partir de una plantilla .vctt o .vct (`templatePath`, absoluta).",
    {
      path,
      templatePath: z.string().describe("Ruta absoluta de la plantilla .vctt o .vct."),
      name: z.string().optional().describe("Nombre del documento nuevo."),
    },
  );
  tool(
    "close_document",
    "close",
    "Cierra el documento (ruta absoluta). Los cambios sin guardar NO se pierden: su autosave queda en disco y la próxima vez que se abra el documento se ofrece con RECOVERY_AVAILABLE (recover:true lo recupera, recover:false lo descarta).",
    { path },
  );

  // ---------- lectura ----------
  tool(
    "get_document_summary",
    "summary",
    `Devuelve el resumen del documento: tamaño, capas, árbol de nodos y variables. ${mmNote}`,
    { path },
  );
  tool("get_node", "getNode", `Devuelve un nodo completo con sus límites (bounds). ${mmNote}`, { path, id });

  // ---------- edición ----------
  tool(
    "create_node",
    "createNode",
    `Crea un nodo (group, rect, ellipse, line, path, text, image o reference). \`node\` es el objeto del nodo con su \`type\`. ${mmNote} Devuelve los ids creados y el resumen.`,
    {
      path,
      node: z.record(z.string(), z.unknown()).describe("Nodo a crear, p. ej. {type:'rect', x, y, width, height}."),
      parentId: z.string().optional().describe("Id del padre (por defecto, la primera capa)."),
      index: z.unknown().optional().describe("Posición entre los hermanos (entero)."),
    },
  );
  tool(
    "update_node",
    "updateNode",
    `Modifica propiedades de un nodo con un patch parcial. ${mmNote} Devuelve el resumen.`,
    { path, id, patch: z.record(z.string(), z.unknown()).describe("Propiedades a cambiar.") },
  );
  tool("delete_node", "deleteNode", "Elimina un nodo. Devuelve el resumen.", { path, id });
  tool(
    "group_nodes",
    "groupNodes",
    "Agrupa nodos en un grupo nuevo (con `clip` recorta al grupo). Devuelve el id del grupo y el resumen.",
    { path, ids: z.array(z.string()).describe("Ids de los nodos a agrupar (al menos uno)."), clip: z.boolean().optional() },
  );
  tool(
    "reorder_node",
    "reorderNode",
    "Mueve un nodo a la posición `index` de su padre actual o de `parentId`. Devuelve el resumen.",
    { path, id, parentId: z.string().optional(), index: z.unknown().optional().describe("Posición destino (entero, obligatorio).") },
  );
  tool(
    "resize_page",
    "resizePage",
    `Cambia el tamaño de la página/hoja del documento. ${mmNote} Con \`anchor\` se elige el punto fijo del contenido (nw, n, ne, w, center, e, sw, s, se; por defecto nw). Devuelve el resumen.`,
    {
      path,
      width: z.unknown().optional().describe("Nuevo ancho de página en mm (número > 0, obligatorio)."),
      height: z.unknown().optional().describe("Nuevo alto de página en mm (número > 0, obligatorio)."),
      anchor: z
        .string()
        .optional()
        .describe("Punto de anclaje del contenido: nw, n, ne, w, center, e, sw, s o se (por defecto nw)."),
    },
  );

  // ---------- variables ----------
  server.registerTool(
    "list_variables",
    {
      description: "Lista las variables del documento (nombre, tipo, valor). Sale del resumen. `path` es absoluta.",
      inputSchema: { path },
    },
    (async (args: Record<string, unknown>) => {
      try {
        const r = await backend.send(parseOperation({ op: "summary", ...args }));
        return text(JSON.stringify({ variables: (r as { summary: { variables: unknown } }).summary.variables }));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );
  tool(
    "add_variable",
    "addVariable",
    "Agrega una variable al documento. `variable` es el objeto de la variable (name, type, value...).",
    { path, variable: z.record(z.string(), z.unknown()).describe("Definición de la variable.") },
  );
  tool("set_variable", "setVariable", "Cambia el valor de una variable existente.", {
    path,
    name: z.string().describe("Nombre de la variable."),
    value: z.unknown().optional().describe("Nuevo valor (obligatorio)."),
  });
  tool(
    "bind_variable",
    "bindVariable",
    "Vincula una propiedad de un nodo a una variable.",
    {
      path,
      id,
      property: z.string().describe("Propiedad, p. ej. style.fill, style.stroke.color, asset."),
      variable: z.string().describe("Nombre de la variable."),
    },
  );

  // ---------- historial ----------
  tool("undo", "undo", "Deshace la última edición. Devuelve el resumen.", { path });
  tool("redo", "redo", "Rehace la última edición deshecha. Devuelve el resumen.", { path });

  // ---------- render y export ----------
  tool(
    "render_preview",
    "renderPreview",
    `Renderiza una vista previa PNG del documento o de un nodo (\`nodeId\`). \`dpi\` es opcional. ${mmNote}`,
    {
      path,
      nodeId: z.string().optional(),
      dpi: z.unknown().optional().describe("Resolución en dpi (número > 0)."),
      includeReferences: z.boolean().optional(),
    },
    (r: { png: string; width: number; height: number; dpi: number }) => ({
      content: [
        { type: "image", data: r.png, mimeType: "image/png" },
        { type: "text", text: `dpi: ${r.dpi}, tamaño: ${r.width}x${r.height} px` },
      ],
    }),
  );
  tool(
    "export",
    "export",
    "Exporta el documento a pdf, svg o png en `outPath` (ruta absoluta). La extensión de `outPath` debe coincidir con `format` (.pdf, .svg o .png); nunca puede ser un .vct, .autosave, .discarded ni .tmp (falla con INVALID_PATH).",
    {
      path,
      format: z.string().describe("Formato: pdf, svg o png."),
      outPath: z.string().describe("Ruta absoluta del archivo de salida, con la extensión del formato (.pdf, .svg o .png)."),
      dpi: z.unknown().optional().describe("Resolución en dpi (número > 0)."),
      includeReferences: z.boolean().optional(),
    },
  );

  // ---------- importación ----------
  tool(
    "import_image",
    "importImage",
    `Importa una imagen (ruta absoluta) como nodo. \`x\`, \`y\`, \`width\` y \`maxWidth\` en mm. Devuelve ids y resumen.`,
    {
      path,
      imagePath: z.string().describe("Ruta absoluta de la imagen."),
      parentId: z.string().optional(),
      x: z.unknown().optional().describe("Posición x en mm."),
      y: z.unknown().optional().describe("Posición y en mm."),
      width: z.unknown().optional().describe("Ancho en mm (número > 0)."),
      maxWidth: z.unknown().optional().describe("Ancho máximo por defecto en mm si no se indica `width` (número > 0)."),
    },
  );
  tool(
    "import_pdf",
    "importPdf",
    "Importa una página de un PDF (ruta absoluta) como UNA referencia bloqueada: una imagen de fondo al 50 % de opacidad, del tamaño de la página en mm, en la esquina (0, 0), para calcar encima. No crea nodos editables. render_preview la muestra; export la omite salvo includeReferences:true. Devuelve el id de la referencia y el resumen.",
    {
      path,
      pdfPath: z.string().describe("Ruta absoluta del PDF."),
      page: z.unknown().optional().describe("Número de página (entero, desde 1; por defecto 1)."),
      parentId: z.string().optional(),
    },
  );
}
