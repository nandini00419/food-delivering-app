import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as sqliteVec from "sqlite-vec";
import { config } from "./config.js";
import { closeDb, getDb } from "./db/index.js";
import { migrateDatabase } from "./db/migrations.js";
import { SCHEMA_SQL } from "./db/schema.js";
import { ensureCatalogSeeded } from "./db/seed.js";
import { runGenieChatTurn } from "./agent/genieAgent.js";
import { getOrderMutationConfirmationError } from "./agent/orderConfirmation.js";
import { mapGroqError } from "./agent/groqErrors.js";
import Groq from "groq-sdk";
import { createTwiggyMcpServer } from "./mcp/mcpServer.js";
import { createEvalUserAndToken } from "./services/authService.js";
import { createChatSession, type ChatMessageDTO } from "./services/chatStore.js";
import {
  getCatalogMeta,
  searchDishes,
  searchRestaurants,
} from "./services/catalogService.js";
import { addToCart, viewCart } from "./services/cartService.js";
import { cancelOrder, placeOrder, previewOrder } from "./services/orderService.js";
import {
  searchCatalogDishes,
} from "./services/catalogSearchService.js";
import { retrieveFoodEvidence } from "./rag/retrieval.js";
import { resolveAuthFromToken } from "./utils/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

let tempDir: string;

before(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-baseline-"));
  config.dbPath = path.join(tempDir, "service.db");
  config.orderStageSeconds = 3600;
  getDb();
  ensureCatalogSeeded();
});

after(() => {
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function createTestUser() {
  const created = createEvalUserAndToken({
    diet: "veg",
    city: "Bengaluru",
    allergens: [],
  });
  return resolveAuthFromToken(created.token);
}

test("migrates a fresh database", () => {
  const migrationDb = new DatabaseSync(path.join(tempDir, "fresh.db"), {
    allowExtension: true,
  });
  try {
    migrationDb.exec("PRAGMA foreign_keys = ON;");
    sqliteVec.load(migrationDb);
    migrationDb.enableLoadExtension(false);
    migrateDatabase(migrationDb);

    const migration = migrationDb
      .prepare("SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1")
      .get() as { version: number; name: string } | undefined;
    const tables = migrationDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'")
      .get() as { name: string } | undefined;

    assert.equal(migration?.version, 3);
    assert.equal(migration?.name, "remove_legacy_dish_vectors");
    assert.equal(tables?.name, "orders");
    const vectorTables = migrationDb
      .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name IN ('dish_embedding_vectors', 'dish_embedding_manifest')")
      .get() as { count: number };
    assert.equal(vectorTables.count, 0);
  } finally {
    migrationDb.close();
  }
});

test("adopts an existing unversioned database without losing catalog data", () => {
  const migrationDb = new DatabaseSync(path.join(tempDir, "legacy.db"), {
    allowExtension: true,
  });
  try {
    migrationDb.exec("PRAGMA foreign_keys = ON;");
    sqliteVec.load(migrationDb);
    migrationDb.enableLoadExtension(false);
    migrationDb.exec(SCHEMA_SQL);
    migrationDb.prepare(`
      INSERT INTO restaurants (
        id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("LEGACY1", "Legacy Kitchen", "Bengaluru", "Indian", "", 12.97, 77.59, 4.2, "00:00-23:59", 1, 1);

    migrateDatabase(migrationDb);

    const restaurant = migrationDb
      .prepare("SELECT name FROM restaurants WHERE id = ?")
      .get("LEGACY1") as { name: string } | undefined;
    const migration = migrationDb
      .prepare("SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1")
      .get() as { version: number; name: string } | undefined;

    assert.equal(restaurant?.name, "Legacy Kitchen");
    assert.equal(migration?.version, 3);
    assert.equal(migration?.name, "remove_legacy_dish_vectors");
  } finally {
    migrationDb.close();
  }
});

test("local catalog retrieval filters results by the authenticated diet profile", () => {
  const auth = createTestUser();
  const safeDish = searchDishes({
    city: auth.profile.city,
    diet: auth.profile.diet,
    exclude_allergens: auth.profile.allergens,
    open_only: true,
    limit: 1,
  })[0];
  assert.ok(safeDish);
  const sources = searchCatalogDishes({
    query: safeDish.name,
    profile: auth.profile,
    limit: 5,
  });
  assert.ok(sources.some((source) => source.dish_id === safeDish.id));
  assert.ok(sources.every((source) => source.veg_type !== "nonveg"));
});

test("uses local catalog text search without an embedding service", async () => {
  const auth = createTestUser();
  const safeDish = searchDishes({
    city: auth.profile.city,
    diet: auth.profile.diet,
    exclude_allergens: auth.profile.allergens,
    open_only: true,
    limit: 1,
  })[0];
  assert.ok(safeDish);

  const retrieval = await retrieveFoodEvidence({
    query: safeDish.name,
    profile: auth.profile,
  });

  assert.equal(retrieval.mode, "keyword");
  assert.ok(retrieval.sources.some((source) => source.dish_id === safeDish.id));
});

test("retrieves catalog dishes from a natural-language request and applies its price limit", async () => {
  const auth = createTestUser();
  const profile = { ...auth.profile, budget: null };
  const retrieval = await retrieveFoodEvidence({
    query: "Find top-rated veg idli under ₹300",
    profile,
  });

  assert.ok(retrieval.sources.length > 0);
  assert.ok(retrieval.sources.every((dish) => dish.price <= 300));
  assert.ok(
    retrieval.sources.every((dish) =>
      `${dish.dish_name} ${dish.cuisine}`.toLowerCase().includes("idli")
    )
  );
  assert.ok(retrieval.sources.every((dish) => dish.veg_type === "veg"));
});

test("does not invent dishes absent from the user's city catalog", async () => {
  const auth = createTestUser();
  const retrieval = await retrieveFoodEvidence({
    query: "Recommend vegetarian biryani",
    profile: auth.profile,
  });

  assert.equal(retrieval.sources.length, 0);
});

test("returns ranked, profile-safe catalog results for a broad popular-dish request", async () => {
  const auth = createTestUser();
  const profile = { ...auth.profile, allergens: ["tree_nut"] };
  const retrieval = await retrieveFoodEvidence({
    query: "Find me a popular dish to try tonight",
    profile,
  });

  assert.ok(retrieval.sources.length > 0);
  for (const source of retrieval.sources) {
    const [dish] = searchDishes({
      dish_ids: [source.dish_id],
      city: profile.city,
      diet: profile.diet,
      exclude_allergens: profile.allergens,
      open_only: true,
    });
    assert.ok(dish, `${source.dish_id} must be a safe dish from the local catalog`);
    assert.ok(!source.allergens.includes("tree_nut"));
  }
});

test("maps Groq HTTP failures to safe actionable errors", () => {
  const cases = [
    [new Groq.AuthenticationError(401, {}, "sensitive request detail", new Headers()), "GROQ_AUTHENTICATION_FAILED", 502],
    [new Groq.NotFoundError(404, {}, "sensitive request detail", new Headers()), "GROQ_MODEL_NOT_FOUND", 502],
    [new Groq.RateLimitError(429, {}, "sensitive request detail", new Headers()), "GROQ_RATE_LIMITED", 429],
    [new Groq.InternalServerError(503, {}, "sensitive request detail", new Headers()), "GROQ_SERVICE_ERROR", 503],
  ] as const;

  for (const [cause, code, status] of cases) {
    const mapped = mapGroqError(cause);
    assert.equal(mapped.code, code);
    assert.equal(mapped.status, status);
    assert.doesNotMatch(mapped.message, /sensitive request detail/);
  }
});

test("requires a later explicit confirmation for order placement and cancellation", () => {
  const readyPreviewHistory: ChatMessageDTO[] = [{
    id: 1,
    session_id: "chat_test",
    role: "assistant",
    text: "Here is your order summary. Reply yes to place it.",
    tool_calls: [{
      id: "preview",
      name: "preview_order",
      args: {},
      result: { preview: { stage: "READY" } },
      is_error: false,
      duration_ms: 1,
    }],
    created_at: new Date().toISOString(),
  }];
  const cancelPromptHistory: ChatMessageDTO[] = [{
    id: 2,
    session_id: "chat_test",
    role: "assistant",
    text: "Reply yes to confirm cancellation of order ORD-TEST.",
    tool_calls: [],
    created_at: new Date().toISOString(),
  }];

  assert.equal(
    getOrderMutationConfirmationError("place_order", {}, "yes, place the order", readyPreviewHistory),
    null
  );
  assert.equal(
    getOrderMutationConfirmationError("place_order", {}, "place the order", readyPreviewHistory)
      ?.code,
    "USER_CONFIRMATION_REQUIRED"
  );
  assert.equal(
    getOrderMutationConfirmationError(
      "cancel_order",
      { order_id: "ORD-TEST" },
      "yes, cancel it",
      cancelPromptHistory
    ),
    null
  );
  assert.equal(
    getOrderMutationConfirmationError(
      "cancel_order",
      { order_id: "ORD-TEST" },
      "cancel it",
      cancelPromptHistory
    )?.code,
    "USER_CONFIRMATION_REQUIRED"
  );
});

test("keeps chat useful without Groq and performs no order mutations", async () => {
  const auth = createTestUser();
  const session = createChatSession(auth.user.id, "Find food");
  const previousApiKey = config.groqApiKey;
  config.groqApiKey = "";
  let streamedText = "";
  let toolCalls = 0;
  let retrievalMode = "";

  try {
    const result = await runGenieChatTurn(auth, session.id, [], "Find veg biryani", {
      onToolCall: () => { toolCalls += 1; },
      onToolResult: () => undefined,
      onToken: (text) => { streamedText += text; },
      onState: () => undefined,
      onRetrieval: (retrieval) => { retrievalMode = retrieval.mode; },
    });

    assert.match(result.assistantText, /GROQ_API_KEY is not configured/);
    assert.equal(streamedText, result.assistantText);
    assert.equal(retrievalMode, "keyword");
    assert.equal(toolCalls, 0);
    assert.equal(result.cart.items.length, 0);
  } finally {
    config.groqApiKey = previousApiKey;
  }
});

test("streams a complete Groq-to-MCP chat turn using a mocked Groq response", async () => {
  const auth = createTestUser();
  const session = createChatSession(auth.user.id, "Find restaurants in Bengaluru");
  const previousApiKey = config.groqApiKey;
  const previousFetch = globalThis.fetch;
  const requests: Array<{ messages: Array<{ role: string; content?: string }> }> = [];
  let streamedText = "";

  const mockFetch: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as {
      messages: Array<{ role: string; content?: string }>;
    };
    requests.push(request);
    const delta =
      requests.length === 1
        ? {
            tool_calls: [{
              index: 0,
              id: "call_search_restaurants",
              type: "function",
              function: {
                name: "search_restaurants",
                arguments: JSON.stringify({ city: auth.profile.city }),
              },
            }],
          }
        : { content: "I found restaurants in Bengaluru." };
    const finishReason = requests.length === 1 ? "tool_calls" : "stop";
    const chunk = {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "openai/gpt-oss-20b",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    };

    return new Response(
      `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } }
    );
  };

  config.groqApiKey = "unit-test-token";
  globalThis.fetch = mockFetch;
  try {
    const result = await runGenieChatTurn(auth, session.id, [], "Find restaurants in Bengaluru", {
      onToolCall: () => undefined,
      onToolResult: () => undefined,
      onToken: (text) => { streamedText += text; },
      onState: () => undefined,
      onRetrieval: () => undefined,
    });

    assert.equal(result.assistantText, "I found restaurants in Bengaluru.");
    assert.equal(streamedText, result.assistantText);
    assert.equal(result.toolCalls.some((tool) => tool.name === "search_restaurants"), true);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].messages[0].role, "system");
    assert.ok(requests[1].messages.some((message) => message.role === "tool"));
  } finally {
    config.groqApiKey = previousApiKey;
    globalThis.fetch = previousFetch;
  }
});

test("rejects a database schema newer than the running server", () => {
  const migrationDb = new DatabaseSync(path.join(tempDir, "future.db"));
  try {
    migrationDb.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations VALUES (99, 'future', '2026-01-01T00:00:00.000Z');
    `);

    assert.throws(() => migrateDatabase(migrationDb), /newer than this server supports/);
  } finally {
    migrationDb.close();
  }
});

test("authenticates eval users and returns catalog search results", () => {
  const auth = createTestUser();
  const meta = getCatalogMeta();
  const restaurants = searchRestaurants({ city: auth.profile.city, open_only: true, limit: 5 });
  const dishes = searchDishes({
    city: auth.profile.city,
    diet: auth.profile.diet,
    exclude_allergens: auth.profile.allergens,
    open_only: true,
    limit: 10,
  });

  assert.equal(auth.user.id.startsWith("eval_"), true);
  assert.ok(meta.counts.restaurants > 0);
  assert.ok(restaurants.length > 0);
  assert.ok(dishes.length > 0);
  assert.ok(dishes.every((dish) => dish.veg_type === "veg"));
});

test("previews, places, tracks, and cancels an owned order", () => {
  const auth = createTestUser();
  const dish = searchDishes({
    city: auth.profile.city,
    diet: auth.profile.diet,
    exclude_allergens: auth.profile.allergens,
    open_only: true,
    limit: 1,
  })[0];
  assert.ok(dish, "expected at least one safe, open dish in the seeded catalog");

  const cart = addToCart(auth.user.id, auth.profile, { dish_id: dish.id, quantity: 1 });
  assert.equal(cart.items.length, 1);
  assert.equal(viewCart(auth.user.id, auth.profile).items[0].dish_id, dish.id);

  const preview = previewOrder(auth.user.id, auth.profile);
  assert.equal(preview.stage, "READY");
  const order = placeOrder(auth.user.id, auth.profile, preview.confirmation_id);
  assert.equal(order.status, "PLACED");

  const cancelled = cancelOrder(auth.user.id, order.id, "Baseline integration test");
  assert.equal(cancelled.status, "CANCELLED");
});

test("exposes the existing authenticated MCP tool contract", async () => {
  const server = createTwiggyMcpServer(createTestUser());
  const client = new Client({ name: "twiggy-baseline-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();

    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]
    );

    const result = await client.callTool({ name: "view_cart", arguments: {} });
    assert.equal(result.isError, undefined);
    assert.ok(Array.isArray(result.content));

    const restaurantResult = await client.callTool({
      name: "search_restaurants",
      arguments: { city: "Bengaluru", limit: 3 },
    });
    assert.equal(restaurantResult.isError, undefined);
    assert.ok(Array.isArray(restaurantResult.content));
    const restaurantPayload = JSON.parse(
      String((restaurantResult.content[0] as { text?: string }).text)
    ) as { restaurants: Array<{ id: string }> };
    assert.ok(restaurantPayload.restaurants.length > 0);

    const menuResult = await client.callTool({
      name: "get_menu",
      arguments: { restaurant_id: restaurantPayload.restaurants[0].id, respect_profile: false },
    });
    assert.equal(menuResult.isError, undefined);
    assert.ok(Array.isArray(menuResult.content));
    const menuPayload = JSON.parse(
      String((menuResult.content[0] as { text?: string }).text)
    ) as { dishes: Array<{ safe_for_profile?: boolean }> };
    assert.ok(menuPayload.dishes.every((dish) => dish.safe_for_profile === true));
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
});
