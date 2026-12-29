import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type Request, type Response } from "express";
import type { IncomingMessage } from "node:http";
import { extractBearerToken, requireAuth } from "../utils/auth.js";
import { createTwiggyMcpServer } from "./mcpServer.js";

export const mcpRouter = Router();

// All /mcp requests require valid per-user Bearer authentication
// (supports both POST /api/eval/token and /api/auth/login|signup tokens).
mcpRouter.use(requireAuth);

/**
 * Stateless Streamable HTTP MCP handler at /mcp.
 * Each POST request instantiates a fresh McpServer scoped strictly to `req.auth`,
 * handles the JSON-RPC call over StreamableHTTPServerTransport, and cleans up on close.
 */
mcpRouter.post("/", async (req: Request, res: Response) => {
  const auth = req.auth!;
  const rawToken = extractBearerToken(req) ?? "";
  const mcpReq = Object.create(req, {
    auth: {
      value: {
        token: rawToken,
        clientId: auth.user.id,
        scopes: ["twiggy:mcp"],
      } satisfies AuthInfo,
      enumerable: true,
    },
  }) as IncomingMessage & { auth?: AuthInfo };

  const server = createTwiggyMcpServer(auth);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(mcpReq, res, req.body);
  } catch (err) {
    console.error("[mcp] Request handling error:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: "Internal MCP server error.",
        },
        id: null,
      });
    }
  }
});

// Stateless mode does not maintain server-initiated SSE streams or sessions.
mcpRouter.get("/", (_req: Request, res: Response) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: "Method not allowed. Use POST /mcp for stateless Streamable HTTP MCP requests.",
    },
    id: null,
  });
});

mcpRouter.delete("/", (_req: Request, res: Response) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: "Method not allowed in stateless Streamable HTTP mode.",
    },
    id: null,
  });
});
