import type { ChatMessageDTO, ToolTraceEntry } from "../services/chatStore.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function lastAssistantMessage(history: ChatMessageDTO[]): ChatMessageDTO | undefined {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index].role === "assistant") return history[index];
  }
  return undefined;
}

function isExplicitConfirmation(message: string): boolean {
  return /^\s*(yes|yeah|yep|sure|confirm|confirmed|go ahead|do it)\b/i.test(message);
}

function hasReadyPreview(toolCalls: ToolTraceEntry[]): boolean {
  return toolCalls.some((tool) => {
    if (tool.name !== "preview_order" || tool.is_error || !isRecord(tool.result)) {
      return false;
    }
    const preview = isRecord(tool.result.preview) ? tool.result.preview : tool.result;
    return preview.stage === "READY";
  });
}

export function getOrderMutationConfirmationError(
  toolName: string,
  args: Record<string, unknown>,
  userMessage: string,
  history: ChatMessageDTO[]
): { code: string; message: string } | null {
  if (toolName !== "place_order" && toolName !== "cancel_order") return null;
  if (!isExplicitConfirmation(userMessage)) {
    return {
      code: "USER_CONFIRMATION_REQUIRED",
      message:
        toolName === "place_order"
          ? "Ask the user to review the order summary and explicitly confirm in a later message before placing it."
          : "Tell the user which order they requested to cancel and ask them to reply yes before cancelling it.",
    };
  }

  const previousAssistant = lastAssistantMessage(history);
  if (toolName === "place_order") {
    if (previousAssistant && hasReadyPreview(previousAssistant.tool_calls)) return null;
    return {
      code: "ORDER_PREVIEW_REQUIRED",
      message: "Show the user a current READY order preview before accepting confirmation.",
    };
  }

  const orderId = typeof args.order_id === "string" ? args.order_id.trim() : "";
  const priorText = previousAssistant?.text ?? "";
  const cancellationPrompt =
    orderId.length > 0 &&
    priorText.toLowerCase().includes(orderId.toLowerCase()) &&
    /\bcancel(?:lation)?\b/i.test(priorText) &&
    /\b(?:reply|respond|say)\s+(?:yes|confirm)\b/i.test(priorText);
  if (cancellationPrompt) return null;

  return {
    code: "CANCELLATION_CONFIRMATION_REQUIRED",
    message:
      "Before cancelling, tell the user the exact order ID and ask them to reply yes. Only cancel after their confirmation.",
  };
}
