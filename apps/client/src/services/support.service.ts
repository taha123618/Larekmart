/**
 * support.service.ts — Storefront Client Service for Customer Support Tickets
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import type {
  Ticket,
  TicketMessage,
  TicketCategory,
  CreateTicketInput,
  AddTicketMessageInput,
  TicketFilterInput,
  AiSupportResponse,
  AiSupportHistoryMessage,
  AiSupportStreamEvent,
} from "@repo/types";
import { getApiGatewayUrl } from "./gateway.service";

const SUPPORT_BASE = `${getApiGatewayUrl()}/api/v1/support`;

function getHeaders(authToken?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }
  return headers;
}

/**
 * Fetch customer's own support tickets
 */
export async function fetchMyTickets(
  filter?: Partial<TicketFilterInput>,
  authToken?: string | null,
): Promise<{ total: number; items: Ticket[] }> {
  const params = new URLSearchParams();
  if (filter?.status) params.set("status", filter.status);
  if (filter?.priority) params.set("priority", filter.priority);
  if (filter?.orderId) params.set("orderId", filter.orderId);
  if (filter?.search) params.set("search", filter.search);
  if (filter?.limit) params.set("limit", String(filter.limit));
  if (filter?.offset) params.set("offset", String(filter.offset));

  const qs = params.toString();
  const url = `${SUPPORT_BASE}/tickets${qs ? `?${qs}` : ""}`;

  const res = await fetchWithTimeout(url, {
    method: "GET",
    headers: getHeaders(authToken),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to fetch support tickets (${res.status})`,
    );
  }

  const json = await res.json();
  return {
    total: json.total || 0,
    items: json.items || [],
  };
}

/**
 * Fetch detailed ticket with message timeline (internal notes are redacted)
 */
export async function fetchMyTicketById(
  id: string,
  authToken?: string | null,
): Promise<Ticket> {
  const res = await fetchWithTimeout(`${SUPPORT_BASE}/tickets/${id}`, {
    method: "GET",
    headers: getHeaders(authToken),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to fetch ticket ${id} (${res.status})`,
    );
  }

  const json = await res.json();
  return json.data;
}

/**
 * Create a new customer support ticket
 */
export async function createSupportTicket(
  input: CreateTicketInput,
  authToken?: string | null,
): Promise<Ticket> {
  const res = await fetchWithTimeout(`${SUPPORT_BASE}/tickets`, {
    method: "POST",
    headers: getHeaders(authToken),
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to create support ticket (${res.status})`,
    );
  }

  const json = await res.json();
  return json.data;
}

/**
 * Add a customer reply to an open support ticket
 */
export async function addTicketReply(
  id: string,
  input: AddTicketMessageInput,
  authToken?: string | null,
): Promise<TicketMessage> {
  const res = await fetchWithTimeout(`${SUPPORT_BASE}/tickets/${id}/messages`, {
    method: "POST",
    headers: getHeaders(authToken),
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to post message (${res.status})`,
    );
  }

  const json = await res.json();
  return json.data;
}

/**
 * Fetch available support categories
 */
export async function fetchSupportCategories(
  authToken?: string | null,
): Promise<TicketCategory[]> {
  const res = await fetchWithTimeout(`${SUPPORT_BASE}/categories`, {
    method: "GET",
    headers: getHeaders(authToken),
    cache: "no-store",
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `Failed to fetch support categories (${res.status})`,
    );
  }

  const json = await res.json();
  return json.data;
}

/**
 * Ask AI Support Assistant for instant guidance & FAQ responses
 */
export interface AiSupportChatContext {
  orderId?: string;
  productId?: string;
  category?: string;
  conversationId?: string;
  history?: AiSupportHistoryMessage[];
  authToken?: string | null;
  signal?: AbortSignal;
}

export interface AiSupportStreamHandlers {
  onEvent?: (event: AiSupportStreamEvent) => void;
  onDelta?: (delta: string) => void;
}

function buildAiChatPayload(
  message: string,
  context?: AiSupportChatContext,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { message };
  if (context?.orderId || context?.productId || context?.category) {
    payload.context = {
      ...(context.orderId ? { orderId: context.orderId } : {}),
      ...(context.productId ? { productId: context.productId } : {}),
      ...(context.category ? { category: context.category } : {}),
    };
  }
  if (context?.orderId) payload.orderId = context.orderId;
  if (context?.conversationId) payload.conversationId = context.conversationId;
  if (context?.history && context.history.length > 0) {
    payload.history = context.history.slice(-20);
  }
  return payload;
}

export async function askAiSupportAssistant(
  message: string,
  context?: AiSupportChatContext,
): Promise<AiSupportResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (context?.authToken) {
    headers["Authorization"] = `Bearer ${context.authToken}`;
  }

  const res = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/support/ai/chat`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(buildAiChatPayload(message, context)),
      signal: context?.signal,
    },
  );

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `AI Support Assistant error (${res.status})`,
    );
  }

  const json = await res.json();
  return json.data;
}

/**
 * Stream AI Support Assistant replies over Server-Sent Events. Emits `delta`
 * chunks through `onDelta`/`onEvent` and resolves with the final response once
 * the `done` event arrives.
 */
export async function streamAiSupportAssistant(
  message: string,
  context?: AiSupportChatContext,
  handlers: AiSupportStreamHandlers = {},
): Promise<AiSupportResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (context?.authToken) {
    headers["Authorization"] = `Bearer ${context.authToken}`;
  }

  // Streams can span multiple provider chunks; allow a longer ceiling than the
  // default short-request timeout.
  const res = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/support/ai/chat/stream`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(buildAiChatPayload(message, context)),
      signal: context?.signal,
    },
    60_000,
  );

  const contentType = res.headers.get("content-type") ?? "";
  if (!res.ok || !contentType.includes("text/event-stream") || !res.body) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.message || `AI Support Assistant error (${res.status})`,
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const streamState: { response: AiSupportResponse | null } = {
    response: null,
  };
  let buffer = "";

  const handleFrame = (frame: string) => {
    const raw = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!raw || raw === "[DONE]") return;

    let event: AiSupportStreamEvent;
    try {
      event = JSON.parse(raw) as AiSupportStreamEvent;
    } catch {
      return;
    }

    handlers.onEvent?.(event);
    if (event.type === "delta") {
      handlers.onDelta?.(event.text);
    } else if (event.type === "done") {
      streamState.response = event.response;
    } else if (event.type === "error") {
      throw new Error(event.message || "AI Support Assistant stream error");
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        handleFrame(frame);
        boundary = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim().length > 0) handleFrame(buffer);
  } finally {
    reader.releaseLock();
  }

  const finalResponse = streamState.response;
  if (!finalResponse) {
    throw new Error("AI Support Assistant stream ended unexpectedly");
  }
  return finalResponse;
}
