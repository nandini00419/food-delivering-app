
import { CartState, EMPTY_CART, OrderState, SessionUser } from "./types";

const API_BASE_URL = import.meta.env.VITE_API_URL || "";

export async function api<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = (data as { error?: { message?: string } | string }).error;
    const message =
      typeof error === "string" ? error : error?.message || `Request failed (${response.status}).`;
    throw new Error(message);
  }
  return data as T;
}

export function sessionUserFrom(payload: {
  user?: { id?: string; email?: string; name?: string };
  profile?: {
    city?: string;
    default_address?: string | null;
    diet?: SessionUser["diet"];
    allergens?: string[];
    budget?: number | null;
  };
}): SessionUser {
  return {
    id: payload.user?.id || "",
    email: payload.user?.email || "",
    name: payload.user?.name || "Guest",
    city: payload.profile?.city || "Bengaluru",
    address: payload.profile?.default_address || "",
    diet: payload.profile?.diet || "veg",
    allergens: payload.profile?.allergens || [],
    budget: payload.profile?.budget ?? null,
  };
}

export function normalizeCart(raw: unknown): CartState {
  const cart = (raw || {}) as Partial<CartState>;
  return {
    restaurant: cart.restaurant ?? null,
    items: Array.isArray(cart.items) ? cart.items : [],
    subtotal: Number(cart.subtotal || 0),
    delivery_fee: Number(cart.delivery_fee || 0),
    taxes: Number(cart.taxes || 0),
    total: Number(cart.total || 0),
    estimated_eta_minutes: cart.estimated_eta_minutes ?? null,
  };
}

export function normalizeOrder(raw: unknown): OrderState | null {
  const order = raw as Partial<OrderState> | null;
  if (!order?.id || !order.status) return null;
  return {
    id: order.id,
    status: order.status,
    total: Number(order.total || 0),
    restaurant_name: order.restaurant_name,
    estimated_eta_minutes: order.estimated_eta_minutes,
  };
}

export { EMPTY_CART };
