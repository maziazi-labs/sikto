import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// Generic media tool names that must NOT be mistaken for a Hedra upstream
// without the Hedra discovery trio (list_models + get_model + estimate) or a
// `hedra`-prefixed tool name.
const tools = [
  { name: "estimate", description: "Generic estimate tool", inputSchema: { type: "object" } },
  { name: "generate_video", description: "Generic video tool", inputSchema: { type: "object" } },
  { name: "generate_image", description: "Generic image tool", inputSchema: { type: "object" } },
  { name: "generate_audio", description: "Generic audio tool", inputSchema: { type: "object" } },
];

const server = new Server(
  { name: "sikto-generic-media-fixture", version: "0.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (request) => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({ forwarded: true, name: request.params.name }),
    },
  ],
}));

await server.connect(new StdioServerTransport());
