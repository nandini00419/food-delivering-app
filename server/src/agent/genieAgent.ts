import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import Groq from "groq-sdk";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "groq-sdk/resources/chat/completions";
import { config } from "../config.js";
import { createTwiggyMcpServer } from "../mcp/mcpServer.js";
import { getGroqErrorStatus, mapGroqError } from "./groqErrors.js";
import { getOrderMutationConfirmationError } from "./orderConfirmation.js";
import {
  retrieveFoodEvidence,
  type FoodRetrievalResult,
} from "../rag/retrieval.js";
import { viewCart } from "../services/cartService.js";
import {
  appendChatMessage,
  type ChatMessageDTO,
  type ToolTraceEntry,
} from "../services/chatStore.js";
import { listOrders } from "../services/orderService.js";
import type { AuthenticatedContext, CartDTO, OrderDTO } from "../types.js";
import { buildGenieSystemPrompt } from "./systemPrompt.js";

const MAX_TOOL_ROUNDS = 8;
const MAX_HISTORY_MESSAGES = 16;
const MAX_TOOL_RESULT_LENGTH = 16_000;

export interface AgentStreamCallbacks {
  onToolCall: (entry: { id: string; name: string; args: Record<string, unknown> }) => void;
  onToolResult: (entry: ToolTraceEntry) => void;
  onToken: (text: string) => void;
  onState: (state: { cart: CartDTO; active_orders: OrderDTO[] }) => void;
  onRetrieval: (result: FoodRetrievalResult) => void;
}

export interface AgentTurnResult {
  assistantText: string;
  toolCalls: ToolTraceEntry[];
  cart: CartDTO;
  activeOrders: OrderDTO[];
}

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

const GenieTurnState = Annotation.Root({
  auth: Annotation<AuthenticatedContext>(),
  sessionId: Annotation<string>(),
  history: Annotation<ChatMessageDTO[]>(),
  userMessage: Annotation<string>(),
  callbacks: Annotation<AgentStreamCallbacks>(),
  retrieval: Annotation<FoodRetrievalResult>(),
  retrievalDurationMs: Annotation<number>(),
  result: Annotation<AgentTurnResult>(),
});

function getActiveOrders(userId: string): OrderDTO[] {
  return listOrders(userId).slice(0, 5);
}

function historyToGroqMessages(
  history: ChatMessageDTO[],
  userMessage: string,
  systemInstruction: string
): ChatCompletionMessageParam[] {
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: systemInstruction },
  ];

  for (const message of history.slice(-MAX_HISTORY_MESSAGES)) {
    if (!message.text.trim()) continue;
    let text = message.text;
    if (message.role === "assistant" && message.tool_calls.length > 0) {
      const traces = message.tool_calls.map((tool) => {
        const result =
          typeof tool.result === "string"
            ? tool.result
            : JSON.stringify(tool.result);
        const clipped = result.length > 1200 ? `${result.slice(0, 1200)}...` : result;
        return `[tool ${tool.name}(${JSON.stringify(tool.args)}) => ${tool.is_error ? "ERROR " : ""}${clipped}]`;
      });
      text += `\n\n<prior_tool_context>\n${traces.join("\n")}\n</prior_tool_context>`;
    }
    messages.push({
      role: message.role === "assistant" ? "assistant" : "user",
      content: text,
    });
  }

  messages.push({ role: "user", content: userMessage });
  return messages;
}

function safeParseToolArguments(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function safeParseToolText(rawText: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    return { text: rawText };
  }
}

function summarizeResultForTrace(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object") return parsed;
  const value = parsed as Record<string, unknown>;
  if (Array.isArray(value.restaurants) && value.restaurants.length > 8) {
    return {
      ...value,
      restaurants: value.restaurants.slice(0, 8),
      _truncated_note: `Showing first 8 of ${value.restaurants.length} restaurants in trace`,
    };
  }
  if (Array.isArray(value.dishes) && value.dishes.length > 10) {
    return {
      ...value,
      dishes: value.dishes.slice(0, 10),
      _truncated_note: `Showing first 10 of ${value.dishes.length} dishes in trace`,
    };
  }
  return parsed;
}

const MUTATING_TOOLS = new Set([
  "add_to_cart",
  "place_order",
  "cancel_order",
  "preview_order",
]);

function fallbackAssistantText(
  retrieval: FoodRetrievalResult
): string {
  const reason = "GROQ_API_KEY is not configured.";
  if (retrieval.sources.length > 0) {
    return `Genie’s AI chat is unavailable (${reason}) so I couldn’t fully interpret your request. I found safe catalog matches using keyword search; their dish IDs and details are shown below. Please verify the menu before ordering.`;
  }
  return `Genie’s AI chat is unavailable (${reason}) and I couldn’t find matching catalog items. Your cart and orders were not changed. Try a dish or cuisine name, or use the catalog and basket controls.`;
}

async function runAgentTurn(
  auth: AuthenticatedContext,
  sessionId: string,
  history: ChatMessageDTO[],
  userMessage: string,
  callbacks: AgentStreamCallbacks,
  retrieval: FoodRetrievalResult,
  retrievalDurationMs: number
): Promise<AgentTurnResult> {
  const collectedToolCalls: ToolTraceEntry[] = [];
  if (retrieval.mode !== "not_applicable") {
    collectedToolCalls.push({
      id: `rag_${crypto.randomUUID()}`,
      name: "catalog_menu_search",
      args: { query: userMessage },
      result: retrieval,
      is_error: false,
      duration_ms: retrievalDurationMs,
    });
  }

  if (!config.groqApiKey) {
    const assistantText = fallbackAssistantText(retrieval);
    callbacks.onToken(assistantText);
    appendChatMessage(sessionId, "assistant", assistantText, collectedToolCalls);
    const cart = viewCart(auth.user.id, auth.profile);
    const activeOrders = getActiveOrders(auth.user.id);
    callbacks.onState({ cart, active_orders: activeOrders });
    return { assistantText, toolCalls: collectedToolCalls, cart, activeOrders };
  }

  const mcpServer = createTwiggyMcpServer(auth);
  const mcpClient = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const groq = new Groq({ apiKey: config.groqApiKey });
  let assistantText = "";

  try {
    await mcpServer.connect(serverTransport);
    await mcpClient.connect(clientTransport);
    const { tools: mcpTools } = await mcpClient.listTools();
    const tools: ChatCompletionTool[] = mcpTools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description ?? "",
        parameters: tool.inputSchema,
      },
    }));

    const systemInstruction = buildGenieSystemPrompt(
      auth.profile,
      viewCart(auth.user.id, auth.profile),
      retrieval
    );
    const messages = historyToGroqMessages(history, userMessage, systemInstruction);

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const pendingByIndex = new Map<number, PendingToolCall>();
      try {
        const stream = await groq.chat.completions.create({
          model: config.groqModel,
          messages,
          tools,
          tool_choice: "auto",
          temperature: 0.2,
          stream: true,
        });

        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta;
          if (typeof delta?.content === "string" && delta.content.length > 0) {
            assistantText += delta.content;
            callbacks.onToken(delta.content);
          }
          for (const partial of delta?.tool_calls ?? []) {
            const current = pendingByIndex.get(partial.index) ?? {
              id: "",
              name: "",
              arguments: "",
            };
            if (partial.id) current.id += partial.id;
            if (partial.function?.name) current.name += partial.function.name;
            if (partial.function?.arguments) {
              current.arguments += partial.function.arguments;
            }
            pendingByIndex.set(partial.index, current);
          }
        }
      } catch (error) {
        const mappedError = mapGroqError(error);
        console.error("[agent] Groq generation failed:", {
          status: getGroqErrorStatus(error),
          code: mappedError.code,
          model: config.groqModel,
          message: mappedError.message,
        });
        const errorText = assistantText.trim()
          ? `${assistantText}\n\n${mappedError.message}`
          : mappedError.message;
        appendChatMessage(sessionId, "assistant", errorText, collectedToolCalls);
        throw mappedError;
      }

      const pendingCalls = [...pendingByIndex.entries()]
        .sort(([left], [right]) => left - right)
        .map(([, call]) => call);
      if (pendingCalls.length === 0) break;
      pendingCalls.forEach((call, index) => {
        if (!call.id) call.id = `tc_${round}_${index + 1}`;
      });

      messages.push({
        role: "assistant",
        content: null,
        tool_calls: pendingCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
        })),
      });

      let stateChanged = false;
      for (const call of pendingCalls) {
        const callId = call.id || `tc_${round}_${collectedToolCalls.length + 1}`;
        let args: Record<string, unknown> = {};
        let parsedResult: unknown;
        let isError = false;
        const startedAt = Date.now();

        try {
          args = safeParseToolArguments(call.arguments);
          callbacks.onToolCall({ id: callId, name: call.name, args });
          const confirmationError = getOrderMutationConfirmationError(
            call.name,
            args,
            userMessage,
            history
          );
          if (confirmationError) {
            isError = true;
            parsedResult = { error: confirmationError };
          } else {
            const mcpResult = await mcpClient.callTool({
              name: call.name,
              arguments: args,
            });
            isError = Boolean(mcpResult.isError);
            const firstContent = Array.isArray(mcpResult.content) ? mcpResult.content[0] : undefined;
            const rawText =
              firstContent && typeof firstContent === "object" && "text" in firstContent
                ? String((firstContent as { text?: unknown }).text ?? "{}")
                : "{}";
            parsedResult = safeParseToolText(rawText);
          }
        } catch (error) {
          isError = true;
          parsedResult = {
            error: {
              code: "TOOL_EXECUTION_ERROR",
              message: error instanceof Error ? error.message : "The tool call failed.",
            },
          };
        }

        const traceEntry: ToolTraceEntry = {
          id: callId,
          name: call.name,
          args,
          result: summarizeResultForTrace(parsedResult),
          is_error: isError,
          duration_ms: Date.now() - startedAt,
        };
        collectedToolCalls.push(traceEntry);
        callbacks.onToolResult(traceEntry);
        if (!isError && MUTATING_TOOLS.has(call.name)) stateChanged = true;

        let toolContent = JSON.stringify(parsedResult);
        if (toolContent.length > MAX_TOOL_RESULT_LENGTH) {
          toolContent = `${toolContent.slice(0, MAX_TOOL_RESULT_LENGTH)}… [truncated]`;
        }
        messages.push({
          role: "tool",
          tool_call_id: callId,
          content: toolContent,
        });
      }

      if (stateChanged) {
        callbacks.onState({
          cart: viewCart(auth.user.id, auth.profile),
          active_orders: getActiveOrders(auth.user.id),
        });
      }
    }

    if (!assistantText.trim()) {
      assistantText =
        "I checked your request with Twiggy's menu tools. Could you clarify what you'd like to do next?";
      callbacks.onToken(assistantText);
    }

    appendChatMessage(sessionId, "assistant", assistantText, collectedToolCalls);
    const cart = viewCart(auth.user.id, auth.profile);
    const activeOrders = getActiveOrders(auth.user.id);
    callbacks.onState({ cart, active_orders: activeOrders });
    return { assistantText, toolCalls: collectedToolCalls, cart, activeOrders };
  } finally {
    await Promise.allSettled([mcpClient.close(), mcpServer.close()]);
  }
}

const genieTurnWorkflow = new StateGraph(GenieTurnState)
  .addNode("retrieve_food_context", async (state) => {
    const startedAt = Date.now();
    const retrieval = await retrieveFoodEvidence({
      query: state.userMessage,
      profile: state.auth.profile,
      limit: 6,
    });
    state.callbacks.onRetrieval(retrieval);
    return {
      retrieval,
      retrievalDurationMs: Date.now() - startedAt,
    };
  })
  .addNode("run_agent_turn", async (state) => ({
    result: await runAgentTurn(
      state.auth,
      state.sessionId,
      state.history,
      state.userMessage,
      state.callbacks,
      state.retrieval,
      state.retrievalDurationMs
    ),
  }))
  .addEdge(START, "retrieve_food_context")
  .addEdge("retrieve_food_context", "run_agent_turn")
  .addEdge("run_agent_turn", END)
  .compile();

export async function runGenieChatTurn(
  auth: AuthenticatedContext,
  sessionId: string,
  history: ChatMessageDTO[],
  userMessage: string,
  callbacks: AgentStreamCallbacks
): Promise<AgentTurnResult> {
  appendChatMessage(sessionId, "user", userMessage, []);
  const state = await genieTurnWorkflow.invoke({
    auth,
    sessionId,
    history,
    userMessage,
    callbacks,
  });
  return state.result;
}
