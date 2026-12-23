import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { canAnimateOverlay, useDialogPresence, waitForExitAnimations } from "../motion";

/** Stack of currently open modal dialogs (topmost last): while non-empty, editor shortcuts ignore keys. */
const modalStack: HTMLDialogElement[] = [];
export const modalOpen = (): boolean => modalStack.length > 0;

const modalListeners = new Set<() => void>();
const modalChanged = (): void => {
  for (const fn of [...modalListeners]) fn();
};
/** Tells `fn` when a dialog opens or closes. */
export function subscribeModal(fn: () => void): () => void {
  modalListeners.add(fn);
  return () => void modalListeners.delete(fn);
}
/** `modalOpen`, kept current. */
export const useModalOpen = (): boolean => useSyncExternalStore(subscribeModal, modalOpen);

function removeFromModalStack(el: HTMLDialogElement): void {
  const idx = modalStack.lastIndexOf(el);
  if (idx < 0) return;
  modalStack.splice(idx, 1);
  modalChanged();
}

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
 * Supports smooth entry (`@starting-style`) and exit (`[data-closing]` + `getAnimations()`)
 * transitions across browsers, releasing keyboard/input lock immediately when exit begins.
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
  const presence = useDialogPresence();
  const [localClosing, setLocalClosing] = useState(false);
  const isClosing = presence.closing || localClosing;

  const requestCancel = useCallback(() => {
    if (isClosing) return;
    const el = ref.current;
    // Managed dialogs (inside FileDialogs) let the host animate exit so button-driven closes
    // (flows.dismiss()) and cancel closes share a single exit animation.
    if (presence.managed || !canAnimateOverlay(el)) {
      cancelRef.current();
      return;
    }
    if (el) removeFromModalStack(el);
    setLocalClosing(true);
  }, [isClosing, presence.managed]);

  const requestCancelRef = useRef(requestCancel);
  requestCancelRef.current = requestCancel;

  // Standalone animated exit (e.g. ColorPicker, LayerOptions, VariableEditor).
  useEffect(() => {
    if (!localClosing) return;
    let cancelled = false;
    const el = ref.current;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      void waitForExitAnimations(el, 260).then(() => {
        if (!cancelled) cancelRef.current();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [localClosing]);

  // Managed animated exit (inside FileDialogs): release modalStack immediately, await CSS exit, then finish unmount.
  useEffect(() => {
    if (!presence.managed || !presence.closing) return;
    const el = ref.current;
    if (el) removeFromModalStack(el);
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      void waitForExitAnimations(el, 260).then(() => {
        if (!cancelled) presence.onExitComplete();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [presence]);

  useLayoutEffect(() => {
    const el = ref.current!;
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    unmountingRef.current = false;
    modalStack.push(el);
    modalChanged();
    if (presence.managed) presence.registerDialog(el);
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
      removeFromModalStack(el);
      if (presence.managed) presence.registerDialog(null);
      // Already closed by the exit animation: the focus went back then, and may be elsewhere by now.
      if (!el.hasAttribute("open")) return;
      if (typeof el.close === "function") el.close();
      if (back?.isConnected) back.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- registerDialog is stable
  }, [lightDismiss]);

  // Leaves the modal state as soon as the exit begins: an open modal keeps the whole page inert, so
  // what was pressed on the canvas during the animation was lost. The CSS transitions of `display`
  // and `overlay` keep the closed dialog painted, in the top layer, until the exit ends.
  useLayoutEffect(() => {
    if (!isClosing) return;
    const el = ref.current!;
    removeFromModalStack(el);
    if (typeof el.close === "function" && el.open) el.close();
  }, [isClosing]);

  // Native cancel (Esc or `closedby="any"` light-dismiss) routes through requestCancel so exit animates cleanly.
  useEffect(() => {
    const el = ref.current!;
    const isTopmost = () => modalStack[modalStack.length - 1] === el;
    const onNativeCancel = (e: Event) => {
      e.preventDefault();
      if (isTopmost()) requestCancelRef.current();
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
      if (pressedOutside && isTopmost() && e.target === el && isOutsideRect(e, el)) requestCancelRef.current();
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
    if (isClosing || modalStack[modalStack.length - 1] !== ref.current) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      requestCancel();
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
    <dialog
      ref={ref}
      className={className ? `dlg ${className}` : "dlg"}
      aria-labelledby={titleId}
      data-closing={isClosing ? "" : undefined}
      aria-hidden={isClosing || undefined}
      inert={isClosing || undefined}
      onKeyDown={onKeyDown}
    >
      <div className="dh">
        <div className="dh-titles">
          <h1 className="dh-title" id={titleId}>
            {title}
          </h1>
          {subtitle && <span className="dh-sub">{subtitle}</span>}
        </div>
        <button type="button" className="dh-close" aria-label="Salir del diálogo" title="Cerrar (Esc)" onClick={requestCancel}>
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
