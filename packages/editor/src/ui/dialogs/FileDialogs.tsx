import { useSyncExternalStore } from "react";
import { baseName, dirName, stem, type FileFlows } from "../../actions/file";
import type { ActionRegistry } from "../../actions/registry";
import type { Selection } from "../../edit/selection";
import type { MeasureText } from "../../tools/types";
import type { ViewState } from "../../view/view-state";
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

/** The dialog `flows` has up, if any (one at a time). */
type Props = { flows: FileFlows; registry: ActionRegistry; view: ViewState; selection: Selection; measure?: { current: MeasureText } };

export function FileDialogs({ flows, registry, view, selection, measure }: Props) {
  const { dialog: d } = useSyncExternalStore(flows.subscribe, flows.getSnapshot);
  if (d === null) return null;
  switch (d.kind) {
    case "open":
      return <OpenDialog flows={flows} />;
    case "new":
      return (
        <NewDialog
          flows={flows}
          {...(d.template === undefined ? {} : { initialTemplate: d.template })}
          {...(d.preset === undefined ? {} : { initialPreset: d.preset })}
        />
      );
    case "import":
      return (
        <ImportDialog
          flows={flows}
          view={view}
          selection={selection}
          {...(d.pickImage ? { pickImage: d.pickImage } : {})}
          {...(d.title !== undefined ? { title: d.title } : {})}
          {...(d.confirmLabel !== undefined ? { confirmLabel: d.confirmLabel } : {})}
        />
      );
    case "dropPdf":
      return (
        <DropPdfDialog
          flows={flows}
          selection={selection}
          fileName={d.fileName}
          pdfData={d.pdfData}
          info={d.info}
          {...(d.center === undefined ? {} : { center: d.center })}
        />
      );
    case "export":
      return <ExportDialog flows={flows} />;
    case "saveAs": {
      const snap = flows.store.getSnapshot();
      const path = snap.path;
      const persisted = snap.persisted && path !== null;
      const dir = d.dir ?? (persisted ? dirName(path) : flows.lastDir);
      const name = d.name ?? (persisted ? stem(baseName(path)) : (snap.document?.name ?? "sin-titulo"));
      // A new key per request: coming back from "Ya existe" starts over with the name typed.
      return (
        <SaveAsDialog
          key={`${d.asTemplate ? "tpl" : "doc"}/${d.afterSave ?? ""}/${dir}/${name}`}
          flows={flows}
          {...(dir === undefined ? {} : { dir })}
          {...(name === undefined ? {} : { name })}
          {...(d.asTemplate ? { asTemplate: true } : {})}
          {...(d.afterSave ? { afterSave: d.afterSave } : {})}
        />
      );
    }
    case "fileChanged":
      return <FileChangedDialog flows={flows} path={d.path} />;
    case "fileExists":
      return (
        <FileExistsDialog
          flows={flows}
          target={d.target}
          {...(d.copy ? { copy: true } : {})}
          {...(d.afterSave ? { afterSave: d.afterSave } : {})}
        />
      );
    case "recovery":
      return <RecoveryDialog key={d.path} flows={flows} path={d.path} />;
    case "unsaved":
      return <UnsavedCloseDialog flows={flows} path={d.path} name={d.name} persisted={d.persisted} />;
    case "colorMode":
      return <ColorModeDialog flows={flows} mode={d.mode} />;
    case "document":
      return <DocumentDialog flows={flows} view={view} {...(measure ? { measure } : {})} />;
    case "canvasSize":
      return <CanvasSizeDialog flows={flows} view={view} />;
    case "imageSize":
      return <ImageSizeDialog flows={flows} selection={selection} />;
    case "removeBackground":
      return <RemoveBackgroundDialog flows={flows} selection={selection} />;
    case "imageTrace":
      return <ImageTraceDialog flows={flows} selection={selection} />;
    case "effects":
      return <EffectsDialog key={d.tab} flows={flows} selection={selection} initialTab={d.tab} />;
    case "preferences":
      return <PreferencesDialog key={d.tab ?? "editor"} flows={flows} view={view} {...(d.tab ? { initialTab: d.tab } : {})} />;
    case "server":
      return <ServerDialog flows={flows} />;
    case "cloud":
      return <CloudConfigDialog flows={flows} />;
    case "cloudConflict":
      return <CloudConflictDialog flows={flows} item={d.item} />;
    case "cloudDelete":
      return <CloudDeleteDialog flows={flows} item={d.item} reopen={d.reopen === "open"} />;
    case "claude":
      return <ClaudeDialog flows={flows} />;
    case "shortcuts":
      return <ShortcutsDialog flows={flows} registry={registry} />;
    case "about":
      return <AboutDialog flows={flows} />;
  }
}
