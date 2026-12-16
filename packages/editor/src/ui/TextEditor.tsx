import { useEffect, useReducer, useRef } from "react";
import { applyToPoint } from "@vector/core";
import type { DocStore } from "../doc/doc-store";
import type { TextEditing, TextEditSession } from "../edit/text-edit";
import type { Viewport } from "../view/viewport";

type Props = { editing: TextEditing; viewport: Viewport; store: DocStore };

let sessions = 0;
const keys = new WeakMap<TextEditSession, number>();
const keyOf = (s: TextEditSession) => {
  let k = keys.get(s);
  if (k === undefined) keys.set(s, (k = ++sessions));
  return k;
};

/**
 * The field that receives what is typed while a text is edited on the canvas: an invisible
 * `<textarea>` (so IME, accents, Ctrl+A/C/V/Z, Shift+arrows… are the browser's own) placed at the
 * caret, so the IME's candidate window shows near it. It gives the session its value and
 * selection on every `input` and selection change; the canvas draws the text, caret and selection.
 */
export function TextEditor({ editing, viewport, store }: Props) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const offs = [editing.subscribe(redraw), viewport.onChange(redraw), store.subscribe(redraw)];
    return () => offs.forEach((off) => off());
  }, [editing, viewport, store]);
  const session = editing.session;
  if (session === null) return null;
  const g = editing.geometry(store.displayDocument);
  const k = viewport.pxPerMm();
  const p = g?.caret ? viewport.toScreen(applyToPoint(g.matrix, { x: g.caret.x, y: g.caret.top })) : viewport.toScreen({ x: 0, y: 0 });
  const height = g?.caret ? Math.max(8, g.caret.height * k) : 16;
  return <Field key={keyOf(session)} session={session} editing={editing} left={p.x} top={p.y} height={height} />;
}

function Field({ session, editing, left, top, height }: { session: TextEditSession; editing: TextEditing; left: number; top: number; height: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const ta = ref.current!;
    /** Makes the field say what the session says (the session changed by a click or drag on the canvas). */
    const sync = () => {
      if (ta.value !== session.content) ta.value = session.content;
      const lo = Math.min(session.selStart, session.selEnd);
      const hi = Math.max(session.selStart, session.selEnd);
      const dir = session.selStart > session.selEnd ? "backward" : "forward";
      if (ta.selectionStart !== lo || ta.selectionEnd !== hi || (lo !== hi && ta.selectionDirection !== dir)) ta.setSelectionRange(lo, hi, dir);
      if (document.activeElement !== ta) ta.focus({ preventScroll: true });
    };
    sync();
    const off = session.onChange(sync);
    const offFocus = editing.onFocusRequest(() => ta.focus({ preventScroll: true }));
    /** The field's selection (keys, mouse on the field itself, Ctrl+A) to the session. */
    const pull = () => {
      if (document.activeElement !== ta) return;
      const back = ta.selectionDirection === "backward";
      session.setSelection(back ? ta.selectionEnd : ta.selectionStart, back ? ta.selectionStart : ta.selectionEnd);
    };
    document.addEventListener("selectionchange", pull);
    return () => {
      off();
      offFocus();
      document.removeEventListener("selectionchange", pull);
    };
  }, [session, editing]);

  return (
    <textarea
      ref={ref}
      className="text-editor"
      aria-label="Editor de texto"
      wrap="off"
      rows={1}
      spellCheck={false}
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      style={{ left, top, height }}
      onInput={(e) => {
        const ta = e.currentTarget;
        const back = ta.selectionDirection === "backward";
        session.input(ta.value, back ? ta.selectionEnd : ta.selectionStart, back ? ta.selectionStart : ta.selectionEnd);
      }}
      onSelect={(e) => {
        const ta = e.currentTarget;
        const back = ta.selectionDirection === "backward";
        session.setSelection(back ? ta.selectionEnd : ta.selectionStart, back ? ta.selectionStart : ta.selectionEnd);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Cancels an active handle drag first, or ends the editing; no shortcut sees this key.
        e.preventDefault();
        e.nativeEvent.stopPropagation();
        editing.handleEscape();
      }}
    />
  );
}
