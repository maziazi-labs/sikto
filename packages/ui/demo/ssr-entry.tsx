import { renderToString } from "react-dom/server";

import { SiktoTransportProvider } from "../src/index";
import { App } from "./App";
import { createMockTransport } from "./mockTransport";

/**
 * SSR smoke entry.
 *
 * Bundling this file with `vite build --ssr` proves that `@sikto/ui` renders on
 * a server runtime without pulling in browser-only or Node-only modules.
 */
export function render(): string {
  return renderToString(
    <SiktoTransportProvider transport={createMockTransport()}>
      <App />
    </SiktoTransportProvider>,
  );
}

export default render;
