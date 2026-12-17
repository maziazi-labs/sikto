import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SiktoTransportProvider } from "../src/index";
import { App } from "./App";
import { createMockTransport } from "./mockTransport";
import "./demo.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Missing #root container");
}

createRoot(container).render(
  <StrictMode>
    <SiktoTransportProvider transport={createMockTransport()}>
      <App />
    </SiktoTransportProvider>
  </StrictMode>,
);
