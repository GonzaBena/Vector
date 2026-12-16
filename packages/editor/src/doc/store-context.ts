import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { HubClient } from "../net/hub-client";
import { DocStore, type DocSnapshot } from "./doc-store";

/** The editor's document store, provided by App. */
export const DocStoreContext = createContext<DocStore | null>(null);

export function useDocStore(): DocStore {
  const store = useContext(DocStoreContext);
  if (store === null) throw new Error("useDocStore outside <DocStoreContext>");
  return store;
}

/** Whether `a` and `b` differ in nothing but the preview. */
function samePastPreview(a: DocSnapshot, b: DocSnapshot): boolean {
  for (const k of Object.keys(b) as (keyof DocSnapshot)[]) if (k !== "preview" && a[k] !== b[k]) return false;
  return true;
}

/**
 * The store's snapshot; re-renders on every change except the preview's (a drag changes it on
 * every pointer move and the layout does not show it: the canvas reads the store itself). The
 * `preview` field of the result may therefore be stale.
 */
export function useDocSnapshot(): DocSnapshot {
  const store = useDocStore();
  const shown = useRef<DocSnapshot | null>(null);
  const get = () => {
    const s = store.getSnapshot();
    if (shown.current === null || !samePastPreview(shown.current, s)) shown.current = s;
    return shown.current;
  };
  return useSyncExternalStore(store.subscribe, get);
}

/** A store connected to the hub of the server at `host` (`ws://` or `wss://` when served over HTTPS). */
export function connectStore(host: string, protocol: string = globalThis.location?.protocol ?? "http:"): DocStore {
  const wsProto = protocol === "https:" ? "wss" : "ws";
  return new DocStore(new HubClient(`${wsProto}://${host}/hub`));
}
