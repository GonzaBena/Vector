# Final whole-branch review: `@vector/core` (feat/core, 2642946..105537e)

Reviewer: final whole-branch reviewer (read-only). Method: read every `src/` module in full, plus the spec, plan (Global Constraints, Review Focus), ledger, and e2e and export tests. I ran throwaway probes under the scratchpad (`rv/probe.test.ts`, `rv/dash.test.ts`, `rv/consumer/`) against the real sources. The suite was not re-run (188/188 per controller).

## Strengths

- **Command core is solid.** `applyCommand` (commands/apply.ts) never mutates its input, so a failing `batch` is atomic. Inverses are JSON-safe (`null` means unset). `createNode` and `updateNode` use `parseStrict`, which stores zod's parsed output and rejects unknown keys. Global id uniqueness is enforced (`assertFreshIds`). Inverse ordering for batches is correct. This is a good base for plan 2's hub relaying commands.
- **One resolve feeds both exporters.** `exportSvg` and `exportPdf` both call `resolveDocument` and draw text from the same `layouts` outlines. Shape geometry comes from the same `nodeToSubpaths`. SVG/PDF parity is structurally guaranteed for geometry, text, transforms, clip semantics (nonzero, mask in the group's space, hidden mask still clips, group mask leaves content unclipped) and reference placeholders.
- **The print path is accurate.** The page is `mm * 72/25.4` exactly. One base `cm` flips y-down mm into PDF points, so stroke widths and dashes stay in mm user space. CMYK goes through `k/K` with `value/100` and never through RGB (pdf.ts:121-129). The image unit square is flipped correctly (pdf.ts:184). XObjects are embedded once per asset.
- **The plan's Review Focus is covered by tests:**
  - missing glyphs: `.notdef`, test text.test.ts:125
  - missing variable: stays literal and is reported
  - damaged `.vct`: VctError codes, including a truncated zip and non-advancing migrations
  - radius clamp: shapes.ts:13-14
  - shrink stops at 1pt with `overflow: true`, using an integer-tenths binary search that terminates (layout.ts:133-149)
- **No DOM or Node use is enforced by tooling,** not by convention: `types: []`, the local DOM-free `opentype.d.ts`, and a separate test tsconfig. A grep confirms `src/` only touches `globalThis.crypto.getRandomValues`, which exists in both runtimes.
- **`.vct` reading is defensive.** It returns the parsed (stripped) document, rejects files newer than the app and unknown versions, validates asset paths on both read and write, and stores png/jpeg/pdf entries uncompressed.

## Issues

### Critical (must fix)

None.

### Important (should fix before merge)

**I1. An all-zero dash array produces an invalid PDF.**
- Where: `src/export/pdf.ts:134`, and SVG parity at `src/export/svg.ts:57`.
- Confirmed by probe: `dash: [0, 0]`, which the schema allows (`z.array(nonNeg)`), emits `[0 0] 0 d`. ISO 32000 requires the dash elements to be not all zero. Acrobat and some RIPs reject or warn on this; the SVG renders it as solid.
- Why it matters: this PDF goes straight to the print shop. A user typing "0" in a dash field would be enough.
- Fix (one line in each exporter): emit `d` / `stroke-dasharray` only when `dash.some(v => v > 0)`. Optionally also refine the schema.

**I2. Exports silently drop text and discard all resolve issues.**
- Where:
  - `src/export/pdf.ts:218-219` and `:152,189`
  - `src/export/svg.ts:128-129` and `:76,103-104`
  - `src/variables/resolve.ts:123-133`
- Confirmed by probe:
  - A text node whose family isn't in the `FontLibrary`, or any export called without `opts.fonts` (it is optional), produces a PDF/SVG with no text at all and no error. The output is `<svg ...><g></g></svg>`.
  - The `issues` array is thrown away, so `missing_font`, `missing_variable` (a literal `{{numero}}` printed on the box), `type_mismatch` and `text_overflow` never reach whoever exports.
  - Compounding this, a clip group whose mask is text with no layout exports its image unclipped in both formats (the T9 deferred minor).
- Why it matters: the spec's anti-goal is that the exported PDF must match the screen, and the boxes get printed. Plan 2's `export` MCP tool and plan 3's export button would both silently ship a box with no name.
- Why fix it now: changing the return type later is a breaking API change.
- Fix, pick one:
  - (a) Return `{ bytes|svg, issues }`.
  - (b) Add `ExportError("MISSING_FONT")` thrown when a visible text node has no layout, and make `fonts` required.
  - (c) Both. At minimum the exporters must not be the quiet path.

**I3. `createLayer` stores its payload unparsed, which can make undo throw permanently.**
- Where: `src/commands/apply.ts:212-217`.
- `createLayer` uses `validate` (non-strict) and stores `cmd.layer` as given, so child nodes keep unknown keys.
- Confirmed by probe:
  1. `createLayer` with a child carrying `foo: 1`.
  2. `deleteNode` that child.
  3. `undo()` throws `CommandError INVALID_VALUE: unknown property "foo"`.
  4. `canUndo()` stays true and every later undo throws the same error.
- Why it matters: History is stuck. This is exactly the T4 "CARRY" hazard, closed for `readVct` but still open through the public command API that plan 2's MCP/hub will drive. It hits the anti-goal "an AI edit that can't be undone".
- Fix: `const layer = parseStrict(LayerSchema, cmd.layer)` and store `layer`.
- Do the same, for consistency, in `addVariable`, `setVariable` and `addAsset`. Those store raw input too; it is harmless today but leaks junk into the in-memory doc, so the save-then-reopen document is no longer equal to the in-memory one.

**I4. Commands accept assets that `writeVct` then refuses: the document becomes unsaveable.**
- Where: `src/commands/apply.ts:279-286` against `src/vct/vct.ts:41-55`.
- `addAsset` only checks `AssetSchema` (`path: min(1)`). `writeVct` requires `^assets/[^/]+$` and unique paths, and throws `INVALID_DOCUMENT` otherwise.
- Why it matters: one bad `addAsset` (from MCP in plan 2, or editor import code in plan 3) makes every save and autosave fail until the user happens to undo past it. That hits the "losing work" anti-goal.
- Fix: share `checkAssetPaths`'s rule with `addAsset` (regex plus uniqueness against `doc.assets`), and throw `INVALID_VALUE`.

**I5. Core cannot be type-checked from another package (TS7016 in fonts.ts).**
- Where: `src/text/fonts.ts:1`, `src/text/opentype.d.ts`, and `tsconfig.test.json` (which includes the `.d.ts` by hand).
- `opentype.js` ships no types. The local ambient `declare module "opentype.js"` file is only seen by core's own `include: ["src"]`.
- Confirmed by probe: a consumer tsconfig importing `packages/core/src/index` (exactly what plan 2's server and plan 3's editor will do, since `"main": "src/index.ts"`) fails with `src/text/fonts.ts(1,27): error TS7016: Could not find a declaration file for module 'opentype.js'`.
- Why it matters: it is load-bearing for plans 2 and 3 and cheap to fix now.
- Fix: add `/// <reference path="./opentype.d.ts" />` at the top of `fonts.ts`, and drop the manual include from `tsconfig.test.json` so the reference is what's exercised.

### Minor

- **M1. Miter limit parity** (`svg.ts:53-59`, `pdf.ts:131-135`). Neither exporter sets a miter limit. SVG defaults to 4; PDF and Canvas default to 10. Acute corners (flaps, badges, stars) get a long miter spike in the PDF and the plan-3 canvas, but a bevel in the SVG. Fix: emit `stroke-miterlimit="10"` in the SVG, or `M 4` in the PDF; pick one and document it for plan 3.
- **M2. CMYK documents can hold RGB colors** (`model/factory.ts:53-125`, where `mode` defaults to `"rgb"`; `pdf.ts:121-129`). Factories ignore `doc.colorMode` unless the caller passes it, and commands don't enforce it. A `createRect()` added to a CMYK document exports DeviceRGB white/black (probe confirmed). The spec's "Decisiones propias" says the PDF carries color in the document's space. At minimum, plan 2's MCP `create_node` must pass `doc.colorMode`. Consider a core `createNodeFor(doc, kind, partial)` helper.
- **M3. Format invariants are not enforced on read** (`schema.ts:216-227`, `vct.ts:94-101`).
  - `assets` record key may differ from `asset.id`. The probe accepted key `a` with id `b`; bytes are then keyed by `b` while exporters look up the mime by key (`pdf.ts:161`, `svg.ts:96`).
  - Duplicate node/layer ids load fine, but every command assumes they are unique (`findNode` returns the first match).
  - Add a `superRefine` to `DocumentSchema` now, before files exist in the wild.
- **M4. Malformed command envelopes throw TypeError, not CommandError** (`apply.ts:130,162,334`). Probe: `updateNode` with `patch: null` gives "Cannot convert undefined or null to object"; `batch` without `commands` gives "not iterable"; `moveNode` with `index: "x"` is accepted and inserts at the front. Plan 2 will relay JSON commands over the hub. Export a zod `CommandSchema` from core (additive, can land at the start of plan 2).
- **M5. The public API is wider than intended** (`index.ts:7,15,20`).
  - `export *` re-exports `insertNodeIn`/`removeNodeIn`/`updateNodeIn`, which edit documents outside History. Plans 2/3 could bypass undo with them.
  - It also re-exports a mutable `MIGRATIONS` table.
  - Error types are inconsistent: `nodeBounds`/`nodeWorldMatrix` throw plain `Error("NODE_NOT_FOUND")` (`bounds.ts:59,104`) and `invert` throws plain `Error("SINGULAR_MATRIX")`, while everything else uses a coded error class.
  - Trimming the barrel is cheapest now, before anything imports these.
- **M6. Silent font substitution** (`fonts.ts:50-58`). A request for weight 700 or italic, when only Regular is embedded, resolves to Regular with no issue (probe: `issues: []`). The screen and the PDF agree, but the user never learns that Bold wasn't embedded. Add a `font_substituted` issue. Related: `FontLibrary.add` lets opentype's raw parse error escape on damaged font bytes (`fonts.ts:39`); wrap it in a coded error.
- **M7. A zero-size page exports a 0×0 MediaBox** (`schema.ts:220` `nonNeg`; `pdf.ts:225`). Use `.positive()` for `page.width`/`page.height`.
- **M8. Circular import `vct.ts` ↔ `migrations.ts`** (`migrations.ts:1`). It works only because `VctError` is used lazily. Move `VctError` to its own module.
- **M9. `updateNode` merges `style` only one level** (`apply.ts:136`), so `{style:{stroke:{width:2}}}` is rejected (probe: INVALID_VALUE). That is a defensible choice, but document it in the MCP tool description in plan 2, or merge `style.stroke` too.

## Deferred-minor triage (from progress.md)

| Task | Deferred item | Ruling | Reason |
|---|---|---|---|
| T1 | color fns don't clamp inputs | stay deferred | Schema validation guards stored colors; only raw helper calls are affected. |
| T1 | thin extra coverage | stay deferred | — |
| T1 | no `exports` field in package.json | **plan 2, first task** | Node can't run `src/*.ts` with extensionless imports. Plan 2 must choose bundler/tsx or add `exports` + `types`. Pair with I5. |
| T2 | explicit-`undefined` override in factories | **fix at start of plan 2** (cheap) | MCP `create_node` will naturally do `createRect({width: args.width})`; this fails later with a confusing INVALID_VALUE. Strip undefined in factories. |
| T2 | `createGroup` passes "rgb" to base | stay deferred | No style on groups; harmless. |
| T3 | NaN index → front | stay deferred, covered by M4 | JSON can't carry NaN; a CommandSchema covers it. |
| T3 | `updateNodeIn` doesn't guard id change | closed | T4 rejects id/type/children in patches. |
| T4 | ungroup ignores group `visible:false`/`locked` | stay deferred, **plan 3 must address** | Ungrouping a hidden group reveals its children, which then print. Visible on screen and undoable, so not merge-blocking. |
| T4 | moveNode/createLayer non-integer index | stay deferred, covered by M4 | — |
| T4 | `{foo: undefined}` bypass | closed | Subsumed by the I3 ruling (undefined rejected). |
| T4 | CARRY: undo throws on extra keys in in-memory nodes | **MUST FIX: I3** | Closed for readVct, still open via `createLayer`. Reproduced. |
| T4 | updateDocument/updateLayer store `next` unparsed (nested `page` extra keys) | stay deferred, fix with I3 if convenient | No undo hazard (validation is non-strict); only junk keys. |
| T5 | cubicExtrema 1e-12, boundsOf O(n²), `num` exponent | stay deferred | Perf and precision corner cases; exponent form is legal SVG number syntax. |
| T6 | `Math.min(...spread)` on huge line counts | stay deferred | — |
| T6 | missing italic/Q→C/wrap-edge tests | stay deferred | — |
| T6 | plan doc says OFL.txt | stay deferred | Doc-only. |
| T7 | untested group-mask skip, nested braces, bindings in groups | stay deferred | — |
| T7 | fit overrides transform bindings | stay deferred | Matches the spec (fill is centered); add a code comment. |
| T7 | text issues grouped by kind | stay deferred | — |
| T8 | `assets/..` passes the path regex | stay deferred, **plan 2 constraint** | The server must never extract to disk by `asset.path`. |
| T8 | opentype.d.ts `parse` simplified | stay deferred | Related to I5. |
| T9 | clip transform/nested/hidden-in-clip untested | stay deferred | — |
| T9 | escape test partly vacuous | stay deferred | — |
| T9 | `num`/matrix-string duplicated | stay deferred | — |
| T9 | text mask without layout leaves children unclipped | resolved by I2 | Becomes visible once exports surface missing_font. |
| T9 | missing mime → octet-stream | stay deferred | Related to M3. |
| T9 | isIdentity after rounding | stay deferred | — |
| T10 | **all-zero dash array → invalid PDF** | **MUST FIX: I1** | Print path; schema-valid input; one-line fix. |
| T10 | leaf-multiplied group opacity vs SVG group compositing | stay deferred, **plan 3 must choose** | Differs only where semi-transparent group children overlap. The editor canvas must pick the same model as the PDF (leaf-multiplied is the easy one). |
| T10 | fill+stroke ca/CA separate vs SVG element opacity | stay deferred | Same class as above. |
| T10 | untested clip leak / nested opacity / rotation / alpha folding / transformed mask | stay deferred | Code reviewed: q/Q wraps every node and group, so no leak. |
| T10 | CA set without stroke | stay deferred | Harmless. |
| T11 | no assert on rendered text / layout lines | stay deferred | Worth one assertion when I2 lands. |
| T11 | die stroke K not asserted; toEqual vs toStrictEqual; unused layerId; "foto" name clash | stay deferred | Test polish. |

## Recommendations (non-blocking, for plans 2 and 3)

- Add a core helper `fontLibraryFromAssets(doc, assets)`, which loads every `kind:"font"` asset. Add a DOM-free `imageSize(bytes)` for PNG/JPEG so `Asset.width/height` are always set; without them `fit` silently does nothing (resolve.ts:94-97). Both plans need both.
- History will need `markSaved()`/`isDirty()` for autosave, and drag coalescing (batch on mouse-up) so drags don't flood the 200-entry stack. Both are additive.
- The editor (plan 3) must render the **resolved** document (`resolveDocument` + `layouts`), not the raw one. Otherwise clip-group images (auto-fit) and shrunk text will differ from the export.

## Declined to judge

- PNG export, render_preview, autosave and the editor canvas: plan 2/3 scope.
- ICC/FOGRA color management and image-to-CMYK conversion: spec non-goal.
- PDF byte-reproducibility (dates, resource names): accepted ruling in T10.
- Zip-bomb or size limits in `readVct`: local, user-owned files; revisit if the server ever accepts uploads.
- Text as outlines vs real embedded text (not searchable): the spec allows either.
- Performance of `boundsOf` and resolve on large documents: no target in the spec.

## Assessment

**Verdict: Ready after fixes**

The architecture, command/undo model and print geometry are sound, and parity holds by construction. Before merge, fix I1–I5:
- I1: one line in each exporter.
- I2: an API-shape decision that is cheap now and breaking later.
- I3 and I4: small validation changes that close real undo and save hazards on the command API plan 2 will drive.
- I5: one triple-slash reference that unblocks every consuming package.

Counts: Critical 0 · Important 5 · Minor 9.

---

## Resolution (controller)

Fixed before merge (commits 6302ba3, c6554a2; re-review approved, 208/208 tests): I1, I2 (as `ExportError` `MISSING_FONT`; other issues via `resolveDocument`), I3, I4, I5, M1.

Carried into plan 2/3: M2–M9 and the plan-2/3 rows of the triage table above, plus `updateLayer`/`updateDocument` still storing unparsed values; whitespace-only text is omitted silently; the plan 2 server must never extract assets to disk by their `.vct` path.
