import { Router, type Response } from "express";
import { z } from "zod";
import { runGenieChatTurn } from "../agent/genieAgent.js";
import {
  deleteChatSession,
  getChatMessages,
  getOrCreateChatSession,
  listChatSessions,
} from "../services/chatStore.js";
import { requireAuth } from "../utils/auth.js";
import { isAppError } from "../utils/errors.js";

export const chatRouter = Router();

chatRouter.use(requireAuth);

function sendSse(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

const chatRequestSchema = z.object({
  message: z.string().trim().min(1, "Message cannot be empty.").max(2000),
  session_id: z.string().min(1).optional(),
});

/**
 * POST /api/chat — Server-Sent Events (SSE) streaming Genie AI agent endpoint.
 * Streams: session, tool_call, tool_result, token, state, done (or error).
 */
chatRouter.post("/", async (req, res, next) => {
  let parsed: z.infer<typeof chatRequestSchema>;
  try {
    parsed = chatRequestSchema.parse(req.body ?? {});
  } catch (err) {
    next(err);
    return;
  }

  const auth = req.auth!;
  let session;
  let priorMessages = [];
  try {
    session = getOrCreateChatSession(auth.user.id, parsed.session_id, parsed.message);
    priorMessages = getChatMessages(auth.user.id, session.id).messages;
  } catch (err) {
    next(err);
    return;
  }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  sendSse(res, "session", { session_id: session.id, title: session.title });

  try {
    const result = await runGenieChatTurn(
      auth,
      session.id,
      priorMessages,
      parsed.message,
      {
        onToolCall: (entry) => sendSse(res, "tool_call", entry),
        onToolResult: (entry) => sendSse(res, "tool_result", entry),
        onToken: (text) => sendSse(res, "token", { text }),
        onState: (state) => sendSse(res, "state", state),
        onRetrieval: (result) => sendSse(res, "retrieval", result),
      }
    );

    sendSse(res, "done", {
      session_id: session.id,
      assistant_text: result.assistantText,
      tool_calls: result.toolCalls,
      cart: result.cart,
      active_orders: result.activeOrders,
    });
  } catch (err) {
    const code = isAppError(err) ? err.code : "AGENT_ERROR";
    const status = isAppError(err) ? err.status : 500;
    console.error("[chat] Turn failed:", { code, status });
    if (isAppError(err)) {
      sendSse(res, "error", { code: err.code, message: err.message });
    } else {
      sendSse(res, "error", {
        code: "AGENT_ERROR",
        message: "Something went wrong while running Twiggy Genie. Please retry.",
      });
    }
  } finally {
    res.end();
  }
});

chatRouter.get("/sessions", (req, res, next) => {
  try {
    const sessions = listChatSessions(req.auth!.user.id);
    res.status(200).json({ sessions });
  } catch (err) {
    next(err);
  }
});

chatRouter.get("/sessions/:id", (req, res, next) => {
  try {
    const data = getChatMessages(req.auth!.user.id, String(req.params.id));
    res.status(200).json(data);
  } catch (err) {
    next(err);
  }
});

chatRouter.delete("/sessions/:id", (req, res, next) => {
  try {
    deleteChatSession(req.auth!.user.id, String(req.params.id));
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});
