import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { baseName, dirName, stem, type FileFlows } from "../../actions/file";
import type { ActionRegistry } from "../../actions/registry";
import type { Selection } from "../../edit/selection";
import type { MeasureText } from "../../tools/types";
import type { ViewState } from "../../view/view-state";
import { canAnimateOverlay, DialogPresenceContext } from "../motion";
import { CanvasSizeDialog } from "./CanvasSizeDialog";
import { ColorModeDialog } from "./ColorModeDialog";
import { DocumentDialog } from "./DocumentDialog";
import { EffectsDialog } from "./EffectsDialog";
import { ImageSizeDialog } from "./ImageSizeDialog";
import { ImageTraceDialog } from "./ImageTraceDialog";
import { RemoveBackgroundDialog } from "./RemoveBackgroundDialog";
import { DropPdfDialog } from "./DropPdfDialog";
import { FileChangedDialog } from "./FileChangedDialog";
import { ExportDialog } from "./ExportDialog";
import { FileExistsDialog } from "./FileExistsDialog";
import { AboutDialog, ShortcutsDialog } from "./HelpDialogs";
import { ClaudeDialog } from "./ClaudeDialog";
import { CloudConfigDialog, CloudConflictDialog, CloudDeleteDialog } from "./CloudDialog";
import { ImportDialog } from "./ImportDialog";
import { NewDialog } from "./NewDialog";
import { OpenDialog } from "./OpenDialog";
import { PreferencesDialog } from "./PreferencesDialog";
import { RecoveryDialog } from "./RecoveryDialog";
import { SaveAsDialog } from "./SaveAsDialog";
import { ServerDialog } from "./ServerDialog";
import { UnsavedCloseDialog } from "./UnsavedCloseDialog";

/** The dialog `flows` has up, if any (one at a time), with smooth animated exit in real browsers. */
type Props = { flows: FileFlows; registry: ActionRegistry; view: ViewState; selection: Selection; measure?: { current: MeasureText } };

type FlowDialog = NonNullable<ReturnType<FileFlows["getSnapshot"]>["dialog"]>;

export function FileDialogs({ flows, registry, view, selection, measure }: Props) {
  const { dialog: liveDialog } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  const [rendered, setRendered] = useState<FlowDialog | null>(liveDialog);
  const [closing, setClosing] = useState(false);
  const dialogElRef = useRef<HTMLDialogElement | null>(null);
  // Which opening this is: a dialog asked for while the last one is still leaving starts afresh.
  const [opening, setOpening] = useState({ live: liveDialog !== null, n: 0 });
  if (opening.live !== (liveDialog !== null)) {
    setOpening({ live: liveDialog !== null, n: opening.n + (liveDialog !== null ? 1 : 0) });
  }

  const registerDialog = useCallback((el: HTMLDialogElement | null) => {
    dialogElRef.current = el;
  }, []);

  const onExitComplete = useCallback(() => {
    setRendered(null);
    setClosing(false);
  }, []);

  useLayoutEffect(() => {
    if (liveDialog !== null) {
      setRendered(liveDialog);
      setClosing(false);
      return;
    }
    if (rendered === null) return;
    if (!canAnimateOverlay(dialogElRef.current)) {
      setRendered(null);
      setClosing(false);
      return;
    }
    setClosing(true);
  }, [liveDialog, rendered]);

  const presenceValue = useMemo(
    () => ({
      managed: true,
      closing: liveDialog === null && closing,
      registerDialog,
      onExitComplete,
    }),
    [liveDialog, closing, registerDialog, onExitComplete],
  );

  // Synchronous unmount path when no CSS animations exist (jsdom / instant close):
  if (liveDialog === null && !closing && !canAnimateOverlay(dialogElRef.current)) {
    return null;
  }

  const d = liveDialog ?? rendered;
  if (d === null) return null;

  let content: React.ReactNode;
  switch (d.kind) {
    case "open":
      content = <OpenDialog flows={flows} />;
      break;
    case "new":
      content = (
        <NewDialog
          flows={flows}
          {...(d.template === undefined ? {} : { initialTemplate: d.template })}
          {...(d.preset === undefined ? {} : { initialPreset: d.preset })}
        />
      );
      break;
    case "import":
      content = (
        <ImportDialog
          flows={flows}
          view={view}
          selection={selection}
          {...(d.pickImage ? { pickImage: d.pickImage } : {})}
          {...(d.title !== undefined ? { title: d.title } : {})}
          {...(d.confirmLabel !== undefined ? { confirmLabel: d.confirmLabel } : {})}
        />
      );
      break;
    case "dropPdf":
      content = (
        <DropPdfDialog
          flows={flows}
          selection={selection}
          fileName={d.fileName}
          pdfData={d.pdfData}
          info={d.info}
          {...(d.center === undefined ? {} : { center: d.center })}
        />
      );
      break;
    case "export":
      content = <ExportDialog flows={flows} />;
      break;
    case "saveAs": {
      const snap = flows.store.getSnapshot();
      const path = snap.path;
      const persisted = snap.persisted && path !== null;
      const dir = d.dir ?? (persisted ? dirName(path) : flows.lastDir);
      const name = d.name ?? (persisted ? stem(baseName(path)) : (snap.document?.name ?? "sin-titulo"));
      // A new key per request: coming back from "Ya existe" starts over with the name typed.
      content = (
        <SaveAsDialog
          key={`${d.asTemplate ? "tpl" : "doc"}/${d.afterSave ?? ""}/${dir}/${name}`}
          flows={flows}
          {...(dir === undefined ? {} : { dir })}
          {...(name === undefined ? {} : { name })}
          {...(d.asTemplate ? { asTemplate: true } : {})}
          {...(d.afterSave ? { afterSave: d.afterSave } : {})}
        />
      );
      break;
    }
    case "fileChanged":
      content = <FileChangedDialog flows={flows} path={d.path} />;
      break;
    case "fileExists":
      content = (
        <FileExistsDialog
          flows={flows}
          target={d.target}
          {...(d.copy ? { copy: true } : {})}
          {...(d.afterSave ? { afterSave: d.afterSave } : {})}
        />
      );
      break;
    case "recovery":
      content = <RecoveryDialog key={d.path} flows={flows} path={d.path} />;
      break;
    case "unsaved":
      content = <UnsavedCloseDialog flows={flows} path={d.path} name={d.name} persisted={d.persisted} />;
      break;
    case "colorMode":
      content = <ColorModeDialog flows={flows} mode={d.mode} />;
      break;
    case "document":
      content = <DocumentDialog flows={flows} view={view} {...(measure ? { measure } : {})} />;
      break;
    case "canvasSize":
      content = <CanvasSizeDialog flows={flows} view={view} />;
      break;
    case "imageSize":
      content = <ImageSizeDialog flows={flows} selection={selection} />;
      break;
    case "removeBackground":
      content = <RemoveBackgroundDialog flows={flows} selection={selection} />;
      break;
    case "imageTrace":
      content = <ImageTraceDialog flows={flows} selection={selection} />;
      break;
    case "effects":
      content = <EffectsDialog key={d.tab} flows={flows} selection={selection} initialTab={d.tab} />;
      break;
    case "preferences":
      content = <PreferencesDialog key={d.tab ?? "editor"} flows={flows} view={view} {...(d.tab ? { initialTab: d.tab } : {})} />;
      break;
    case "server":
      content = <ServerDialog flows={flows} />;
      break;
    case "cloud":
      content = <CloudConfigDialog flows={flows} />;
      break;
    case "cloudConflict":
      content = <CloudConflictDialog flows={flows} item={d.item} />;
      break;
    case "cloudDelete":
      content = <CloudDeleteDialog flows={flows} item={d.item} reopen={d.reopen === "open"} />;
      break;
    case "claude":
      content = <ClaudeDialog flows={flows} />;
      break;
    case "shortcuts":
      content = <ShortcutsDialog flows={flows} registry={registry} />;
      break;
    case "about":
      content = <AboutDialog flows={flows} />;
      break;
  }

  return <DialogPresenceContext.Provider key={opening.n} value={presenceValue}>{content}</DialogPresenceContext.Provider>;
}
