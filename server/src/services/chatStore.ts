import crypto from "node:crypto";
import { getDb, runInTransaction } from "../db/index.js";
import { AppError } from "../utils/errors.js";

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  is_error: boolean;
  duration_ms: number;
}

export interface ChatSessionDTO {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ChatMessageDTO {
  id: number;
  session_id: string;
  role: "user" | "assistant";
  text: string;
  tool_calls: ToolTraceEntry[];
  created_at: string;
}

export function createChatSession(userId: string, firstMessage: string): ChatSessionDTO {
  const db = getDb();
  const id = `chat_${crypto.randomUUID()}`;
  const nowIso = new Date().toISOString();
  const trimmed = firstMessage.trim().replace(/\s+/g, " ");
  const title = trimmed.length > 48 ? `${trimmed.slice(0, 45)}...` : trimmed || "New chat";

  db.prepare(
    `
    INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    `
  ).run(id, userId, title, nowIso, nowIso);

  return { id, user_id: userId, title, created_at: nowIso, updated_at: nowIso };
}

export function getOrCreateChatSession(
  userId: string,
  sessionId: string | undefined,
  firstMessage: string
): ChatSessionDTO {
  if (!sessionId || !sessionId.trim()) {
    return createChatSession(userId, firstMessage);
  }
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM chat_sessions WHERE id = ?")
    .get(sessionId.trim()) as ChatSessionDTO | undefined;
  if (!row) {
    return createChatSession(userId, firstMessage);
  }
  if (row.user_id !== userId) {
    throw new AppError(403, "SESSION_FORBIDDEN", "You do not have access to this chat session.");
  }
  return row;
}

export function listChatSessions(userId: string): ChatSessionDTO[] {
  const db = getDb();
  return db
    .prepare("SELECT * FROM chat_sessions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 30")
    .all(userId) as unknown as ChatSessionDTO[];
}

export function getChatMessages(userId: string, sessionId: string): {
  session: ChatSessionDTO;
  messages: ChatMessageDTO[];
} {
  const db = getDb();
  const session = db
    .prepare("SELECT * FROM chat_sessions WHERE id = ?")
    .get(sessionId.trim()) as ChatSessionDTO | undefined;

  if (!session) {
    throw new AppError(404, "SESSION_NOT_FOUND", `Chat session "${sessionId}" not found.`);
  }
  if (session.user_id !== userId) {
    throw new AppError(403, "SESSION_FORBIDDEN", "You do not have access to this chat session.");
  }

  const rows = db
    .prepare("SELECT * FROM chat_messages WHERE session_id = ? ORDER BY id ASC")
    .all(session.id) as unknown as Array<{
    id: number;
    session_id: string;
    role: "user" | "assistant";
    text: string;
    tool_calls_json: string;
    created_at: string;
  }>;

  return {
    session,
    messages: rows.map((r) => ({
      id: r.id,
      session_id: r.session_id,
      role: r.role,
      text: r.text,
      tool_calls: JSON.parse(r.tool_calls_json) as ToolTraceEntry[],
      created_at: r.created_at,
    })),
  };
}

export function appendChatMessage(
  sessionId: string,
  role: "user" | "assistant",
  text: string,
  toolCalls: ToolTraceEntry[] = []
): ChatMessageDTO {
  const nowIso = new Date().toISOString();
  const id = runInTransaction((tx) => {
    const info = tx
      .prepare(
        `
        INSERT INTO chat_messages (session_id, role, text, tool_calls_json, created_at)
        VALUES (?, ?, ?, ?, ?)
        `
      )
      .run(sessionId, role, text, JSON.stringify(toolCalls), nowIso);

    tx.prepare("UPDATE chat_sessions SET updated_at = ? WHERE id = ?").run(
      nowIso,
      sessionId
    );
    return Number(info.lastInsertRowid);
  });

  return {
    id,
    session_id: sessionId,
    role,
    text,
    tool_calls: toolCalls,
    created_at: nowIso,
  };
}

export function deleteChatSession(userId: string, sessionId: string): void {
  const db = getDb();
  const session = db
    .prepare("SELECT id, user_id FROM chat_sessions WHERE id = ?")
    .get(sessionId.trim()) as { id: string; user_id: string } | undefined;

  if (!session) {
    throw new AppError(404, "SESSION_NOT_FOUND", `Chat session "${sessionId}" not found.`);
  }
  if (session.user_id !== userId) {
    throw new AppError(403, "SESSION_FORBIDDEN", "You do not have access to this chat session.");
  }

  db.prepare("DELETE FROM chat_sessions WHERE id = ?").run(session.id);
}
