import { fileURLToPath } from "node:url";

export default {
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: {
    alias: {
      "@sikto/core": fileURLToPath(
        new URL("../packages/core/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["convex/**/*.test.ts"],
  },
};
