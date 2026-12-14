import type { ColorMode } from "@vector/core";
import type { FileFlows } from "../../actions/file";
import { colorModeWarning, convertColorMode, COLOR_MODE_LABEL } from "../../actions/settings";
import { Dialog } from "./Dialog";

/** Configuración › Modo de color: the panel's confirmation, as a dialog. */
export function ColorModeDialog({ flows, mode }: { flows: FileFlows; mode: ColorMode }) {
  const convert = () => {
    flows.dismiss();
    void convertColorMode(flows.store, mode);
  };
  return (
    <Dialog
      title={`Cambiar el modo de color a ${COLOR_MODE_LABEL[mode]}`}
      onCancel={() => flows.dismiss()}
      onDefault={convert}
      footer={
        <>
          <button type="button" className="btn" onClick={() => flows.dismiss()}>
            Cancelar
          </button>
          <button type="button" className="btn pri" data-autofocus onClick={convert}>
            Convertir
          </button>
        </>
      }
    >
      <p>{colorModeWarning(mode)}</p>
    </Dialog>
  );
}
