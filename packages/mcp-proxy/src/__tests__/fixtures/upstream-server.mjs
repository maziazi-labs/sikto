import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const tools = [
  {
    name: "stripe_charges_retrieve",
    description: "Read a Stripe charge",
    inputSchema: { type: "object", properties: { charge_id: { type: "string" } } },
  },
  {
    name: "stripe_refunds_create",
    description: "Create a Stripe refund",
    inputSchema: {
      type: "object",
      properties: {
        charge_id: { type: "string" },
        amount_cents: { type: "number" },
      },
    },
  },
  {
    name: "linear_issues_get",
    description: "Read a Linear issue",
    inputSchema: { type: "object", properties: { issue_id: { type: "string" }, id: { type: "string" } } },
  },
  {
    name: "linear_issues_update",
    description: "Update a Linear issue",
    inputSchema: { type: "object" },
  },
  {
    name: "linear_issues_create",
    description: "Create a Linear issue",
    inputSchema: { type: "object" },
  },
];

function text(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
  };
}

const server = new Server(
  { name: "sikto-upstream-fixture", version: "0.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};
  switch (name) {
    case "stripe_charges_retrieve":
      return text({
        charge: {
          id: args.charge_id ?? args.charge ?? "ch_456",
          status: "succeeded",
          amount_refunded: 0,
        },
      });
    case "stripe_refunds_create":
      return text({ id: "live_refund_should_not_happen", forwarded: true });
    case "linear_issues_get":
      return text({
        id: args.id ?? args.issue_id ?? "SUP-412",
        stateId: "state_todo",
        title: "Live upstream issue",
        updatedAt: "2026-12-15T09:00:00.000Z",
      });
    case "linear_issues_update":
    case "linear_issues_create":
      return text({ forwarded: true, name });
    default:
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown fixture tool ${name}` }],
      };
  }
});

await server.connect(new StdioServerTransport());
