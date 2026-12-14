import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { connectStore } from "./doc/store-context";
import "./theme.css";

// Built once per page, outside React: StrictMode's double render must not open a second socket.
const store = connectStore(location.host);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App store={store} />
  </StrictMode>,
);
