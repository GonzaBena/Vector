/**
 * Keeps every floating popover/menu inside the viewport.
 *
 * Menus and popovers are positioned relative to their trigger with plain CSS, so near a window
 * edge they can spill off screen. Rather than teach each one to measure itself, a single
 * MutationObserver watches for them being mounted and nudges them back in:
 *  - submenus that would overflow on the right flip to the left of their parent item,
 *  - everything else is shifted with the independent CSS `translate` property (so it never
 *    fights the `transform` open/close animations),
 *  - anything taller than the window gets a max-height and scrolls.
 */

const SELECTOR = [
  ".menu",
  ".bind-menu",
  ".font-pop",
  ".agent-picker",
  ".agent-mention-popover",
  ".label-popover",
].join(",");

const PAD = 8;

export function fitInViewport(el: HTMLElement): void {
  if (!el.isConnected || el.hasAttribute("data-closing")) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw === 0 || vh === 0) return;

  el.style.translate = "";
  if (el.classList.contains("submenu")) delete el.dataset.flip;

  if (el.offsetWidth === 0 && el.offsetHeight === 0) return;

  // The root context menu positions itself (see ContextMenu.tsx).
  if (el.classList.contains("context-menu")) return;

  // Scrolling would clip any submenu hanging off the menu, so only plain popovers scroll.
  if (el.offsetHeight > vh - PAD * 2 && el.querySelector(".mi-wrap") === null) {
    el.style.maxHeight = `${vh - PAD * 2}px`;
    el.style.overflowY = "auto";
  }

  // Layout size (offsetWidth/Height) instead of the bounding rect's, so the open animation's
  // scale() doesn't skew the measurement.
  const measure = () => {
    const b = el.getBoundingClientRect();
    return { left: b.left, top: b.top, right: b.left + el.offsetWidth, bottom: b.top + el.offsetHeight };
  };
  let r = measure();

  if (el.classList.contains("submenu") && r.right > vw - PAD && el.offsetWidth <= r.left) {
    el.dataset.flip = "left";
    r = measure();
  }

  let dx = 0;
  let dy = 0;
  if (r.right > vw - PAD) dx = vw - PAD - r.right;
  if (r.left + dx < PAD) dx = PAD - r.left;
  if (r.bottom > vh - PAD) dy = vh - PAD - r.bottom;
  if (r.top + dy < PAD) dy = PAD - r.top;
  if (dx !== 0 || dy !== 0) el.style.translate = `${Math.round(dx)}px ${Math.round(dy)}px`;
}

function collect(node: Node, out: Set<HTMLElement>): void {
  if (!(node instanceof HTMLElement)) return;
  if (node.matches(SELECTOR)) out.add(node);
  node.querySelectorAll<HTMLElement>(SELECTOR).forEach((e) => out.add(e));
}

/** Starts watching the document; returns a cleanup function. */
export function installKeepInView(): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {};
  const mo = new MutationObserver((records) => {
    const found = new Set<HTMLElement>();
    for (const rec of records) rec.addedNodes.forEach((n) => collect(n, found));
    // Parents first, so a submenu measures against its already-corrected parent menu.
    [...found].sort((a, b) => (a.contains(b) ? -1 : b.contains(a) ? 1 : 0)).forEach(fitInViewport);
  });
  mo.observe(document.body, { childList: true, subtree: true });
  const onResize = () => document.querySelectorAll<HTMLElement>(SELECTOR).forEach(fitInViewport);
  window.addEventListener("resize", onResize);
  return () => {
    mo.disconnect();
    window.removeEventListener("resize", onResize);
  };
}
