export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  diet: DietType;
  allergens: string[];
  budget: number | null;
}

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type?: string;
  allergens?: string[];
}

export interface CartState {
  restaurant: { id: string; name: string; is_open?: boolean } | null;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  estimated_eta_minutes: number | null;
}

export interface OrderState {
  id: string;
  status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  total: number;
  restaurant_name?: string;
  estimated_eta_minutes?: number;
}

export interface ToolTrace {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  status: "running" | "done" | "error";
}

export interface DishRecommendation {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  name: string;
  price: number;
  veg_type: string;
  spice_level: number;
  rating: number;
  eta_minutes?: number;
  allergens: string[];
}

export interface GroundedDishSource {
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  city: string;
  cuisine: string;
  price: number;
  veg_type: string;
  allergens: string[];
  dish_rating: number;
  restaurant_rating: number;
  estimated_eta_minutes: number;
  distance_km: number | null;
  similarity: number;
  explanation: string;
}

export interface ChatRetrieval {
  mode: "keyword" | "not_applicable";
  reason?: string;
  sources: GroundedDishSource[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools?: ToolTrace[];
  retrieval?: ChatRetrieval;
}

export const EMPTY_CART: CartState = {
  restaurant: null,
  items: [],
  subtotal: 0,
  delivery_fee: 0,
  taxes: 0,
  total: 0,
  estimated_eta_minutes: null,
};
