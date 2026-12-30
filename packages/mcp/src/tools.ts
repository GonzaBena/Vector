import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  CloudSyncManager,
  parseOperation,
  toVectorError,
  VectorError,
  type CloudItemKind,
} from "@vector/server";
import type { Backend } from "./backend";

export type CloudToolsItem = {
  id: string;
  name: string;
  folder: string;
  widthMm: number;
  heightMm: number;
  colorMode: string;
  status: string;
  localPath?: string;
};

export interface CloudToolsBridge {
  listItems(kind: CloudItemKind): Promise<CloudToolsItem[]>;
  prepareOpen(kind: CloudItemKind, id: string): Promise<{ path: string; id: string }>;
  prepareTarget(kind: CloudItemKind, id: string): Promise<{ path: string; id: string }>;
  notifySaved?(path: string): Promise<void>;
}

/** Adapts a local `CloudSyncManager` (offline cache + cloud sync) for MCP tools. */
export function cloudSyncBridge(sync: CloudSyncManager): CloudToolsBridge {
  return {
    listItems: async (kind) =>
      (await sync.listItems(kind)).map((e) => ({
        id: e.id,
        name: e.name,
        folder: e.folder,
        widthMm: e.widthMm,
        heightMm: e.heightMm,
        colorMode: e.colorMode,
        status: e.status,
        ...(e.localPath !== undefined ? { localPath: e.localPath } : {}),
      })),
    prepareOpen: async (kind, id) => {
      const r = await sync.prepareOpen(kind, id);
      return { path: r.path, id: r.entry.id };
    },
    prepareTarget: async (kind, id) => {
      const r = await sync.prepareTarget(kind, id);
      return { path: r.path, id: r.id };
    },
    notifySaved: async (p) => {
      await sync.notifyLocalSaved(p, { waitPushMs: 2500 }).catch(() => undefined);
    },
  };
}

const normalizeProjectId = (raw: string): string => (/\.vct$/i.test(raw.trim()) ? raw.trim() : `${raw.trim()}.vct`);
const normalizeTemplateId = (raw: string): string =>
  /\.vctt$/i.test(raw.trim()) ? raw.trim() : `${raw.trim().replace(/\.vct$/i, "")}.vctt`;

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

export const VECTOR_MCP_INSTRUCTIONS = [
  "Estás conectado en vivo al editor vectorial Vector mediante MCP.",
  "Cuando el usuario pregunte qué tiene seleccionado, qué está viendo, qué documento está abierto, o pida editar 'esto', 'lo seleccionado' o 'el documento actual' sin dar rutas ni IDs:",
  "- Llamá directamente a `get_selection` (no requiere `path`) para ver qué objetos o capas están seleccionados en el lienzo de Vector (IDs, nombres, texto, tipo y medidas combinadas en mm).",
  "- Llamá a `get_active_document` para conocer la ruta, nombre y resumen del documento abierto en el editor.",
  "- Usá `set_selection` para seleccionar nodos en el lienzo del usuario.",
  "Nunca digas que no podés ver la selección o el lienzo sin llamar primero a `get_selection` o `get_active_document`.",
  "",
  "Skill `vector` (lectura recomendada/obligatoria):",
  "- Tenés disponible la skill `vector` (`SKILL.md` y `references/schema.md`). Leela automáticamente antes de diseñar o editar nodos complejos, efectos, trazados Bézier, texto, variables, calco vectorial o plantillas.",
  "",
  "Reglas críticas de Vector (siempre vigentes):",
  "- Unidades: todas las coordenadas, dimensiones, trazos y efectos están en mm con origen (0, 0) arriba-izquierda. Única excepción: `font.size` en nodos `text` está en pt.",
  "- Posición: SIEMPRE dentro de `transform: { x, y, rotation, scaleX, scaleY }` (nunca `x`/`y` en el primer nivel del nodo).",
  "- Colores: SIEMPRE como objeto según el `colorMode` del documento: `{ space: 'rgb', r, g, b, a }` (0-255, a 0-1) o `{ space: 'cmyk', c, m, y, k, a }` (0-100, a 0-1); nunca strings `#hex`.",
  "- Parches: `style.stroke` (si no es `null`) requiere las 5 claves `{ color, width, cap, join, dash }`; `effects` reemplaza el objeto completo (`effects: null` los borra todos). En `group_nodes` con `clip: true`, el hermano de menor índice en el padre es la máscara de recorte.",
  "- Verificación visual: tras crear o modificar diseño/maquetación, llamá siempre a `render_preview` para revisar el resultado antes de responder.",
].join("\n");

export function registerTools(
  server: McpServer,
  backend: Backend,
  opts: { cloud?: CloudToolsBridge } = {},
): void {
  const cloud = opts.cloud ?? cloudSyncBridge(new CloudSyncManager({ pollIntervalMs: 0 }));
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
      bleed: z.unknown().optional().describe("Sangrado opcional en mm por lado: { top, right, bottom, left } (números ≥ 0)."),
      artboards: z
        .unknown()
        .optional()
        .describe("Varias mesas de trabajo iguales: { count (1–64), columns?, gap? en mm (por defecto 20) }, acomodadas por filas."),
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

  // ---------- contexto del editor y selección ----------
  server.registerTool(
    "get_active_document",
    {
      description: `Inspecciona el documento actualmente abierto y activo en el lienzo de Vector (ruta, nombre, medidas de página en mm, modo de color, resumen de la selección actual y lista de documentos abiertos). Llamala primero cuando el usuario pregunte qué está viendo/editando o pida cambios sin dar ruta. ${mmNote}`,
      inputSchema: {},
    },
    (async () => {
      try {
        const result = await backend.send(parseOperation({ op: "getActiveDocument" }));
        return text(JSON.stringify(result));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );
  server.registerTool(
    "get_selection",
    {
      description: `Ve e inspecciona qué objetos o capas tiene seleccionados el usuario en este momento en el lienzo de Vector: IDs seleccionados, nombre, tipo, texto y medidas combinadas (x, y, width, height, rotation) en mm. Llamala SIEMPRE que el usuario pregunte qué tiene seleccionado o pida cambiar 'esto' / 'lo seleccionado'. Si omitís \`path\`, usa el documento activo del editor. ${mmNote}`,
      inputSchema: {
        path: z.string().optional().describe("Ruta absoluta del .vct/.vctt (opcional: por defecto el documento activo del editor)."),
      },
    },
    (async (args: { path?: string }) => {
      try {
        const op = parseOperation({
          op: "getSelection",
          ...(typeof args.path === "string" && args.path.trim() !== "" ? { path: args.path } : {}),
        });
        return text(JSON.stringify(await backend.send(op)));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );
  server.registerTool(
    "set_selection",
    {
      description: `Selecciona en el lienzo los nodos indicados por \`ids\` (array vacío deselecciona) y devuelve las medidas combinadas (x, y, width, height, rotation) en mm. Si omitís \`path\`, usa el documento activo del editor. ${mmNote}`,
      inputSchema: {
        ids: z.array(z.string()).describe("IDs de los nodos a seleccionar (array vacío para deseleccionar)."),
        path: z.string().optional().describe("Ruta absoluta del .vct/.vctt (opcional: por defecto el documento activo del editor)."),
        scope: z.string().nullable().optional().describe("Opcional: ID del grupo en el que entrar (o null para salir)."),
      },
    },
    (async (args: { ids: string[]; path?: string; scope?: string | null }) => {
      try {
        const op = parseOperation({
          op: "setSelection",
          ids: args.ids,
          ...(typeof args.path === "string" && args.path.trim() !== "" ? { path: args.path } : {}),
          ...(args.scope !== undefined ? { scope: args.scope } : {}),
        });
        return text(JSON.stringify(await backend.send(op)));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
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
      node: z.record(z.string(), z.unknown()).describe("Nodo a crear, p. ej. {type:'rect', transform:{x, y}, width, height}."),
      parentId: z.string().optional().describe("Id del padre (por defecto, la primera capa)."),
      index: z.unknown().optional().describe("Posición entre los hermanos (entero)."),
    },
  );
  tool(
    "update_node",
    "updateNode",
    `Modifica propiedades de un nodo con un patch parcial (incluye \`blendMode\`: normal/multiply/screen/overlay/darken/lighten/color-dodge/color-burn/hard-light/soft-light/difference/exclusion/hue/saturation/color/luminosity, y \`effects\`: outline, blur, dropShadow, outerGlow, colorAdjust; \`null\` los quita; y \`extrude: { height, base }\` en mm para las vistas isométricas vinculadas). ${mmNote} Devuelve el resumen.`,
    { path, id, patch: z.record(z.string(), z.unknown()).describe("Propiedades a cambiar.") },
  );
  tool("delete_node", "deleteNode", "Elimina un nodo. Devuelve el resumen.", { path, id });
  tool(
    "prune_assets",
    "pruneAssets",
    "Elimina del documento las imágenes y PDFs que ningún nodo ni variable usa (las fuentes no se tocan). Se puede deshacer con undo. Devuelve los ids eliminados (`removed`) y el resumen.",
    { path },
  );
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

  tool(
    "set_bleed",
    "setBleed",
    `Define el sangrado del documento: la zona que se extiende más allá del borde de corte. ${mmNote} \`bleed\` es { top, right, bottom, left } (≥ 0); null lo quita. Devuelve el resumen.`,
    { path, bleed: z.unknown().describe("{ top, right, bottom, left } en mm, o null para quitar el sangrado.") },
  );

  // ---------- mesas de trabajo ----------
  server.registerTool(
    "list_artboards",
    {
      description:
        "Lista las mesas de trabajo del documento ({ id, name, x, y, width, height } en mm). La primera es la página y está en (0, 0). `path` es absoluta.",
      inputSchema: { path },
    },
    (async (args: Record<string, unknown>) => {
      try {
        const r = await backend.send(parseOperation({ op: "summary", ...args }));
        return text(JSON.stringify({ artboards: (r as { summary: { artboards: unknown } }).summary.artboards }));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );
  tool(
    "create_artboard",
    "addArtboard",
    `Agrega una mesa de trabajo. Comparte las capas del documento. ${mmNote} Sin x/y queda a la derecha de las demás; sin width/height copia el tamaño de la página. Devuelve el resumen y \`ids\` con el id de la mesa.`,
    {
      path,
      name: z.string().optional().describe("Nombre (por defecto «Mesa N»)."),
      x: z.unknown().optional().describe("Posición x en mm."),
      y: z.unknown().optional().describe("Posición y en mm."),
      width: z.unknown().optional().describe("Ancho en mm (> 0)."),
      height: z.unknown().optional().describe("Alto en mm (> 0)."),
    },
  );
  tool(
    "update_artboard",
    "updateArtboard",
    `Renombra, redimensiona o mueve una mesa. Mover arrastra el arte cuyo centro está dentro de la mesa (withContent: false mueve solo la mesa). La primera mesa es la página: no se mueve. ${mmNote} Devuelve el resumen.`,
    {
      path,
      id: z.string().describe("Id de la mesa (ver list_artboards)."),
      name: z.string().optional(),
      x: z.unknown().optional().describe("Nueva posición x en mm."),
      y: z.unknown().optional().describe("Nueva posición y en mm."),
      width: z.unknown().optional().describe("Nuevo ancho en mm (> 0)."),
      height: z.unknown().optional().describe("Nuevo alto en mm (> 0)."),
      withContent: z.boolean().optional().describe("Al mover: llevar el arte de la mesa (por defecto true)."),
    },
  );
  tool(
    "delete_artboard",
    "removeArtboard",
    "Elimina una mesa de trabajo; el arte queda en el lienzo. Eliminar la primera promueve la siguiente a página. No se puede borrar la única mesa.",
    { path, id: z.string().describe("Id de la mesa.") },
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
      property: z.string().describe("Propiedad, p. ej. style.fill, style.stroke.color, asset, extrude.height."),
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
    "Exporta el documento a pdf (PDF/X-4:2008 por defecto), svg o png en `outPath` (ruta absoluta). La extensión de `outPath` debe coincidir con `format` (.pdf, .svg o .png); nunca puede ser un .vct, .autosave, .discarded ni .tmp (falla con INVALID_PATH).",
    {
      path,
      format: z.string().describe("Formato: pdf, svg o png."),
      outPath: z.string().describe("Ruta absoluta del archivo de salida, con la extensión del formato (.pdf, .svg o .png)."),
      dpi: z.unknown().optional().describe("Resolución en dpi (número > 0, solo png)."),
      includeReferences: z.boolean().optional(),
      includeBleed: z.boolean().optional().describe("pdf y svg: amplía la salida con el sangrado del documento (png exporta solo la página)."),
      cropMarks: z.boolean().optional().describe("Solo pdf, con includeBleed: agrega marcas de corte fuera del sangrado."),
      artboards: z
        .array(z.string())
        .optional()
        .describe("IDs de mesas de trabajo a exportar. pdf: una página por mesa (por defecto todas); svg y png: una sola mesa (por defecto la primera)."),
      pdfStandard: z
        .enum(["pdf-x4", "standard"])
        .optional()
        .describe("Estándar PDF (solo pdf): pdf-x4 (PDF/X-4:2008, por defecto) o standard (PDF 1.7)."),
      colorProfile: z
        .enum(["swop-v2", "us-swop-v2", "fogra39", "srgb"])
        .optional()
        .describe(
          "Perfil ICC de salida para PDF/X-4 (solo pdf): swop-v2 (SWOP 2006 Coated #3 v2, por defecto), us-swop-v2 (U.S. Web Coated SWOP v2), fogra39 (CMYK ISO Coated v2 300%) o srgb (RGB).",
        ),
      convertImagesToCmyk: z
        .boolean()
        .optional()
        .describe(
          "Convierte imágenes raster y efectos a DeviceCMYK usando el perfil ICC elegido (por defecto true en PDF/X-4 CMYK; false conserva imágenes sRGB con perfil ICC).",
        ),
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
  tool(
    "trace_image",
    "traceImage",
    "Vectoriza un nodo de imagen (Image Trace con VTracer) creando un grupo de trazados Bézier editables exactamente alineado a la imagen en una sola acción deshacible. Presets: logo_bw, silhouette, colors_3, colors_6, colors_16, grayscale, illustration, high_fidelity. Devuelve groupId, stats y resumen.",
    {
      path,
      nodeId: z.string().describe("Id del nodo image a vectorizar."),
      options: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "Opciones de calco: preset, mode (color|grayscale|bw|silhouette), clustering (color-cluster|watershed), hierarchical (stacked|cutout), curveMode (spline|polygon|pixel), maxColors, palette ([#rrggbb]), colorPrecision, layerDifference, watershedDetail, binaryThreshold, adaptive, filterSpeckle, cornerThreshold, lengthThreshold, spliceThreshold, simplify, ignoreWhite, ignoreWhiteThreshold, groupByColor, maxDimension, sourceAction (hide|keep|delete).",
        ),
    },
  );
  tool(
    "expand_outline",
    "expandOutline",
    "Expande el efecto de borde/contorno (outline) de un nodo a un trazado Bézier vectorial editable (PathNode) ubicado detrás del objeto (ideal para líneas de corte / troquel).",
    {
      path,
      nodeId: z.string().describe("Id del nodo cuyo borde se expande a trazado vectorial."),
      outline: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Opcional: borde { enabled, width, color, distance, fill } si aún no está aplicado al nodo."),
    },
  );

  // ---------- nube y plantillas globales ----------
  server.registerTool(
    "list_global_templates",
    {
      description:
        "Lista las plantillas globales (.vctt) de Vector Cloud disponibles (también offline desde la caché local). Devuelve id, dimensiones en mm, modo de color y estado.",
      inputSchema: {},
    },
    (async () => {
      try {
        const templates = await cloud.listItems("template");
        return text(JSON.stringify({ templates }));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );

  server.registerTool(
    "list_cloud_projects",
    {
      description:
        "Lista los proyectos (.vct) de Mi Nube (Vector Cloud) con su id relativo, carpeta, medidas en mm, modo de color y estado de sincronización.",
      inputSchema: {},
    },
    (async () => {
      try {
        const projects = await cloud.listItems("project");
        return text(JSON.stringify({ projects }));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );

  server.registerTool(
    "open_cloud_project",
    {
      description:
        "Descarga (si hace falta y hay conexión) y abre un proyecto de Mi Nube por su `id` (ej. `funko/tete.vct` o `tete`). Devuelve `id`, `path` (para pasar a las demás herramientas) y el resumen del documento.",
      inputSchema: {
        id: z.string().describe("Id relativo del proyecto en Mi Nube (ej. `tete.vct` o `funko/tete`)."),
        recover: z.boolean().optional().describe("true: recuperar autosave; false: descartarlo."),
      },
    },
    (async (args: { id: string; recover?: boolean }) => {
      try {
        const projId = normalizeProjectId(args.id);
        const prep = await cloud.prepareOpen("project", projId);
        const operation = parseOperation({
          op: "open",
          path: prep.path,
          ...(args.recover === undefined ? {} : { recover: args.recover }),
        });
        const result = (await backend.send(operation)) as Record<string, unknown>;
        return text(JSON.stringify({ id: prep.id, path: prep.path, ...result }));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );

  server.registerTool(
    "new_from_global_template",
    {
      description:
        "Crea un documento .vct nuevo a partir de una plantilla global (.vctt) por su `templateId` (ej. `funko-estandar` o `funko-estandar.vctt`, funciona también offline). Guardalo en Mi Nube pasando `cloudId` (ej. `funko/tete-07.vct`) o en una ruta local pasando `path` (absoluta).",
      inputSchema: {
        templateId: z.string().describe("Id de la plantilla global (con o sin `.vctt`)."),
        cloudId: z
          .string()
          .optional()
          .describe("Id relativo de destino en Mi Nube (ej. `funko/tete-07.vct`). Exclusivo con `path`."),
        path: z.string().optional().describe("Ruta absoluta local `.vct` de destino. Exclusivo con `cloudId`."),
        name: z.string().optional().describe("Nombre interno del documento nuevo."),
      },
    },
    (async (args: { templateId: string; cloudId?: string; path?: string; name?: string }) => {
      try {
        const hasCloud = typeof args.cloudId === "string" && args.cloudId.trim() !== "";
        const hasPath = typeof args.path === "string" && args.path.trim() !== "";
        if (hasCloud === hasPath) {
          return errorResult(
            new VectorError("INVALID_OPERATION", "indicá exactamente uno de `cloudId` (para Mi Nube) o `path` (ruta local absoluta)"),
          );
        }
        const tplId = normalizeTemplateId(args.templateId);
        const tpl = await cloud.prepareOpen("template", tplId);
        let destPath: string;
        let resolvedCloudId: string | undefined;
        if (hasCloud) {
          const target = await cloud.prepareTarget("project", normalizeProjectId(args.cloudId!));
          destPath = target.path;
          resolvedCloudId = target.id;
        } else {
          destPath = args.path!;
        }
        const operation = parseOperation({
          op: "newFromTemplate",
          path: destPath,
          templatePath: tpl.path,
          ...(args.name !== undefined ? { name: args.name } : {}),
        });
        const result = (await backend.send(operation)) as Record<string, unknown>;
        if (resolvedCloudId !== undefined) await cloud.notifySaved?.(destPath);
        return text(
          JSON.stringify({
            templateId: tpl.id,
            path: destPath,
            ...(resolvedCloudId !== undefined ? { cloudId: resolvedCloudId } : {}),
            ...result,
          }),
        );
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );

  server.registerTool(
    "save_global_template",
    {
      description:
        "Guarda el documento abierto (`path`) como plantilla global `.vctt` en la nube (`templateId`, ej. `caja-2pack` o `caja-2pack.vctt`) sin cambiar el proyecto abierto.",
      inputSchema: {
        path,
        templateId: z.string().describe("Id de la plantilla global de destino (con o sin `.vctt`)."),
        overwrite: z.boolean().optional().describe("true: reemplazar si la plantilla ya existe."),
      },
    },
    (async (args: { path: string; templateId: string; overwrite?: boolean }) => {
      try {
        const tplId = normalizeTemplateId(args.templateId);
        const target = await cloud.prepareTarget("template", tplId);
        const operation = parseOperation({
          op: "save",
          path: args.path,
          saveAs: target.path,
          copy: true,
          ...(args.overwrite ? { overwrite: true } : {}),
        });
        const result = (await backend.send(operation)) as Record<string, unknown>;
        await cloud.notifySaved?.(target.path);
        return text(JSON.stringify({ templateId: target.id, ...result }));
      } catch (e) {
        return errorResult(e);
      }
    }) as never,
  );
}
