# Eliminar de la nube desde el inicio — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Poder borrar proyectos y plantillas de la nube desde las tarjetas de la pantalla de inicio, con confirmación (y la misma confirmación en Archivo › Abrir).

**Architecture:** Un diálogo de estado `cloudDelete` en `FileFlows` confirma y llama a `flows.api.cloud.deleteItem`. `WelcomeCloudGrid` gana una "×" por tarjeta; `OpenDialog` reutiliza el mismo diálogo. La pantalla de inicio recarga la lista cuando cambia un contador `cloudRev` del snapshot.

**Tech Stack:** React, TypeScript, Vitest + Testing Library, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-18-cloud-delete-from-home-design.md`

## Global Constraints

- Siempre `pnpm`, nunca npm/yarn.
- Textos de UI en español rioplatense, como el resto del editor.
- La "×" de Recientes (`Quitar de recientes`) no cambia: no borra nada.
- Tests: `pnpm --filter @vector/editor test -- cloud-ui`.

## Review Focus

- Offline + tarjeta `remoteOnly` (botón principal deshabilitado): la "×" igual está disponible y llama a `deleteItem`.
- Error del servidor al borrar (p. ej. 409): el diálogo sigue abierto y muestra el error; la lista no cambia.
- Cancelar la confirmación no llama a `deleteItem`.
- Desde Abrir, cancelar o terminar vuelve al diálogo Abrir.

---

### Task 1: Diálogo de confirmación y flujo `deleteCloudItem`

**Files:**
- Modify: `packages/editor/src/actions/file.ts` (tipo `DialogState` ~l.49, snapshot, `refreshCloud`)
- Modify: `packages/editor/src/ui/dialogs/FileDialogs.tsx:124` (nuevo `case`)
- Modify: `packages/editor/src/ui/dialogs/CloudDialog.tsx` (nuevo `CloudDeleteDialog`)
- Test: `packages/editor/test/cloud-ui.test.tsx`

**Interfaces:**
- Produces: `DialogState` gana `{ kind: "cloudDelete"; item: CloudIndexEntry; reopen?: "open" }`.
- Produces: `FileFlows.deleteCloudItem(item: CloudIndexEntry): Promise<void>` — llama `api.cloud.deleteItem(item.kind, item.id)`, luego `refreshCloud()`, incrementa `snapshot.cloudRev` (número, inicia en 0) y cierra el diálogo; si `deleteItem` rechaza, relanza el error sin cerrar.
- Produces: `CloudDeleteDialog({ flows, item, reopen })` en `CloudDialog.tsx`, título `Eliminar de la nube`.

- [ ] **Step 1: Escribir el test que falla** en `cloud-ui.test.tsx`, `it("Eliminar de la nube pide confirmación, borra y muestra el error del servidor")`: abrir con `setupCloud()`, ir a la pestaña Mi Nube, clic en `Eliminar tete.vct de la nube` (creado en la Task 2; para esta task disparar con `store`/`flows` no es accesible, así que este test se escribe completo en la Task 2). En esta task, test unitario de flujo: construir `FileFlows` con una `api.cloud` falsa (`makeFakeCloud`) y comprobar que `deleteCloudItem(item)` llama `deleteItem("project","tete.vct")`, deja `getSnapshot().dialog === null` y `cloudRev === 1`; y que con `deleteItem` rechazando lanza y `cloudRev` sigue en 0.
- [ ] **Step 2: Correr** `pnpm --filter @vector/editor test -- cloud-ui` → FALLA (`deleteCloudItem` no existe).
- [ ] **Step 3: Implementar** `deleteCloudItem`, el campo `cloudRev` y el tipo `cloudDelete` en `file.ts`; `CloudDeleteDialog` con `Dialog` (texto: "«{item.name}» se borra de la nube y de todos tus equipos. No se puede deshacer."; botones `Cancelar` y `Eliminar` clase `btn dan`; estado local `error` mostrado en `role="alert"`; `Cancelar` hace `flows.show({kind:"open"})` si `reopen==="open"`, si no `flows.dismiss()`; tras borrar con `reopen` vuelve a `show({kind:"open"})`); enrutar en `FileDialogs.tsx`.
- [ ] **Step 4: Correr** el test → PASA.
- [ ] **Step 5: Commit** `feat(editor): confirm dialog and flow to delete cloud items`.

### Task 2: "×" en las tarjetas del inicio y en Abrir

**Files:**
- Modify: `packages/editor/src/ui/EmptyState.tsx` (`WelcomeCloudGrid`; efecto de `loadCloud` suma `cloudRev` a sus deps)
- Modify: `packages/editor/src/ui/dialogs/OpenDialog.tsx:88-98,131` (Eliminar → `flows.show({ kind: "cloudDelete", item: cloudEntry, reopen: "open" })`; se quita `deleteCloud`)
- Test: `packages/editor/test/cloud-ui.test.tsx`

**Interfaces:**
- Consumes: `DialogState` `cloudDelete`, `snapshot.cloudRev` (Task 1).

- [ ] **Step 1: Escribir tests que fallan**: (a) `it("Welcome: la × de Mi Nube y Plantillas confirma y borra")` — `Eliminar tete.vct de la nube` abre el diálogo `Eliminar de la nube`; `Cancelar` no llama `cloud.deleteItem`; confirmar llama `deleteItem("project","tete.vct")` y recarga `listItems`; igual para `funko-base.vctt` en Plantillas. (b) con `deleteItem` rechazando `new Error("boom")` el diálogo sigue abierto con `role="alert"` que contiene `boom`. (c) con `status.online=false` y un item `remoteOnly`, la "×" existe y funciona. (d) Abrir › Mi Nube › Eliminar abre la confirmación, y `Cancelar` vuelve al diálogo `Abrir documento`.
- [ ] **Step 2: Correr** → FALLAN.
- [ ] **Step 3: Implementar** en `WelcomeCloudGrid` un `<button className="welcome-card-remove" aria-label={`Eliminar ${item.name} de la nube`} title="Eliminar de la nube">×</button>` hermano de `.welcome-cloud-main` (siempre visible, aunque `unavailable`); `onClick` → `flows.show({ kind: "cloudDelete", item })`. Ajustar `OpenDialog` como arriba.
- [ ] **Step 4: Correr** `pnpm --filter @vector/editor test` completo, y `pnpm -r typecheck` si existe → PASAN.
- [ ] **Step 5: Verificar en el navegador** con `pnpm --filter @vector/editor dev` o `vector serve`: la "×" aparece al hover (misma posición que en Recientes), no tapa el botón "Editar" de plantillas (si se pisan, mover `welcome-cloud-edit` — decisión del implementador, mantener ambos accesibles).
- [ ] **Step 6: Commit** `feat(editor): delete cloud projects and templates from the welcome screen`.
