import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Motion & animated-presence helpers following modern-web-guidance:
 * - In real browsers with active CSS transitions/animations, overlays stay mounted briefly with
 *   `data-closing=""` (plus `aria-hidden="true"` and `inert`) until `getAnimations()` settles.
 * - When reduced motion disables animations or in non-CSS environments (e.g. jsdom unit tests),
 *   exits resolve immediately with zero timers or layout flicker.
 */

function parseMaxCssTimeMs(value: string | undefined): number {
  if (!value) return 0;
  let max = 0;
  for (const part of value.split(",")) {
    const t = part.trim();
    if (!t) continue;
    const ms = t.endsWith("ms") ? parseFloat(t) : t.endsWith("s") ? parseFloat(t) * 1000 : 0;
    if (Number.isFinite(ms) && ms > max) max = ms;
  }
  return max;
}

/** True when `el` is in a real browser environment capable of running CSS exit transitions. */
export function canAnimateOverlay(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected || typeof el.getAnimations !== "function") return false;
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return false;
  const cs = window.getComputedStyle(el);
  return parseMaxCssTimeMs(cs.transitionDuration) > 0 || parseMaxCssTimeMs(cs.animationDuration) > 0;
}

/**
 * Waits for all active CSS transitions/animations on `el` (and its subtree/pseudo-elements)
 * to finish, with a safe upper-bound timeout. Resolves immediately if none are running.
 */
export async function waitForExitAnimations(el: HTMLElement | null, maxMs = 280): Promise<void> {
  if (!el || !el.isConnected || typeof el.getAnimations !== "function") return;
  const anims = el.getAnimations({ subtree: true });
  if (anims.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(anims.map((a) => a.finished)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type DialogPresenceState = {
  /** True when a parent presence host (like FileDialogs) manages exit animation. */
  managed: boolean;
  /** True while the dialog is animating out before unmount. */
  closing: boolean;
  /** Registers the mounted `<dialog>` element with the presence host. */
  registerDialog(el: HTMLDialogElement | null): void;
  /** Called by Dialog once its exit animations finish. */
  onExitComplete(): void;
};

export const DialogPresenceContext = createContext<DialogPresenceState>({
  managed: false,
  closing: false,
  registerDialog: () => {},
  onExitComplete: () => {},
});

export const useDialogPresence = () => useContext(DialogPresenceContext);

/**
 * Keeps a conditionally rendered overlay/panel value mounted during its CSS exit animation.
 * Attach `ref` to the animated DOM element and apply `data-closing={closing ? "" : undefined}`.
 * When `canAnimateOverlay(ref.current)` is false (e.g. jsdom), returns `null` synchronously on close.
 */
export function useAnimatedPresence<T, E extends HTMLElement = HTMLDivElement>(
  value: T | null,
): {
  present: T | null;
  closing: boolean;
  ref: React.RefObject<E | null>;
} {
  const ref = useRef<E | null>(null);
  const [rendered, setRendered] = useState<T | null>(value);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    if (value !== null) {
      setRendered(value);
      setClosing(false);
      return;
    }
    if (rendered === null) return;
    if (!canAnimateOverlay(ref.current)) {
      setRendered(null);
      setClosing(false);
      return;
    }
    setClosing(true);
  }, [value, rendered]);

  useEffect(() => {
    if (!closing) return;
    let cancelled = false;
    const el = ref.current;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      void waitForExitAnimations(el, 260).then(() => {
        if (!cancelled) {
          setRendered(null);
          setClosing(false);
        }
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [closing]);

  // Synchronous unmount path when no CSS animations exist (jsdom / instant exit):
  if (value === null && !closing && !canAnimateOverlay(ref.current)) {
    return { present: null, closing: false, ref };
  }

  return { present: value ?? rendered, closing: value === null && closing, ref };
}

/**
 * Boolean version of `useAnimatedPresence` for toggles (popovers, flyouts, sidebars).
 */
export function useAnimatedOpen<E extends HTMLElement = HTMLDivElement>(
  open: boolean,
): {
  mounted: boolean;
  closing: boolean;
  ref: React.RefObject<E | null>;
} {
  const { present, closing, ref } = useAnimatedPresence<true, E>(open ? true : null);
  return { mounted: present === true, closing, ref };
}
