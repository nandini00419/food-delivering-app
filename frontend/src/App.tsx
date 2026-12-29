import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BadgeIndianRupee,
  Bot,
  Check,
  ChefHat,
  CircleUserRound,
  Leaf,
  LoaderCircle,
  MapPin,
  Plus,
  Send,
  Sparkles,
  Star,
  UtensilsCrossed,
} from "lucide-react";
import { api, EMPTY_CART, normalizeCart, normalizeOrder, sessionUserFrom } from "./api";
import { AuthProfileModal } from "./components/AuthProfileModal";
import { CartSidebar } from "./components/CartSidebar";
import { ToolTraceCard } from "./components/ToolTraceCard";
import {
  CartState,
  ChatRetrieval,
  ChatMessage,
  DishRecommendation,
  GroundedDishSource,
  OrderState,
  SessionUser,
  ToolTrace,
} from "./types";

const API_BASE_URL = import.meta.env.VITE_API_URL || "";

const QUICK_PROMPTS = [
  "Find top-rated veg biryani under ₹300",
  "Build a high-protein dinner under ₹450",
  "Show my cart",
  "Preview my order",
];

const WORKSPACE_PROMPTS = [
  { icon: ChefHat, label: "Find my next favorite", prompt: "Find me a popular dish to try tonight" },
  { icon: Leaf, label: "Something plant-based", prompt: "Find me a delicious vegetarian meal" },
  { icon: BadgeIndianRupee, label: "Keep it under ₹300", prompt: "Find top-rated food under ₹300" },
];

const WELCOME_HIGHLIGHTS = [
  { icon: UtensilsCrossed, title: "Find your craving", detail: "Explore local menus and popular dishes." },
  { icon: BadgeIndianRupee, title: "Stay on budget", detail: "Get thoughtful picks within your price range." },
  { icon: Leaf, title: "Eat your way", detail: "Keep your diet and allergens in mind." },
];

const ORDER_STEPS: OrderState["status"][] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

function readSseFrames(buffer: string) {
  const frames = buffer.split("\n\n");
  return { rest: frames.pop() || "", frames };
}

function readableChatError(rawMessage: string): string {
  let message = rawMessage.trim();

  for (let depth = 0; depth < 3; depth += 1) {
    try {
      const parsed: unknown = JSON.parse(message);
      if (typeof parsed !== "object" || parsed === null) break;

      const body = parsed as {
        error?: { message?: unknown } | string;
        message?: unknown;
      };
      const nested =
        typeof body.error === "object" && body.error !== null
          ? body.error.message
          : typeof body.error === "string"
            ? body.error
            : body.message;

      if (typeof nested !== "string" || !nested.trim() || nested.trim() === message) break;
      message = nested.trim();
    } catch {
      break;
    }
  }

  const readable = message.replace(/\\n/g, " ").replace(/\s+/g, " ").trim();
  if (/model .*(?:not found|no longer available|unavailable)/i.test(readable)) {
    return "Genie's Groq model is unavailable. Check GROQ_MODEL in .env, restart the API server, and try again.";
  }
  if (readable.startsWith('{"error"') || readable.startsWith('{"code"')) {
    return "Genie couldn't finish that request. Please try again; if it continues, check the API server logs.";
  }
  return readable || "Genie couldn't finish that request. Please try again.";
}

function recordFrom(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function groundSourcesFrom(value: unknown): GroundedDishSource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const source = recordFrom(item);
    if (
      !source ||
      typeof source.dish_id !== "string" ||
      typeof source.dish_name !== "string" ||
      typeof source.restaurant_id !== "string" ||
      typeof source.restaurant_name !== "string" ||
      typeof source.city !== "string" ||
      typeof source.cuisine !== "string" ||
      typeof source.price !== "number" ||
      typeof source.veg_type !== "string" ||
      typeof source.dish_rating !== "number" ||
      typeof source.restaurant_rating !== "number" ||
      typeof source.estimated_eta_minutes !== "number" ||
      typeof source.similarity !== "number" ||
      typeof source.explanation !== "string" ||
      !Array.isArray(source.allergens) ||
      !(source.distance_km === null || typeof source.distance_km === "number")
    ) {
      return [];
    }

    return [{
      dish_id: source.dish_id,
      dish_name: source.dish_name,
      restaurant_id: source.restaurant_id,
      restaurant_name: source.restaurant_name,
      city: source.city,
      cuisine: source.cuisine,
      price: source.price,
      veg_type: source.veg_type,
      allergens: source.allergens.filter((allergen): allergen is string => typeof allergen === "string"),
      dish_rating: source.dish_rating,
      restaurant_rating: source.restaurant_rating,
      estimated_eta_minutes: source.estimated_eta_minutes,
      distance_km: source.distance_km,
      similarity: source.similarity,
      explanation: source.explanation,
    }];
  });
}

function recommendationsFromTools(tools: ToolTrace[] = []): DishRecommendation[] {
  const recommendations = new Map<string, DishRecommendation>();

  for (const tool of tools) {
    if (tool.name !== "get_menu" || tool.status !== "done") continue;
    const result = recordFrom(tool.result);
    const restaurant = recordFrom(result?.restaurant);
    if (!restaurant || !Array.isArray(result?.dishes) || restaurant.is_open === false) continue;

    for (const value of result.dishes) {
      const dish = recordFrom(value);
      if (
        !dish ||
        dish.safe_for_profile !== true ||
        typeof dish.id !== "string" ||
        typeof dish.restaurant_id !== "string" ||
        typeof dish.name !== "string" ||
        typeof dish.price !== "number" ||
        !Number.isFinite(dish.price)
      ) {
        continue;
      }

      recommendations.set(dish.id, {
        id: dish.id,
        restaurant_id: dish.restaurant_id,
        restaurant_name: typeof restaurant.name === "string" ? restaurant.name : "Restaurant",
        name: dish.name,
        price: dish.price,
        veg_type: typeof dish.veg_type === "string" ? dish.veg_type : "dish",
        spice_level: typeof dish.spice_level === "number" ? dish.spice_level : 0,
        rating: typeof dish.rating === "number" ? dish.rating : 0,
        eta_minutes:
          typeof dish.estimated_eta_minutes === "number"
            ? dish.estimated_eta_minutes
            : undefined,
        allergens: Array.isArray(dish.allergens)
          ? dish.allergens.filter((allergen): allergen is string => typeof allergen === "string")
          : [],
      });
    }
  }

  return [...recommendations.values()].slice(0, 4);
}

function assistantTextForCards(text: string, dishes: DishRecommendation[]): string {
  if (dishes.length === 0) return text;
  const names = dishes.map((dish) => dish.name.toLowerCase());
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const plainLine = line.replace(/[*`]/g, "").toLowerCase();
      const isDishLine = /^\s*[-*]\s+/.test(line) && names.some((name) => plainLine.includes(name));
      const isDishDetailLine =
        /^\s*[-*]\s+/.test(line) && /\b(price|spice level|rating|eta)\b/i.test(plainLine);
      return !isDishLine && !isDishDetailLine;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function inlineMarkdown(text: string): React.ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={index} className="font-bold text-slate-900">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={index} className="rounded bg-slate-100 px-1 py-0.5 text-[0.9em] text-slate-700">{part.slice(1, -1)}</code>;
    }
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

function renderAssistantText(text: string): React.ReactNode {
  return text
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean)
    .map((block, blockIndex) => {
      const lines = block.split(/\r?\n/).filter((line) => line.trim());
      const bulletLines = lines.map((line) => line.match(/^\s*[-*•]\s+(.+)$/));

      if (bulletLines.length > 0 && bulletLines.every(Boolean)) {
        return (
          <ul key={blockIndex} className="my-2 list-disc space-y-1 pl-5 marker:text-[#7552d5]">
            {bulletLines.map((match, lineIndex) => (
              <li key={lineIndex}>{inlineMarkdown(match?.[1] ?? "")}</li>
            ))}
          </ul>
        );
      }

      if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0])) {
        return (
          <h3 key={blockIndex} className="my-2 text-sm font-extrabold text-slate-900">
            {inlineMarkdown(lines[0].replace(/^#{1,3}\s+/, ""))}
          </h3>
        );
      }

      return (
        <p key={blockIndex} className="my-2 leading-6">
          {lines.map((line, lineIndex) => (
            <React.Fragment key={lineIndex}>
              {lineIndex > 0 && <br />}
              {inlineMarkdown(line)}
            </React.Fragment>
          ))}
        </p>
      );
    });
}

export function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem("genie_token"));
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authOpen, setAuthOpen] = useState<boolean>(!localStorage.getItem("genie_token"));
  const [sessionId, setSessionId] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Hi! I am Twiggy Genie. Tell me what you are craving, your budget, or dietary needs, and I will build your cart.",
    },
  ]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [addingRecommendations, setAddingRecommendations] = useState<Record<string, boolean>>({});
  const [addedRecommendations, setAddedRecommendations] = useState<Record<string, number>>({});

  const [cart, setCart] = useState<CartState>(EMPTY_CART);
  const [cartError, setCartError] = useState<string | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderState | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    api<{ user: Parameters<typeof sessionUserFrom>[0]["user"]; profile: Parameters<typeof sessionUserFrom>[0]["profile"] }>(
      "/api/auth/me",
      {},
      token
    )
      .then((data) => {
        if (cancelled) return;
        setUser(sessionUserFrom(data));
        setAuthOpen(false);
      })
      .catch(() => {
        if (cancelled) return;
        localStorage.removeItem("genie_token");
        setToken(null);
        setUser(null);
        setAuthOpen(true);
      });

    api<{ cart: unknown }>("/api/cart", {}, token)
      .then((data) => {
        if (!cancelled) setCart(normalizeCart(data.cart));
      })
      .catch(() => {
        if (!cancelled) setCart(EMPTY_CART);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleAuthSuccess = (nextUser: SessionUser, nextToken: string) => {
    setUser(nextUser);
    setToken(nextToken);
    localStorage.setItem("genie_token", nextToken);
    setAuthOpen(false);
  };

  const handleNewChat = () => {
    if (streaming) return;
    setMessages([
      {
        id: "welcome",
        role: "assistant",
        text: "Hi! I am Twiggy Genie. Tell me what you are craving, your budget, or dietary needs, and I will build your cart.",
      },
    ]);
    setSessionId(null);
    setInput("");
  };

  const applyOrders = (orders: unknown) => {
    if (!Array.isArray(orders) || orders.length === 0) return;
    const mapped = orders.map(normalizeOrder).filter((order): order is OrderState => Boolean(order));
    const live = mapped.find((order) => order.status !== "DELIVERED" && order.status !== "CANCELLED");
    setActiveOrder(live || mapped[0] || null);
  };

  const sendMessage = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || streaming) return;
    if (!token) {
      setAuthOpen(true);
      return;
    }

    const userMsg: ChatMessage = { id: crypto.randomUUID(), role: "user", text: trimmed };
    const assistantId = crypto.randomUUID();

    setMessages((prev) => [...prev, userMsg, { id: assistantId, role: "assistant", text: "", tools: [] }]);
    setInput("");
    setStreaming(true);

    try {
     const res = await fetch(`${API_BASE_URL}/api/chat`, {

        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          message: trimmed,
          ...(sessionId ? { session_id: sessionId } : {}),
        }),
      });

      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        const error = data.error;
        throw new Error(
          typeof error === "string" ? error : error?.message || "Chat request failed."
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const handleEvent = (event: string, payload: Record<string, unknown>) => {
        if (event === "session" && typeof payload.session_id === "string") {
          setSessionId(payload.session_id);
          return;
        }

        if (event === "retrieval") {
          const mode = payload.mode === "keyword" ? "keyword" : "not_applicable";
          const retrieval: ChatRetrieval = {
            mode,
            reason: typeof payload.reason === "string" ? payload.reason : undefined,
            sources: groundSourcesFrom(payload.sources),
          };
          setMessages((prev) =>
            prev.map((message) =>
              message.id === assistantId ? { ...message, retrieval } : message
            )
          );
          return;
        }

        if (event === "tool_call") {
          const tool: ToolTrace = {
            id: String(payload.id || crypto.randomUUID()),
            name: String(payload.name || "tool"),
            args: (payload.args as Record<string, unknown>) || {},
            status: "running",
          };
          setMessages((prev) =>
            prev.map((message) =>
              message.id === assistantId ? { ...message, tools: [...(message.tools || []), tool] } : message
            )
          );
          return;
        }

        if (event === "tool_result") {
          setMessages((prev) =>
            prev.map((message) =>
              message.id === assistantId
                ? {
                    ...message,
                    tools: (message.tools || []).map((tool) =>
                      tool.id === payload.id || (tool.name === payload.name && tool.status === "running")
                        ? {
                            ...tool,
                            result: payload.result,
                            status: payload.is_error ? "error" : "done",
                          }
                        : tool
                    ),
                  }
                : message
            )
          );
          return;
        }

        if (event === "token") {
          const chunk = String(payload.text || "");
          setMessages((prev) =>
            prev.map((message) =>
              message.id === assistantId ? { ...message, text: message.text + chunk } : message
            )
          );
          return;
        }

        if (event === "state" || event === "done") {
          if (payload.cart) setCart(normalizeCart(payload.cart));
          if (payload.active_orders) applyOrders(payload.active_orders);
        }

        if (event === "error") {
          const message = readableChatError(
            String(payload.message || "Genie could not finish that request.")
          );
          setMessages((prev) =>
            prev.map((item) =>
              item.id === assistantId
                ? { ...item, text: item.text ? `${item.text}\n\n${message}` : message }
                : item
            )
          );
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = readSseFrames(buffer);
        buffer = parsed.rest;

        for (const frame of parsed.frames) {
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          try {
            handleEvent(eventName, JSON.parse(dataLines.join("\n")));
          } catch {
            // Ignore a partial frame.
          }
        }
      }
    } catch (err) {
      const message = readableChatError(
        err instanceof Error ? err.message : "Chat request failed."
      );
      setMessages((prev) =>
        prev.map((item) => (item.id === assistantId ? { ...item, text: item.text || message } : item))
      );
    } finally {
      setStreaming(false);
    }
  };

  const handleManualCartUpdate = async (dishId: string, quantity: number) => {
    if (!token) return;
    try {
      const data =
        quantity <= 0
          ? await api<{ cart: unknown }>(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: "DELETE" }, token)
          : await api<{ cart: unknown }>(
              `/api/cart/items/${encodeURIComponent(dishId)}`,
              { method: "PATCH", body: JSON.stringify({ quantity }) },
              token
            );
      setCart(normalizeCart(data.cart));
      setCartError(null);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Could not update your cart.");
    }
  };

  const handleClearCart = async () => {
    if (!token) return;
    try {
      const data = await api<{ cart: unknown }>("/api/cart", { method: "DELETE" }, token);
      setCart(normalizeCart(data.cart));
      setCartError(null);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Could not clear your cart.");
    }
  };

  const handleAddRecommendation = async (
    messageId: string,
    dish: DishRecommendation
  ) => {
    if (!token) {
      setAuthOpen(true);
      return;
    }

    const key = `${messageId}:${dish.id}`;
    setAddingRecommendations((current) => ({ ...current, [key]: true }));
    try {
      const data = await api<{ cart: unknown }>(
        "/api/cart/items",
        {
          method: "POST",
          body: JSON.stringify({ dish_id: dish.id, quantity: 1 }),
        },
        token
      );
      setCart(normalizeCart(data.cart));
      setCartError(null);
      setAddedRecommendations((current) => ({
        ...current,
        [key]: (current[key] ?? 0) + 1,
      }));
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Could not add that dish to your basket.");
    } finally {
      setAddingRecommendations((current) => ({ ...current, [key]: false }));
    }
  };

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[#f7f7f5] text-slate-900">
      <header className="z-10 flex h-[68px] shrink-0 items-center justify-between border-b border-[#eae9e5] bg-white px-4 sm:px-7">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-[#7552d5] text-white shadow-sm shadow-violet-200">
            <UtensilsCrossed size={19} aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-base font-extrabold leading-tight tracking-tight">Twiggy Genie</h1>
            <p className="mt-0.5 text-[11px] font-medium text-slate-500">AI food companion</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden items-center gap-2 rounded-full border border-[#e9e5f4] bg-[#faf9fd] px-3 py-1.5 sm:flex">
            <span className={`h-2 w-2 rounded-full ${streaming ? "animate-pulse bg-amber-400" : "bg-emerald-500"}`} />
            <span className="text-[11px] font-semibold text-slate-600">{streaming ? "Genie is thinking" : "AI is ready"}</span>
          </div>
          <button
            onClick={() => setAuthOpen(true)}
            className="flex max-w-[62vw] items-center gap-2 rounded-xl border border-[#eae9e5] bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-[#f7f7f5] sm:max-w-none sm:px-3.5"
          >
            <CircleUserRound size={16} className="shrink-0 text-[#7552d5]" aria-hidden="true" />
            <span className="truncate">{user ? `${user.name} · ${user.city}` : "Sign in"}</span>
          </button>
        </div>
      </header>

      {activeOrder && (
        <div className="border-b border-emerald-200 bg-emerald-50/90 px-4 py-2.5 sm:px-6">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-emerald-900">
              Order {activeOrder.id} • ₹{activeOrder.total}
              {activeOrder.restaurant_name ? ` • ${activeOrder.restaurant_name}` : ""}
            </span>
            <div className="flex items-center gap-1.5">
              {ORDER_STEPS.map((step, idx) => {
                const activeIdx = ORDER_STEPS.indexOf(activeOrder.status);
                const done = activeIdx >= 0 && idx <= activeIdx;
                return (
                  <span
                    key={step}
                    className={`rounded-full px-2.5 py-0.5 font-semibold ${
                      done ? "bg-emerald-600 text-white" : "bg-emerald-100 text-emerald-700"
                    }`}
                  >
                    {step.replace(/_/g, " ")}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="hidden w-[248px] shrink-0 flex-col border-r border-[#eae9e5] bg-white px-4 py-5 xl:flex">
          <div className="mb-3 px-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Your workspace</div>
          <button
            type="button"
            onClick={handleNewChat}
            disabled={streaming}
            className="mb-7 flex items-center gap-2.5 rounded-xl bg-[#7552d5] px-3.5 py-3 text-left text-xs font-bold text-white shadow-sm shadow-violet-200 transition hover:bg-[#6541c5] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Plus size={16} aria-hidden="true" /> New conversation
          </button>

          <div className="mb-2 px-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Explore with Genie</div>
          <div className="space-y-1">
            {WORKSPACE_PROMPTS.map(({ icon: Icon, label, prompt }) => (
              <button
                key={label}
                type="button"
                disabled={streaming}
                onClick={() => sendMessage(prompt)}
                className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-semibold text-slate-600 transition hover:bg-[#f5f2fb] hover:text-[#6845c7] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Icon size={16} className="shrink-0 text-slate-400 transition group-hover:text-[#7552d5]" aria-hidden="true" />
                <span className="flex-1">{label}</span>
                <ArrowUpRight size={13} className="text-transparent transition group-hover:text-[#9b87d7]" aria-hidden="true" />
              </button>
            ))}
          </div>

          <div className="mt-auto rounded-2xl border border-[#ece7f6] bg-gradient-to-br from-[#f7f4ff] to-[#fff] p-4">
            <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-xl bg-white text-[#7552d5] shadow-sm">
              <Bot size={19} aria-hidden="true" />
            </div>
            <p className="text-xs font-bold text-slate-800">A little more you, in every pick.</p>
            <p className="mt-1.5 text-[11px] leading-5 text-slate-500">Genie can tailor ideas to your food preferences, allergies, and budget.</p>
            <button type="button" onClick={() => setAuthOpen(true)} className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-[#6845c7] hover:text-[#5131a6]">
              Personalize Genie <ArrowUpRight size={12} aria-hidden="true" />
            </button>
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="genie-scrollbar flex-1 overflow-y-auto bg-[#f7f7f5] px-4 py-5 sm:px-7 sm:py-7">
            <div className="mx-auto w-full max-w-4xl space-y-5">
              {messages.length === 1 && messages[0].id === "welcome" && (
                <section className="overflow-hidden rounded-[28px] border border-[#e9e5f4] bg-white shadow-[0_12px_42px_rgba(54,44,74,0.06)]">
                  <div className="relative overflow-hidden bg-[radial-gradient(ellipse_at_88%_18%,rgba(180,157,255,0.34),transparent_35%),linear-gradient(120deg,#f6f2ff_0%,#fbf9ff_52%,#fff_100%)] px-6 py-8 sm:px-9 sm:py-10">
                    <div className="absolute -right-8 -top-14 h-52 w-52 rounded-full border border-white/70 sm:right-8 sm:top-2">
                      <div className="absolute inset-5 rounded-full border border-white/70" />
                      <div className="absolute inset-11 flex items-center justify-center rounded-full bg-white/75 text-[#7552d5] shadow-[0_16px_50px_rgba(117,82,213,0.15)] backdrop-blur">
                        <Sparkles size={36} strokeWidth={1.5} aria-hidden="true" />
                      </div>
                    </div>
                    <div className="relative max-w-[610px]">
                    <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#e9e2f8] bg-white/80 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.15em] text-[#7552d5]">
                      <Sparkles size={13} aria-hidden="true" /> Your AI food companion
                    </div>
                    <h2 className="max-w-xl text-[30px] font-black leading-[1.14] tracking-[-0.04em] text-[#24212a] sm:text-[42px]">
                      Your next favorite meal starts with a thought.
                    </h2>
                    <p className="mt-3 max-w-lg text-sm leading-6 text-slate-600">
                      Tell Genie what you’re craving. It’ll explore local menus, understand your preferences, and help you build the perfect order.
                    </p>
                    <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] font-semibold text-slate-600">
                      <span className="inline-flex items-center gap-1.5"><MapPin size={14} className="text-[#7552d5]" aria-hidden="true" /> Local menus</span>
                      <span className="inline-flex items-center gap-1.5"><Leaf size={14} className="text-emerald-600" aria-hidden="true" /> Your preferences</span>
                      <span className="inline-flex items-center gap-1.5"><BadgeIndianRupee size={14} className="text-[#7552d5]" aria-hidden="true" /> Your budget</span>
                    </div>
                    </div>
                  </div>
                  <div className="grid gap-px border-t border-[#eeeaf5] bg-[#eeeaf5] sm:grid-cols-3">
                    {WELCOME_HIGHLIGHTS.map(({ icon: Icon, title, detail }) => (
                      <div key={title} className="flex gap-3 bg-white px-5 py-4 sm:px-6">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#f5f2fb] text-[#7552d5]">
                          <Icon size={18} aria-hidden="true" />
                        </span>
                        <div>
                          <h3 className="text-xs font-bold text-slate-800">{title}</h3>
                          <p className="mt-1 text-[11px] leading-4 text-slate-500">{detail}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

            {messages.filter((message) => message.id !== "welcome").map((msg) => {
              const recommendations =
                msg.role === "assistant" ? recommendationsFromTools(msg.tools) : [];
              const displayText =
                msg.role === "assistant"
                  ? assistantTextForCards(msg.text, recommendations)
                  : msg.text;

              return (
              <div key={msg.id} className={`flex items-end gap-2.5 sm:gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                {msg.role === "assistant" && (
                  <span className="mb-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#7552d5] text-white shadow-sm shadow-violet-200">
                    <Sparkles size={15} aria-hidden="true" />
                  </span>
                )}
                <div
                  className={`max-w-[88%] rounded-3xl px-4 py-3.5 text-sm leading-6 shadow-sm sm:max-w-[78%] sm:px-5 ${
                    msg.role === "user"
                      ? "rounded-br-lg bg-[#7552d5] text-white shadow-violet-200/70"
                      : "rounded-bl-lg border border-[#eeece8] bg-white text-slate-700 shadow-slate-200/60"
                  }`}
                >
                  <div className={`mb-1.5 text-[10px] font-bold uppercase tracking-[0.14em] ${msg.role === "user" ? "text-violet-100" : "text-[#7552d5]"}`}>
                    {msg.role === "user" ? "You" : "Twiggy Genie"}
                  </div>
                  {msg.tools && msg.tools.length > 0 && (
                    <div className="mb-2">
                      {msg.tools.map((tool) => (
                        <ToolTraceCard key={tool.id} tool={tool} />
                      ))}
                    </div>
                  )}
                  <div className="leading-relaxed">
                    {displayText && msg.role === "assistant"
                      ? renderAssistantText(displayText)
                      : displayText}
                    {!displayText && streaming && msg.role === "assistant" ? (
                      <span className="inline-flex items-center gap-2 text-slate-500">
                        <span className="flex gap-1" aria-hidden="true">
                          <i className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#9a80e5] [animation-delay:-0.2s]" />
                          <i className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#9a80e5] [animation-delay:-0.1s]" />
                          <i className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#9a80e5]" />
                        </span>
                        Finding something delicious…
                      </span>
                    ) : null}
                    {recommendations.length > 0 && (
                      <section className="mt-4 border-t border-[#eeeaf5] pt-4">
                        <div className="mb-3 flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-xs font-extrabold text-slate-800">A few picks for you</h3>
                            <p className="mt-0.5 text-[10px] text-slate-500">Choose one to add it straight to your basket.</p>
                          </div>
                          <span className="rounded-full bg-emerald-50 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-emerald-700">
                            Matches your preferences
                          </span>
                        </div>
                        <div className="grid gap-2 sm:grid-cols-2">
                          {recommendations.map((dish) => {
                            const key = `${msg.id}:${dish.id}`;
                            const isAdding = Boolean(addingRecommendations[key]);
                            const addedCount = addedRecommendations[key] ?? 0;

                            return (
                              <article key={dish.id} className="rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-[#faf8fe] p-3.5 shadow-sm">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <h4 className="font-bold leading-5 text-slate-900">{dish.name}</h4>
                                    <p className="mt-1 truncate text-[11px] text-slate-500">{dish.restaurant_name}</p>
                                  </div>
                                  <span className="shrink-0 rounded-lg bg-[#f1edfa] px-2 py-1 text-xs font-extrabold text-[#6845c7]">
                                    ₹{dish.price}
                                  </span>
                                </div>
                                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-medium text-slate-500">
                                  <span className="inline-flex items-center gap-1">
                                    <Leaf size={12} className="text-emerald-600" aria-hidden="true" />
                                    {dish.veg_type}
                                  </span>
                                  <span>Spice {dish.spice_level}/5</span>
                                  {dish.rating > 0 && (
                                    <span className="inline-flex items-center gap-1">
                                      <Star size={11} className="fill-amber-400 text-amber-400" aria-hidden="true" />
                                      {dish.rating.toFixed(1)}
                                    </span>
                                  )}
                                  {dish.eta_minutes !== undefined && <span>{dish.eta_minutes} min</span>}
                                </div>
                                {dish.allergens.length > 0 && (
                                  <p className="mt-2 text-[10px] text-slate-400">
                                    Contains: {dish.allergens.join(", ")}
                                  </p>
                                )}
                                <div className="mt-3 flex items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={isAdding}
                                    onClick={() => handleAddRecommendation(msg.id, dish)}
                                    aria-label={`${addedCount ? "Add another" : "Add"} ${dish.name} to basket`}
                                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#7552d5] px-3 py-2 text-xs font-bold text-white transition hover:bg-[#6541c5] disabled:cursor-wait disabled:opacity-60"
                                  >
                                    {isAdding ? (
                                      <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                                    ) : addedCount > 0 ? (
                                      <Plus size={14} aria-hidden="true" />
                                    ) : (
                                      <Plus size={14} aria-hidden="true" />
                                    )}
                                    {isAdding ? "Adding…" : addedCount > 0 ? "Add another" : "Add to basket"}
                                  </button>
                                  {addedCount > 0 && (
                                    <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold text-emerald-700">
                                      <Check size={13} aria-hidden="true" />
                                      Added{addedCount > 1 ? ` ×${addedCount}` : ""}
                                    </span>
                                  )}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </section>
                    )}
                    {msg.retrieval && msg.retrieval.mode !== "not_applicable" && (
                      <section className="mt-4 border-t border-[#eeeaf5] pt-3">
                        <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.12em] text-[#7552d5]">
                          <Sparkles size={12} aria-hidden="true" />
                          Catalog matches
                        </div>
                        {msg.retrieval.sources.length > 0 ? (
                          <ul className="space-y-2">
                            {msg.retrieval.sources.map((source) => (
                              <li key={source.dish_id} className="rounded-xl border border-[#eeeaf5] bg-[#fbfaff] px-3 py-2.5">
                                <div className="flex items-start justify-between gap-3">
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold text-slate-800">
                                      {source.dish_name} <span className="font-medium text-slate-400">[{source.dish_id}]</span>
                                    </p>
                                    <p className="mt-0.5 truncate text-[10px] text-slate-500">
                                      {source.restaurant_name} · {source.cuisine}
                                    </p>
                                  </div>
                                  <span className="shrink-0 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-[#6845c7]">
                                    ₹{source.price}
                                  </span>
                                </div>
                                <p className="mt-1.5 text-[10px] leading-4 text-slate-500">{source.explanation}</p>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[11px] text-slate-500">No matching catalog items were retrieved for this request.</p>
                        )}
                      </section>
                    )}
                  </div>
                </div>
                {msg.role === "user" && (
                  <span className="mb-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[11px] font-bold text-slate-600">
                    {user?.name.charAt(0).toUpperCase() || "Y"}
                  </span>
                )}
              </div>
              );
            })}
              <div ref={bottomRef} />
            </div>
          </div>

          <div className="border-t border-[#eae9e5] bg-white px-3 py-3 sm:px-6 sm:py-4">
          <div className="mx-auto max-w-4xl">
            <div className="mb-2.5 flex flex-wrap gap-2">
              {QUICK_PROMPTS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={streaming}
                  onClick={() => sendMessage(chip)}
                  className="rounded-full border border-[#eae6f2] bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600 transition hover:border-[#d3c8ec] hover:bg-[#f7f4fc] hover:text-[#6845c7] disabled:cursor-not-allowed disabled:opacity-50 sm:text-xs"
                >
                  {chip}
                </button>
              ))}
            </div>

            <form
              onSubmit={(event) => {
                event.preventDefault();
                sendMessage(input);
              }}
              className="flex gap-2 rounded-2xl border border-[#e4e1dc] bg-white p-1.5 shadow-[0_4px_18px_rgba(43,38,53,0.06)] transition focus-within:border-[#b8a6e2] focus-within:ring-4 focus-within:ring-[#7552d5]/10"
            >
              <input
                type="text"
                aria-label="Ask Twiggy Genie"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Ask Genie to find a meal, refine your cart, or check out..."
                className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-slate-800 outline-none placeholder:text-slate-400 sm:px-4"
              />
              <button
                type="submit"
                disabled={streaming || !input.trim()}
                className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-[#7552d5] px-4 py-2.5 text-sm font-bold text-white shadow-sm shadow-violet-200 transition hover:bg-[#6541c5] disabled:cursor-not-allowed disabled:opacity-50 sm:px-5"
              >
                {streaming ? "Finding…" : <><span className="hidden sm:inline">Send</span><Send size={16} aria-hidden="true" /></>}
              </button>
            </form>
            <p className="mt-2 text-center text-[10px] text-slate-400">
              Genie considers your saved diet, allergens, location, and budget.
            </p>
            </div>
          </div>
        </main>

        <CartSidebar
          cart={cart}
          error={cartError}
          onUpdateQty={handleManualCartUpdate}
          onClearCart={handleClearCart}
          onPromptCheckout={() => sendMessage("Preview my order")}
        />
        </div>
      </div>

      <AuthProfileModal
        isOpen={authOpen}
        user={user}
        token={token}
        onClose={() => setAuthOpen(false)}
        onAuthSuccess={handleAuthSuccess}
      />
    </div>
  );
}

export default App;
