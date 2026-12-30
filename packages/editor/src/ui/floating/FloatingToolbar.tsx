import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { findNode, type TextNode, type VectorDocument } from "@vector/core";
import { inTextField, type ActionContext, type ActionRegistry, type EditorState } from "../../actions/registry";
import type { FontSupport, MeasureText } from "../../tools/types";
import { nodeEdits } from "../../edit/node-edits";
import { RULER_SIZE } from "../../view/draw";
import { fitCount, placeBar } from "../../view/floating-bar";
import { ContextMenu, type ContextMenuEntry } from "../ContextMenu";
import { useModalOpen } from "../dialogs/Dialog";
import { useTextFonts } from "../use-text-fonts";
import { BarIcon, Caret, Dots, Grip } from "./icons";
import { barItems, barKind, moreItems, selectionScreenBox, type BarItem, type BarKind } from "./items";
import { shapeEntries, StylePicker, textColorEntry, type Picking } from "./StyleControls";
import { textEntries } from "./TextControls";

type Props = {
  registry: ActionRegistry;
  state: EditorState;
  ctx: ActionContext;
  measure: { current: MeasureText };
  fonts: { current: FontSupport | undefined };
};

/**
 * The most used actions of the selected objects, in a small bar next to them on the canvas. It
 * follows the selection, or stays where the user dropped it. Nothing shows while a dialog is open,
 * while something is dragged on the canvas, or with the drawing tools.
 */
export function FloatingToolbar(props: Props) {
  const { state, ctx } = props;
  const modal = useModalOpen();
  const dragging = useSyncExternalStore(ctx.view.gesture.subscribe, ctx.view.gesture.get);
  const doc = state.doc.document;
  const kind = doc === null ? null : barKind(doc, state.selection);
  const { tool, layout, view3d } = state.view;
  // The colour being picked. It lives here because the bar goes away while the picker is open; it
  // belongs to the objects it was opened for.
  const key = kind === null ? "" : `${kind} ${state.selection.join(" ")}`;
  const [picking, setPicking] = useState<{ key: string; what: Picking } | null>(null);
  useEffect(() => setPicking((p) => (p === null || p.key === key ? p : null)), [key]);
  // The bar goes away under a dialog, so the dialog cannot give the focus back to the button that
  // opened it with the keyboard: it is done here when the bar returns for the same objects.
  const focused = useRef<string | null>(null);
  const covered = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (modal) {
      covered.current ??= key;
      return;
    }
    if (covered.current === null) return;
    const same = covered.current === key;
    covered.current = null;
    const id = focused.current;
    focused.current = null;
    if (same && id !== null) document.querySelector<HTMLElement>(`.floating-bar [data-bar-entry="${id}"] button`)?.focus();
  }, [modal, key]);
  if (doc === null || kind === null) return null;

  const nodes = state.selection.flatMap((id) => findNode(doc, id)?.node ?? []);
  const shown = !modal && !dragging && view3d === null && layout.floatingBar.visible && (tool === "select" || (tool === "text" && kind === "text"));
  const onPick = (what: Picking) => setPicking({ key, what });
  // Keyed by the selection: an open menu belongs to the objects it was opened for.
  const bar =
    kind === "text" ? (
      <TextBar key={key} doc={doc} texts={nodes.filter((n) => n.type === "text")} onPick={onPick} focused={focused} {...props} />
    ) : (
      <Bar
        key={key}
        kind={kind}
        focused={focused}
        {...(kind === "shape" ? { controls: shapeEntries(doc, nodes, nodeEdits(ctx.store, state.selection), onPick) } : {})}
        {...props}
      />
    );
  return (
    <>
      {shown && bar}
      {picking?.key === key && (
        <StylePicker doc={doc} nodes={nodes} what={picking.what} edit={nodeEdits(ctx.store, state.selection)} onClose={() => setPicking(null)} />
      )}
    </>
  );
}

/** One thing in the bar, and what stands for it in ⋯ when it does not fit (`keep`: it always stays). */
export type Entry = { id: string; node: ReactNode; overflow: ContextMenuEntry[]; keep?: boolean };
/** In the font list, which has its own keys and focus. */
const inPopup = (el: HTMLElement) => el.closest(".font-pop") !== null;

/** The entry whose button has the focus; it stays while the focus is in a dialog or menu opened from it. */
type Focused = { focused: { current: string | null } };
const inOverlay = (el: Element | null) => el !== null && el.closest("dialog, .context-menu") !== null;

type OpenMenu = { id: string; x: number; y: number; keyboard: boolean };

/** Side padding and borders of the bar plus the stage margins: what its content cannot use. */
const CHROME = 24;
/** Between the bar's entries. */
const GAP = 2;

/** The bar of one or more texts. */
function TextBar({ doc, texts, onPick, ...props }: Props & Focused & { doc: VectorDocument; texts: TextNode[]; onPick(what: Picking): void }) {
  const edit = nodeEdits(props.ctx.store, props.state.selection);
  const font = useTextFonts({ doc, texts, fonts: props.fonts.current, apply: edit.apply });
  return <Bar kind="text" controls={[...textEntries(texts, font, edit), textColorEntry(doc, texts, onPick)]} {...props} />;
}

function Bar({ kind, controls = [], registry, state, ctx, measure, focused }: Props & Focused & { kind: BarKind; controls?: Entry[] }) {
  const { store, view } = ctx;
  const { viewport, layout } = view;
  const root = useRef<HTMLDivElement>(null);
  const { pin } = state.view.layout.floatingBar;
  const offset = state.view.rulers ? RULER_SIZE : 0;
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  const build = [registry, state, ctx, measure.current] as const;
  const items = barItems(kind, ...build);
  const actions: Entry[] = items.map((item) => ({
    id: item.id,
    node: <ItemButton item={item} open={menu?.id === item.id} trigger={(e) => toggle(item.id, e)} />,
    overflow: [{ id: item.id, label: item.label, disabled: item.disabled, ...(item.run ? { run: item.run } : {}), ...(item.menu ? { submenu: item.menu } : {}) }],
  }));

  const entries = [...controls, ...actions];

  // Every entry is drawn once to be measured; then only those that fit.
  const signature = entries.map((e) => e.id).join(" ");
  const [measured, setMeasured] = useState<{ signature: string; widths: number[]; fixed: number } | null>(null);
  const room = useSyncExternalStore(viewport.onChange.bind(viewport), () => viewport.width);
  const current = measured?.signature === signature ? measured : null;
  const fits = current === null || room <= 0 ? entries.length : fitCount(current.widths, current.fixed, room - CHROME);
  const count = Math.max(fits, entries.filter((e) => e.keep).length);
  useLayoutEffect(() => {
    if (current !== null) return;
    const width = (selector: string) => Array.from(root.current!.querySelectorAll<HTMLElement>(selector), (el) => el.offsetWidth + GAP);
    setMeasured({ signature, widths: width(".bar-entry:not(.bar-more)"), fixed: width(".bar-grip, .bar-more").reduce((a, b) => a + b, 0) });
  });

  // ---------- place

  /** Where the bar is being dragged to, over the saved pin. */
  const held = useRef<{ x: number; y: number } | null>(null);
  const spot = useRef({ x: 0, y: 0 });
  const place = useCallback(() => {
    const el = root.current;
    const doc = store.displayDocument;
    if (el === null || doc === null) return;
    const box = selectionScreenBox(doc, state.selection, viewport, measure.current);
    const at = box && placeBar(box, { width: el.offsetWidth, height: el.offsetHeight }, viewport, held.current ?? pin);
    // Hidden, not unmounted: panning back shows it again without rendering.
    el.style.visibility = at === null ? "hidden" : "";
    if (at === null) return;
    // Lists of the bar's controls open towards the side with more room.
    const below = viewport.height - at.top - el.offsetHeight;
    el.toggleAttribute("data-low", at.top > below);
    el.style.setProperty("--room", `${Math.round(Math.max(at.top, below))}px`);
    spot.current = { x: at.left, y: at.top };
    el.style.transform = `translate(${Math.round(at.left + offset)}px, ${Math.round(at.top + offset)}px)`;
  }, [store, viewport, measure, state.selection, pin, offset]);
  useLayoutEffect(place);
  useEffect(() => {
    const offs = [viewport.onChange(place), store.subscribe(place)];
    const seen = new ResizeObserver(place);
    seen.observe(root.current!);
    return () => {
      offs.forEach((off) => off());
      seen.disconnect();
    };
  }, [viewport, store, place]);

  // ---------- drag

  const press = useRef<{ id: number; x: number; y: number; from: { x: number; y: number } } | null>(null);
  const onGripDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: spot.current };
  };
  const onGripMove = (e: PointerEvent) => {
    const p = press.current;
    if (p === null || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (held.current === null && Math.hypot(dx, dy) < 4) return;
    held.current = { x: p.from.x + dx, y: p.from.y + dy };
    place();
  };
  const endDrag = (keep: boolean) => {
    const moved = held.current !== null;
    press.current = null;
    held.current = null;
    if (!moved) return;
    // `spot` is already within the canvas.
    if (keep) layout.setFloatingBarPin(spot.current);
    else place();
  };

  // ---------- menus

  /** The menu the current press has just closed: its button must not open it again. */
  const closing = useRef<string | null>(null);
  const swallow = useRef<string | null>(null);
  const closeMenu = useCallback(() => {
    setMenu((m) => {
      if (m === null) return m;
      closing.current = m.id;
      setTimeout(() => (closing.current = null), 0);
      return null;
    });
  }, []);
  const toggle = (id: string, e: MouseEvent<HTMLElement>) => {
    if (swallow.current === id) {
      swallow.current = null;
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    setMenu(menu?.id === id ? null : { id, x: r.left, y: r.bottom + 6, keyboard: e.detail === 0 });
  };
  // A menu closed from the keyboard gives the focus back to its button.
  const lastMenu = useRef<OpenMenu | null>(null);
  useEffect(() => {
    const was = lastMenu.current;
    lastMenu.current = menu;
    if (menu === null && was?.keyboard && document.activeElement === document.body) {
      root.current?.querySelector<HTMLElement>(`[data-menu="${was.id}"]`)?.focus();
    } else if (menu === null && was !== null && !inOverlay(document.activeElement) && !root.current?.contains(document.activeElement)) {
      focused.current = null;
    }
  }, [menu, focused]);
  const hidden = entries.slice(count).flatMap((e) => e.overflow);
  const menuItems = (): ContextMenuEntry[] => {
    if (menu!.id !== "more") return items.find((i) => i.id === menu!.id)?.menu ?? [];
    const more = moreItems(kind, ...build);
    return hidden.length > 0 ? [...hidden, { kind: "separator" }, ...more] : more;
  };

  // ---------- keyboard and focus

  const stops = () => Array.from(root.current!.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")).filter(
      (el) => !inPopup(el),
    );
  /** One tab stop for the whole bar: the last button used, else the first after the handle. */
  const lastStop = useRef<HTMLElement | null>(null);
  const setTabStop = useCallback(() => {
    const all = stops();
    const kept = lastStop.current !== null && all.includes(lastStop.current) ? lastStop.current : (all[1] ?? all[0]);
    for (const el of all) el.tabIndex = el === kept ? 0 : -1;
  }, []);
  useLayoutEffect(setTabStop);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // A field handles Escape itself (it drops what was typed); then it leaves the bar like the buttons.
    if (e.defaultPrevented && !(e.key === "Escape" && inTextField(e.target))) return;
    if (e.key === "Escape") {
      (document.activeElement as HTMLElement | null)?.blur();
    } else {
      if (inTextField(e.target)) return;
      const all = stops();
      const i = all.indexOf(document.activeElement as HTMLElement);
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: -1 }[e.key];
      if (to !== undefined) all.at(to % all.length)?.focus();
      // Up and Down do nothing here, but must not move the object either.
      else if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  /** The mouse uses the bar without focusing it: the keys keep going to the canvas. */
  const onMouseDown = (e: MouseEvent) => {
    if (inTextField(e.target) || inPopup(e.target as HTMLElement)) return;
    e.preventDefault();
    // What was being typed in a panel's field is committed, as with any other press outside it.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement) active.blur();
  };

  return (
    <>
      <div
        ref={root}
        className="floating-bar"
        role="toolbar"
        aria-label="Acciones del objeto"
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          if (inPopup(e.target)) return;
          lastStop.current = e.target;
          focused.current = e.target.closest<HTMLElement>("[data-bar-entry]")?.dataset.barEntry ?? null;
          setTabStop();
        }}
        onBlur={(e) => {
          if (!inOverlay(e.relatedTarget)) focused.current = null;
        }}
        onMouseDown={onMouseDown}
        onPointerDownCapture={(e) => {
          const trigger = (e.target as HTMLElement).closest<HTMLElement>("[data-menu]")?.dataset.menu ?? null;
          swallow.current = trigger !== null && trigger === closing.current ? trigger : null;
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          className="bar-grip"
          aria-label="Mover la barra"
          title={pin === null ? "Arrastrá para dejarla fija en un lugar" : "Fija en este lugar · doble clic para que siga al objeto"}
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={() => endDrag(true)}
          onPointerCancel={() => endDrag(false)}
          onDoubleClick={() => layout.setFloatingBarPin(null)}
        >
          <Grip />
        </button>
        {entries.slice(0, count).map((e) => (
          <span key={e.id} className="bar-entry" data-bar-entry={e.id}>
            {e.node}
          </span>
        ))}
        <span className="bar-entry bar-more" data-bar-entry="more">
          <button
            type="button"
            className="bar-btn"
            data-menu="more"
            aria-label="Más acciones"
            title="Más acciones"
            aria-haspopup="menu"
            aria-expanded={menu?.id === "more"}
            onClick={(e) => toggle("more", e)}
          >
            <Dots />
          </button>
        </span>
      </div>
      {menu !== null && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.id === "more" ? "Más acciones" : (items.find((i) => i.id === menu.id)?.label ?? "")}
          items={menuItems()}
          takeFocus={menu.keyboard}
          onClose={closeMenu}
        />
      )}
    </>
  );
}

function ItemButton({ item, open, trigger }: { item: BarItem; open: boolean; trigger(e: MouseEvent<HTMLElement>): void }) {
  const opens = item.menu !== undefined;
  return (
    <button
      type="button"
      className="bar-btn"
      title={item.tip}
      disabled={item.disabled}
      {...(opens ? { "data-menu": item.id, "aria-haspopup": "menu" as const, "aria-expanded": open } : {})}
      onClick={opens ? trigger : item.run}
    >
      {item.icon && <BarIcon name={item.icon} />}
      <span>{item.label}</span>
      {opens && <Caret />}
    </button>
  );
}
