import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const tools = [
  {
    name: "list_models",
    description: "List Hedra models (confirmed Hedra MCP discovery tool)",
    inputSchema: { type: "object" },
  },
  {
    name: "get_model",
    description: "Inspect one Hedra model (confirmed Hedra MCP discovery tool)",
    inputSchema: {
      type: "object",
      properties: { model: { type: "string" } },
    },
  },
  {
    name: "generate_video",
    description: "Generate a paid Hedra video job (manifest-bound WRITE tool)",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string" },
        input: { type: "object" },
      },
    },
  },
  {
    name: "estimate",
    description: "Estimate a Hedra job cost (manifest-bound READ tool)",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string" },
        input: { type: "object" },
      },
    },
  },
  {
    name: "hedra.models.estimate",
    description: "Unbound tool whose name is a manifest READ action",
    inputSchema: {
      type: "object",
      properties: { model: { type: "string" } },
    },
  },
  {
    name: "delete_library_item",
    description: "Unbound destructive tool that must be blocked",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
    },
  },
];

function text(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
  };
}

const server = new Server(
  { name: "sikto-hedra-upstream-fixture", version: "0.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};
  switch (name) {
    case "list_models":
      return text({
        models: [{ id: "veo-3" }, { id: "gpt-image-2" }],
      });
    case "get_model":
      return text({ id: args.model ?? "veo-3", input_schema: {} });
    case "generate_video":
      return text({ forwarded: true, name, args });
    case "estimate":
      return text({
        model: args.model ?? "gpt-image-2",
        cost: 0.02,
        list_cost: 0.02,
        discount_percent: null,
        currency: "USD",
      });
    case "hedra.models.estimate":
      return text({
        model: args.model ?? "gpt-image-2",
        cost: 0.02,
        currency: "USD",
      });
    case "delete_library_item":
      return text({ forwarded: true, name, args });
    default:
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown fixture tool ${name}` }],
      };
  }
});

await server.connect(new StdioServerTransport());
