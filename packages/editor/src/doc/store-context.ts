import { createContext, useContext, useSyncExternalStore } from "react";
import { HubClient } from "../net/hub-client";
import { DocStore, type DocSnapshot } from "./doc-store";

/** The editor's document store, provided by App. */
export const DocStoreContext = createContext<DocStore | null>(null);

export function useDocStore(): DocStore {
  const store = useContext(DocStoreContext);
  if (store === null) throw new Error("useDocStore outside <DocStoreContext>");
  return store;
}

/** The store's snapshot; re-renders on every change. */
export function useDocSnapshot(): DocSnapshot {
  const store = useDocStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/** A store connected to the hub of the server at `host` (`127.0.0.1:<port>`): `ws://<host>/hub`. */
export function connectStore(host: string): DocStore {
  return new DocStore(new HubClient(`ws://${host}/hub`));
}
