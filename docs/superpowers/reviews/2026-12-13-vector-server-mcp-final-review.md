# Final whole-branch review: plan 2, server + MCP (`feat/server-mcp`, c19b244..139ab67)

Reviewer: final whole-branch reviewer, read-only. The reviewer reproduced C1 with a throwaway script. The suite was not re-run: the controller had verified core 259, server 184 and mcp 28.

**Verdict: ready to merge, with fixes.**

## Strengths

- **Autosave and recovery are solid.** `recover` has three states:
  - omitted → `RECOVERY_AVAILABLE`;
  - `false` → the autosave moves to `.discarded`;
  - `true` → the autosave is restored.

  Every operation that changes the document writes the autosave before it replies. None of these lose the autosave: a crash, SIGINT on `vector serve`, the MCP's stdin closing, the switch from local to hub, or an editor timeout.
- **The hub's authority logic is careful:**
  - the per-path in-flight count is taken synchronously, before any await;
  - `opened` checks again after the workspace session closes;
  - the targets of a pending forwarded saveAs/newFromTemplate are reserved (`BUSY`);
  - a timed-out editor is disconnected, so there is never a split brain.
- **Path normalization is consistent.** It uses `resolve` everywhere, and `.vct` is matched without case. Error codes travel unchanged from Session to Workspace to hub to HubBackend to the MCP hint.
- **Local server security fits a single user:**
  - it listens only on 127.0.0.1;
  - it checks Host (against DNS rebinding) and Origin;
  - static file serving guards against traversal and symlinks with realpath.
- **Resource lifetimes are right:**
  - system fonts are loaded once per process;
  - the raster cache is an LRU capped at 256 MB;
  - timers are cleared;
  - a second signal forces the process to exit.
- **Every AI edit is undoable.** Imports, variables and font embedding go through `History.execute` as a single batch.

## Findings and resolution

### Critical

**C1. `export` could overwrite any `.vct`: the document itself, an editor's file, or an autosave.** Reproduced: exporting a PDF onto the open `.vct` turned the document into a PDF. This was the T8→T9 carry that got lost.
- *Resolved (fa3c333).* `parseOperation` rejects an `outPath` ending in `.vct`, `.autosave`, `.discarded` or `.tmp`, case-insensitive, with `INVALID_PATH`. The extension must also match `format`. The rule lives in the single validator, so the hub, the MCP and the Workspace all share it.

### Important

**I1. Two processes on the same file lose each other's changes.** Save did not check whether the file had changed on disk, and it used a fixed `<path>.tmp`.
- *Resolved (0c91952, ff08fe5).*
  - The session records the file's mtime and size, taken from the tmp before the rename.
  - If the file changed on disk, saving gives `FILE_CHANGED` and writes nothing. The session stays dirty and the autosave keeps the edits.
  - `force:true` overwrites anyway.
  - Saves use a unique tmp.
- *For plan 3:* a cross-process document lock, or a hub discovery file.

**I2. If the hub stopped, every tool answered `EDITOR_UNAVAILABLE` with a hint blaming the editor.**
- *Resolved (a0992ab).*
  - A new code, `HUB_UNAVAILABLE`, covers connection failures and timeouts, with a hint to start `pnpm vector serve` or restart the MCP.
  - The no-fallback-to-local rule stays, because it protects editor authority.
  - The ROADMAP documents that the switch to the hub is one-way.

**I3. `saveAs` silently overwrote an unrelated `.vct` that already existed.**
- *Resolved (0c91952, ff08fe5).*
  - It now gives `FILE_EXISTS` unless `overwrite:true` is set; the non-overwrite path uses exclusive create.
  - The target's recovery data, including an orphaned autosave, always moves to `.discarded`.
  - The fix wave introduced a regression here (the orphaned autosave was lost). The re-review found it and ff08fe5 fixed it, with a regression test.

### Minor (resolved in the same fix wave)

- **M1.** A failed autosave now adds a `warning` to the operation's result (b872bbf).
- **M2.** The `close_document` description is corrected: changes are not lost, they stay in the autosave. So is the `import_pdf` description: it creates one locked reference (ff7d5ae).
- **M3.** The hub timeout is 120 s for export, preview, imports and save (a0992ab).
- **M4.** `vector serve` exits cleanly, with a message, if loading fonts fails (7989a6d).
- **M5.** A negative `reorderNode` index is rejected (fa3c333).
- **M6.** Tests delete their temporary directories (85a05e9). The leftovers in /tmp were deleted by hand.
- **M7.** ROADMAP "Cómo usarlo" covers `VECTOR_PORT` in `.mcp.json`, `HUB_UNAVAILABLE`, `FILE_CHANGED` and the plan 3 pending items (8dbc3f2, ff08fe5).

## Deferred to plan 3

- **Paths:** realpath normalization in `parseOperation`/`normalizeVct`. Without it, a symlink or a different case spelling of a path gets around the hub registry. This has to be done before the editor routes files through the hub.
- **Cross-process locking:** a lock per document or a hub discovery file. Then fall back to local on `HUB_UNAVAILABLE` once the editor's re-registration checks the file on disk.
- **The editor:**
  - It must honour `force`/`overwrite`.
  - It must show `FILE_CHANGED`/`FILE_EXISTS` to the user.
  - It must follow the protocol notes in the `hub.ts` docblock.
  - It must not call `DocumentSession.apply` without going through `parseOperation`.
- **Moving rules out of Node code:** the pure operation→command rules in `session.ts`/`protocol.ts`, which depends on `node:path`, should move to core or a shared module.
- **Undo after save:** saving can create an `embedFonts` undo entry. Then an `undo` right after saving undoes the embedding.
- **Export memory:** `maxPx` 16384 means a canvas of about 1 GiB of RAM.
- **Task-level minors:**
  - T1: summary bounds for nested, transformed and text nodes are not tested; `metadata:null`.
  - T2: the visibility logic exists in 3 copies.
  - T3: a corrupt image gives a raw error; the crop margin ignores stroke width; `resolveDocument` runs 2–3 times per render.
  - T4: the CropBox is not clipped to the MediaBox, and UserUnit is ignored; in-flight rasters are not counted against the memory budget.
  - T5: variable-font instances collapse by file.
  - T6: asset bytes only ever grow; export `dpi` is ignored for pdf/svg.
  - T7: a failed `saveAs` leaves the target's autosave in `.discarded`; a discard replaces an older `.discarded` (use a timestamped name).
  - T8/T9: timing-based tests; a stuck local op blocks the switch to the hub.
  - `stamp()` failing silently turns off `FILE_CHANGED` for that session.
  - `open`/`create` keep the 15 s hub timeout.

## Dropped

- T1: `createNode` is validated twice.
- T2: negative dash (the schema already blocks it).
- T4: the concurrency test is not airtight.
- T5: `|` in a family name; fontconfig weights 55/75.
- T6: canonicalization prefers the embedded spelling; `file.preview` is stale until save.
- T7: `>=` false positive; `recover:true` accepts a directory.
- T8: `opened`→`closed` order.
- T9: a send after `close()`, which only happens at shutdown.
