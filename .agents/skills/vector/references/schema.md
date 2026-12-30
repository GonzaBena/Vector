# Referencia de esquemas de Vector (MCP)

Referencia exacta de las estructuras aceptadas por `create_node`, `update_node`, `add_variable`, `bind_variable`, `trace_image`, `expand_outline` y `export`.

---

## Colores (`Color`)

Siempre objetos con `space` (nunca strings `#hex`):

```json
{ "space": "rgb", "r": 255, "g": 120, "b": 0, "a": 1 }
```
- `r`, `g`, `b`: `0..255` · `a`: `0..1`

```json
{ "space": "cmyk", "c": 0, "m": 60, "y": 100, "k": 0, "a": 1 }
```
- `c`, `m`, `y`, `k`: `0..100` · `a`: `0..1`

Usá el mismo `space` que `doc.colorMode`.

---

## Propiedades comunes de todos los nodos

Al llamar a `create_node`, todas las propiedades opcionales se completan con los valores por defecto del documento (`id` se genera automáticamente si se omite):

```json
{
  "name": "Etiqueta opcional",
  "transform": { "x": 10, "y": 20, "rotation": 0, "scaleX": 1, "scaleY": 1 },
  "opacity": 1,
  "visible": true,
  "locked": false,
  "style": {
    "fill": { "space": "rgb", "r": 255, "g": 255, "b": 255, "a": 1 },
    "stroke": {
      "color": { "space": "rgb", "r": 0, "g": 0, "b": 0, "a": 1 },
      "width": 0.25,
      "cap": "butt",
      "join": "miter",
      "dash": []
    }
  }
}
```

- `transform`: `x`, `y` en **mm**; `rotation` en **grados**; `scaleX`, `scaleY` factores de escala (negativo espeja). Puede pasarse parcial (`{ "x": 15, "y": 30 }`).
- `opacity`: `0..1`.
- `style.fill`: `Color | null`.
- `style.stroke`: `Stroke | null`. Cuando NO es `null`, **debe incluir las 5 claves**:
  - `color`: `Color`
  - `width`: número `>= 0` (mm)
  - `cap`: `"butt" | "round" | "square"`
  - `join`: `"miter" | "round" | "bevel"`
  - `dash`: array de números `>= 0` en mm (ej. `[]` sólido, `[3, 2]` punteado/doblez)
- Claves inmutables en `update_node`: `id`, `type`, `children`.

---

## Tipos de nodos (`create_node`)

### `rect`
```json
{
  "type": "rect",
  "name": "Fondo",
  "transform": { "x": 0, "y": 0 },
  "width": 100,
  "height": 60,
  "radius": [4, 4, 4, 4],
  "style": { "fill": { "space": "cmyk", "c": 10, "m": 0, "y": 20, "k": 0, "a": 1 }, "stroke": null }
}
```
- `width`, `height`: mm (`>= 0`).
- `radius`: tupla de 4 números `[topLeft, topRight, bottomRight, bottomLeft]` en mm (`[0, 0, 0, 0]` por defecto).

### `ellipse`
```json
{
  "type": "ellipse",
  "transform": { "x": 20, "y": 20 },
  "width": 30,
  "height": 30
}
```
- `width`, `height`: diámetro horizontal y vertical en mm (`>= 0`).

### `line`
```json
{
  "type": "line",
  "name": "Línea de doblez",
  "transform": { "x": 0, "y": 0 },
  "points": [{ "x": 10, "y": 20 }, { "x": 90, "y": 20 }],
  "style": {
    "fill": null,
    "stroke": {
      "color": { "space": "cmyk", "c": 100, "m": 0, "y": 0, "k": 0, "a": 1 },
      "width": 0.25,
      "cap": "butt",
      "join": "miter",
      "dash": [3, 2]
    }
  }
}
```
- `points`: exactamente 2 puntos `[{ x, y }, { x, y }]` locales al nodo (mm).

### `path` (trazado Bézier)
```json
{
  "type": "path",
  "transform": { "x": 0, "y": 0 },
  "subpaths": [
    {
      "closed": true,
      "points": [
        { "x": 0, "y": 0, "in": null, "out": null, "kind": "corner" },
        { "x": 40, "y": 0, "in": { "x": 30, "y": -10 }, "out": { "x": 50, "y": 10 }, "kind": "smooth" },
        { "x": 40, "y": 30, "in": null, "out": null, "kind": "corner" }
      ]
    }
  ]
}
```
- Cada `PathPoint` tiene: `x`, `y` (ancla en mm), `in` y `out` (`{ x, y } | null`, posiciones **absolutas en el espacio local del nodo**, NO relativas al ancla), y `kind`: `"corner" | "smooth" | "symmetric"`.

### `text`
```json
{
  "type": "text",
  "name": "Título",
  "transform": { "x": 15, "y": 20 },
  "content": "{{titulo}}",
  "mode": "box",
  "width": 80,
  "height": 25,
  "font": {
    "family": "Noto Sans",
    "weight": 700,
    "style": "normal",
    "size": 24
  },
  "lineHeight": 1.2,
  "align": "center",
  "verticalAlign": "middle",
  "letterSpacing": 0,
  "wordSpacing": 0,
  "paragraphSpacing": 0.3,
  "textTransform": "none",
  "underline": false,
  "strikethrough": false,
  "ligatures": true,
  "kerning": true,
  "overflow": "shrink"
}
```
- `mode`: `"point"` (texto libre) o `"box"` (caja de `width` × `height` mm con salto de línea).
- `font.size`: en **pt** (`> 0`). `font.weight`: número positivo (ej. `400`, `700`). `font.style`: `"normal" | "italic"`.
- `align`: `"left" | "center" | "right" | "justify"`.
- `verticalAlign` (opcional, defecto `"top"`): `"top" | "middle" | "bottom"`.
- `letterSpacing`, `wordSpacing`: fracción del tamaño de fuente (`em`, `-2..10`).
- `paragraphSpacing`: espacio extra entre párrafos `\n` (`em`, `0..20`).
- `textTransform`: `"none" | "uppercase" | "lowercase" | "capitalize"`.
- `overflow`: `"shrink"` (achica `font.size` en `mode: "box"` para que entre) o `"visible"`.

### `image` y `reference`
- Normalmente se crean con `import_image` o `import_pdf` (que embeben el asset y calculan dimensiones).
- En `update_node` sobre `image`: `width`, `height`, `fit` (`"fill" | "fit" | "keep"`), `asset` (id de un asset existente).

### `group`
- No se puede pasar `children` en `create_node` con `type: "group"`. Creá los hijos y usá `group_nodes` (`{ ids, clip? }`).
- En `update_node`: `clip` (`boolean`), `labelColor` (`"#rrggbb"` o `null` para quitar).
- Cuando `clip: true`, `children[0]` es la máscara de recorte (no se pinta) y `children.slice(1)` son los elementos recortados.

---

## Efectos (`effects`)

Todos opcionales dentro de `effects`. Para borrar todos los efectos de un nodo: `update_node` con `patch: { effects: null }`. Para modificar un efecto sin perder otros, leé primero `node.effects` con `get_node`.

```json
{
  "effects": {
    "outline": {
      "enabled": true,
      "width": 0.5,
      "color": { "space": "cmyk", "c": 0, "m": 100, "y": 0, "k": 0, "a": 1 },
      "distance": 2,
      "fill": { "space": "cmyk", "c": 0, "m": 0, "y": 0, "k": 0, "a": 1 }
    },
    "blur": {
      "enabled": true,
      "radius": 1.5
    },
    "dropShadow": {
      "enabled": true,
      "offsetX": 1.5,
      "offsetY": 1.5,
      "blur": 2,
      "color": { "space": "rgb", "r": 0, "g": 0, "b": 0, "a": 0.35 }
    },
    "outerGlow": {
      "enabled": true,
      "blur": 3,
      "spread": 0.5,
      "color": { "space": "rgb", "r": 255, "g": 230, "b": 0, "a": 0.8 }
    },
    "colorAdjust": {
      "enabled": true,
      "brightness": 0,
      "contrast": 10,
      "saturation": 0,
      "grayscale": 0
    }
  }
}
```
- `outline.width`, `outline.distance`, `blur.radius`, `dropShadow.offsetX/Y/blur`, `outerGlow.blur/spread`: en **mm**.
- `outline.fill`: `Color | null` (`null` = transparente entre objeto y borde).
- `colorAdjust`: `brightness`/`contrast`/`saturation` en `-100..100`; `grayscale` en `0..100`.

---

## Volumen y vista isométrica

- `extrude: { "height": 20, "base": 0 }` en `rect`, `ellipse` y `path` cerrados: altura y elevación en mm. `extrude: null` lo quita. No cambia el dibujo en planta.
- Vista vinculada: creá un `group` con `isoView` y sin hijos; las caras se generan solas y se regeneran cuando cambian los originales (no edites los hijos: se reemplazan).

```json
{ "type": "group", "name": "Vista isométrica", "transform": { "x": 150, "y": 60 },
  "isoView": { "sourceIds": ["<id>"], "corner": "se", "scale": 1, "shading": "soft" } }
```

- El origen del grupo es el centro de la planta a nivel del piso. `corner` (esquina más cercana a quien mira): `se` | `sw` | `nw` | `ne`. `scale`: 0,01 a 100. `shading`: `soft` | `strong` | `none`.
- Un patch de `isoView` lleva el objeto completo; `isoView: null` corta el vínculo.

---

## Variables y bindings

### `add_variable`
`name` debe cumplir `/^[a-z][a-z0-9_]*$/`.

```json
{ "name": "producto", "type": "text", "value": "Caja Edición Especial" }
{ "name": "ancho_etiqueta", "type": "number", "value": 85 }
{ "name": "color_marca", "type": "color", "value": { "space": "cmyk", "c": 100, "m": 40, "y": 0, "k": 0, "a": 1 } }
{ "name": "foto_frente", "type": "image", "value": "<assetId>" }
```

### `bind_variable` (`property`)
| `property` | Tipo de variable requerido | Nodos compatibles |
| --- | --- | --- |
| `style.fill` | `color` | Cualquier nodo |
| `style.stroke.color` | `color` | Nodos que ya tienen `style.stroke !== null` |
| `asset` | `image` (valor = `assetId` de imagen existente) | `image` |
| `width` / `height` | `number` (`>= 0`, mm) | `rect`, `ellipse`, `text`, `image`, `reference` |
| `radius` | `number` (`>= 0`, mm, aplica a las 4 esquinas) | `rect` |
| `opacity` | `number` (`0..1`) | Cualquier nodo |
| `transform.x` / `transform.y` | `number` (mm) | Cualquier nodo |
| `transform.rotation` | `number` (grados) | Cualquier nodo |
| `extrude.height` / `extrude.base` | `number` (`>= 0`, mm) | `rect`, `ellipse`, `path` |

Para texto interpolado no hace falta `bind_variable`: escribí `{{nombre_variable}}` dentro de `content` en un nodo `text`.

---

## Opciones de `trace_image`

- `preset`: `"logo_bw"` | `"silhouette"` | `"colors_3"` | `"colors_6"` | `"colors_16"` | `"grayscale"` | `"illustration"` | `"high_fidelity"`
- `mode`: `"color"` | `"grayscale"` | `"bw"` | `"silhouette"`
- `clustering`: `"color-cluster"` | `"watershed"`
- `hierarchical`: `"stacked"` | `"cutout"`
- `curveMode`: `"spline"` | `"polygon"` | `"pixel"`
- `maxColors`: `2..256` o `null` (auto)
- `palette`: `["#rrggbb", ...]` (1..64 colores fijos)
- `ignoreWhite`: `boolean` (`ignoreWhiteThreshold`: `200..255`)
- `simplify`: `0..10` (px; `0.8–1.5` produce curvas más limpias con menos nodos)
- `filterSpeckle`: `0..128` (px²)
- `groupByColor`: `boolean`
- `sourceAction`: `"hide"` (defecto) | `"keep"` | `"delete"`

---

## Opciones de `export`

- `format`: `"pdf"` | `"svg"` | `"png"` (debe coincidir con la extensión de `outPath`).
- `pdfStandard` (solo PDF): `"pdf-x4"` (PDF/X-4:2008, defecto) | `"standard"` (PDF 1.7).
- `colorProfile` (solo PDF): `"swop-v2"` (defecto) | `"us-swop-v2"` | `"fogra39"` | `"srgb"`.
- `convertImagesToCmyk` (solo PDF): `boolean` (por defecto `true` en PDF/X-4 CMYK).
- `dpi` (solo PNG): número `> 0`.
- `includeReferences`: `boolean` (por defecto `false`, omite nodos `reference`).
- `artboards`: `string[]` de ids de mesa (ver `list_artboards`). PDF: esas páginas en orden de documento (defecto: todas). SVG/PNG: un solo id (defecto: la primera mesa). Id inexistente → `ARTBOARD_NOT_FOUND`.
- `includeBleed` (pdf, svg): `boolean`, amplía cada mesa con el sangrado del documento (`set_bleed`).
- `cropMarks` (solo pdf, con `includeBleed`): `boolean`, marcas de corte fuera del sangrado.

---

## Mesas de trabajo y sangrado

- Mesa: `{ id, name, x, y, width, height }` en mm. `artboards[0]` es la página, siempre en `(0, 0)` y con el tamaño de `page`.
- `create_document.artboards`: `{ count: 1–64, columns?: entero, gap?: mm (defecto 20) }` — mesas iguales a la página, por filas.
- `create_artboard`: `{ name?, x?, y?, width?, height? }`.
- `update_artboard`: `{ id, name?, x?, y?, width?, height?, withContent? }` (mover arrastra el arte centrado en la mesa salvo `withContent: false`; la primera mesa no se mueve).
- `delete_artboard`: `{ id }`.
- `set_bleed`: `{ bleed: { top, right, bottom, left } | null }`, mm ≥ 0.
