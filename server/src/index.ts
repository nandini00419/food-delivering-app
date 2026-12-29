import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { ZodError } from "zod";
import { config } from "./config.js";
import { closeDb, getDb } from "./db/index.js";
import { ensureCatalogSeeded } from "./db/seed.js";
import { mcpRouter } from "./mcp/mcpRoutes.js";
import { authRouter } from "./routes/authRoutes.js";
import { cartRouter } from "./routes/cartRoutes.js";
import { catalogRouter } from "./routes/catalogRoutes.js";
import { chatRouter } from "./routes/chatRoutes.js";
import { orderRouter } from "./routes/orderRoutes.js";
import { getCatalogMeta } from "./services/catalogService.js";
import { isAppError } from "./utils/errors.js";

export function createApp() {
  const app = express();

  const allowedOrigins = config.corsOrigin
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins.includes("*") ? true : allowedOrigins,
      credentials: true,
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
      ],
      exposedHeaders: ["Mcp-Session-Id"],
    })
  );
  app.use(express.json({ limit: "1mb" }));

  // Health check
  app.get("/api/health", (_req, res) => {
    const meta = getCatalogMeta();
    res.status(200).json({
      status: "ok",
      service: "twiggy-genie-server",
      counts: meta.counts,
      timestamp: new Date().toISOString(),
    });
  });

  // Mount Streamable HTTP MCP Server at /mcp (protected by per-user Bearer auth)
  app.use("/mcp", mcpRouter);

  // Mount Phase 1 routers
  app.use("/api", authRouter);
  app.use("/api", catalogRouter);
  app.use("/api/cart", cartRouter);
  app.use("/api/orders", orderRouter);
  app.use("/api/chat", chatRouter);

  // 404 handler for unknown API paths
  app.use("/api", (_req, res) => {
    res.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: "API endpoint not found.",
      },
    });
  });

  // Serve built Genie web app in production when frontend/dist exists
  const frontendDist = path.resolve(config.serverRoot, "..", "frontend", "dist");
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get(/^(?!\/api(?:\/|$)|\/mcp(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(frontendDist, "index.html"));
    });
  }

  // Central error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request payload.",
          details: err.flatten(),
        },
      });
      return;
    }

    if (isAppError(err)) {
      res.status(err.status).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      "status" in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_JSON",
          message: "Malformed JSON request body.",
        },
      });
      return;
    }

    console.error("[server] Unhandled error:", err);
    res.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected server error occurred.",
      },
    });
  });

  return app;
}

// Initialize database and auto-seed on cold start if empty
getDb();
const seeded = ensureCatalogSeeded();
if (seeded) {
  console.log(
    `[startup] Auto-seeded ${seeded.restaurantsCount} restaurants and ${seeded.dishesCount} dishes.`
  );
}
console.log(
  `[startup] Groq chat ${config.groqApiKey ? "configured" : "not configured"} (${config.groqModel}).`
);

const app = createApp();
const server = app.listen(config.port, config.host, () => {
  console.log(
    `[startup] Twiggy Genie server listening on http://${config.host}:${config.port}`
  );
});

const shutdown = (signal: string) => {
  console.log(`[shutdown] Received ${signal}, closing server and DB...`);
  server.close(() => {
    closeDb();
    process.exit(0);
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
