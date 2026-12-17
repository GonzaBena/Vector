import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Stack of currently open modal dialogs (topmost last): while non-empty, editor shortcuts ignore keys. */
const modalStack: HTMLDialogElement[] = [];
export const modalOpen = (): boolean => modalStack.length > 0;

type Props = {
  title: string;
  /** Optional subtitle shown subtly next to or below the title. */
  subtitle?: string;
  /** Esc, the browser's cancel, backdrop light-dismiss (when enabled), and the dialog's own cancel button. */
  onCancel(): void;
  /** What Enter does (the default button); not called while `canDefault` is false. */
  onDefault?: () => void;
  canDefault?: boolean;
  /** Allow closing by clicking outside the dialog backdrop (defaults to true). */
  lightDismiss?: boolean;
  footer: ReactNode;
  children: ReactNode;
  className?: string;
};

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

function isOutsideRect(e: PointerEvent, el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

/**
 * A modal dialog (`<dialog>` with `showModal()` where the browser has it: the rest of the page is
 * inert). Portaled to `document.body` so nested modals (such as ColorPicker opened from a Variable
 * or Effects dialog) are DOM siblings and never bubble pointer/click events into a parent dialog.
 * Focus moves in (to `[data-autofocus]` or the first body/footer control), Tab stays inside,
 * Esc and optional backdrop light-dismiss cancel, Enter runs the default action (except on a button
 * or textarea), and focus goes back where it was when the dialog goes away.
 */
export function Dialog({
  title,
  subtitle,
  onCancel,
  onDefault,
  canDefault = true,
  lightDismiss = true,
  footer,
  children,
  className,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const unmountingRef = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current!;
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    unmountingRef.current = false;
    modalStack.push(el);
    el.setAttribute("closedby", lightDismiss ? "any" : "closerequest");
    if (typeof el.showModal === "function") el.showModal();
    else {
      el.setAttribute("open", "");
      el.setAttribute("aria-modal", "true");
    }
    const first =
      el.querySelector<HTMLElement>("[data-autofocus]") ??
      el.querySelector<HTMLElement>(`.db ${FOCUSABLE}`) ??
      el.querySelector<HTMLElement>(`.df ${FOCUSABLE}`) ??
      el.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => {
      unmountingRef.current = true;
      const idx = modalStack.lastIndexOf(el);
      if (idx >= 0) modalStack.splice(idx, 1);
      if (typeof el.close === "function" && el.open) el.close();
      if (back?.isConnected) back.focus();
    };
  }, [lightDismiss]);

  // Native cancel (Esc or `closedby="any"` light-dismiss) routes through React's onCancel.
  useEffect(() => {
    const el = ref.current!;
    const isTopmost = () => modalStack[modalStack.length - 1] === el;
    const onNativeCancel = (e: Event) => {
      e.preventDefault();
      if (isTopmost()) cancelRef.current();
    };
    const onNativeClose = () => {
      if (!unmountingRef.current && isTopmost()) cancelRef.current();
    };
    el.addEventListener("cancel", onNativeCancel);
    el.addEventListener("close", onNativeClose);

    // Fallback for browsers without native `closedby` (e.g. Safari): require press AND release on
    // this dialog's own backdrop (while topmost) so drags or nested dialogs never dismiss a parent.
    let pressedOutside = false;
    const useFallback = lightDismiss && typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype);
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !isTopmost()) {
        pressedOutside = false;
        return;
      }
      pressedOutside = e.target === el && isOutsideRect(e, el);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isTopmost() && e.target === el && isOutsideRect(e, el)) cancelRef.current();
      pressedOutside = false;
    };
    if (useFallback) {
      el.addEventListener("pointerdown", onPointerDown);
      el.addEventListener("pointerup", onPointerUp);
    }
    return () => {
      el.removeEventListener("cancel", onNativeCancel);
      el.removeEventListener("close", onNativeClose);
      if (useFallback) {
        el.removeEventListener("pointerdown", onPointerDown);
        el.removeEventListener("pointerup", onPointerUp);
      }
    };
  }, [lightDismiss]);

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (modalStack[modalStack.length - 1] !== ref.current) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === "Enter") {
      e.stopPropagation();
      const t = e.target as HTMLElement;
      if (t instanceof HTMLButtonElement || t instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      if (onDefault && canDefault) onDefault();
    } else if (e.key === "Tab") {
      const all = Array.from(ref.current!.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (all.length === 0) return;
      const first = all[0]!;
      const last = all[all.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !ref.current!.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !ref.current!.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const node = (
    <dialog ref={ref} className={className ? `dlg ${className}` : "dlg"} aria-labelledby={titleId} onKeyDown={onKeyDown}>
      <div className="dh">
        <div className="dh-titles">
          <h1 className="dh-title" id={titleId}>
            {title}
          </h1>
          {subtitle && <span className="dh-sub">{subtitle}</span>}
        </div>
        <button type="button" className="dh-close" aria-label="Salir del diálogo" title="Cerrar (Esc)" onClick={onCancel}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div className="db">{children}</div>
      <div className="df">{footer}</div>
    </dialog>
  );

  return typeof document !== "undefined" && document.body ? createPortal(node, document.body) : node;
}
