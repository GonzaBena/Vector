import { formatShortcut, type ActionContext, type ActionRegistry, type EditorState } from "../actions/registry";

type Props = { registry: ActionRegistry; state: EditorState; ctx: ActionContext };

/** On the canvas' corner: the 3D view's switch and, while it is on, the arrows that turn it. */
export function View3dControl({ registry, state, ctx }: Props) {
  const on = state.view.view3d !== null;
  const button = (id: string, title: string, d: string, pressed?: boolean) => (
    <button
      type="button"
      className={pressed ? "btn active" : "btn"}
      aria-label={registry.get(id)?.label}
      aria-pressed={pressed}
      title={title}
      onClick={() => void registry.get(id)?.run(ctx)}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={d} />
      </svg>
      {pressed !== undefined && "3D"}
    </button>
  );
  return (
    <div className="view3d-control" role="group" aria-label="Vista 3D">
      {on && button("view.3dLeft", "Girar a la izquierda (←)", "M15 6l-6 6 6 6")}
      {button("view.3d", `${on ? "Volver a la planta" : "Ver en 3D"} (${formatShortcut("Shift+3")})`, "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9", on)}
      {on && button("view.3dRight", "Girar a la derecha (→)", "M9 6l6 6-6 6")}
    </div>
  );
}
