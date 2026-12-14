import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

/** How many modal dialogs are up: while any is, the editor's shortcuts and tools ignore keys. */
let openModals = 0;
export const modalOpen = (): boolean => openModals > 0;

type Props = {
  title: string;
  /** Esc, the browser's cancel, and the dialog's own cancel button. */
  onCancel(): void;
  /** What Enter does (the default button); not called while `canDefault` is false. */
  onDefault?: () => void;
  canDefault?: boolean;
  footer: ReactNode;
  children: ReactNode;
  className?: string;
};

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])";

/**
 * A modal dialog (`<dialog>` with `showModal()` where the browser has it: the rest of the page is
 * inert). Focus moves in (to `[data-autofocus]` or the first control), Tab stays inside, Esc
 * cancels, Enter runs the default action (except on a button, which Enter clicks), and focus goes
 * back where it was when the dialog goes away.
 */
export function Dialog({ title, onCancel, onDefault, canDefault = true, footer, children, className }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useLayoutEffect(() => {
    const el = ref.current!;
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openModals++;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    const first = el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => {
      openModals--;
      if (typeof el.close === "function" && el.open) el.close();
      if (back?.isConnected) back.focus();
    };
  }, []);

  // The browser's own Esc handling (a close request) must not close it behind React's back.
  useEffect(() => {
    const el = ref.current!;
    const onNativeCancel = (e: Event) => {
      e.preventDefault();
      cancelRef.current();
    };
    el.addEventListener("cancel", onNativeCancel);
    return () => el.removeEventListener("cancel", onNativeCancel);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === "Enter") {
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

  return (
    <dialog ref={ref} className={className ? `dlg ${className}` : "dlg"} aria-labelledby={titleId} aria-modal="true" onKeyDown={onKeyDown}>
      <div className="dh" id={titleId}>
        {title}
      </div>
      <div className="db">{children}</div>
      <div className="df">{footer}</div>
    </dialog>
  );
}
