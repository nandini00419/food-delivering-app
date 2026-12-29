import crypto from "node:crypto";
import { config } from "../config.js";
import { getDb, runInTransaction } from "../db/index.js";
import {
  ORDER_STATUS_SEQUENCE,
  type CartDTO,
  type CartItemDTO,
  type ConfirmationStage,
  type OrderDTO,
  type OrderEventDTO,
  type OrderPreviewDTO,
  type OrderStatus,
  type UserProfile,
} from "../types.js";
import { AppError } from "../utils/errors.js";
import { assertCanAddDishToCart } from "../utils/safety.js";
import { viewCart } from "./cartService.js";
import { getDishRecord, getRestaurantRecord } from "./catalogService.js";

const STATUS_MESSAGES: Record<(typeof ORDER_STATUS_SEQUENCE)[number], string> = {
  PLACED: "Order placed and sent to the restaurant.",
  ACCEPTED: "Restaurant accepted your order.",
  PREPARING: "Kitchen is preparing your food.",
  OUT_FOR_DELIVERY: "Delivery partner picked up your order and is on the way.",
  DELIVERED: "Order delivered. Enjoy your meal!",
};

function computeCartHash(cart: CartDTO, deliveryAddress: string): string {
  const canonical = {
    restaurant_id: cart.restaurant?.id ?? null,
    items: cart.items
      .map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price }))
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
    total: cart.total,
    delivery_address: deliveryAddress.trim(),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function generateConfirmationId(): string {
  return `CNF-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
}

function generateOrderId(): string {
  return `ORD-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
}

function revalidateCartSafety(cart: CartDTO, profile: UserProfile): void {
  if (!cart.restaurant || cart.items.length === 0) {
    throw new AppError(400, "EMPTY_CART", "Your cart is empty. Add dishes before previewing or placing an order.");
  }
  const restaurant = getRestaurantRecord(cart.restaurant.id);
  for (const item of cart.items) {
    const dish = getDishRecord(item.dish_id);
    assertCanAddDishToCart(restaurant, dish, profile.diet, profile.allergens);
  }
}

export interface PreviewOrderInput {
  delivery_address?: string;
  /**
   * Required ONLY when re-confirming an order whose total exceeds ₹2,000.
   * Must be the single-use, unexpired confirmation_id returned by the first preview_order call.
   */
  high_value_ack_id?: string;
}

/**
 * Generates and stores a single-use, expiring confirmation_id in SQLite.
 *
 * High-value (> ₹2,000) protection without boolean flags:
 * - First preview_order on a cart > ₹2,000 returns stage='AWAITING_HIGH_VALUE_RECONFIRM'.
 *   Calling place_order with that ID is HARD-BLOCKED.
 * - After the user explicitly confirms the high-value total, calling preview_order again
 *   with high_value_ack_id=<first_confirmation_id> atomically consumes the first ID and
 *   issues a fresh single-use confirmation_id with stage='READY'.
 */
export function previewOrder(
  userId: string,
  profile: UserProfile,
  input: PreviewOrderInput = {}
): OrderPreviewDTO {
  const cart = viewCart(userId, profile);
  revalidateCartSafety(cart, profile);

  const deliveryAddress =
    input.delivery_address?.trim() ||
    profile.default_address?.trim() ||
    `${profile.city} Default Delivery Address`;

  const cartHash = computeCartHash(cart, deliveryAddress);
  const threshold = config.highValueThresholdInr;
  const isHighValue = cart.total > threshold;
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtDate = new Date(now.getTime() + config.confirmationTtlSeconds * 1000);
  const expiresAt = expiresAtDate.toISOString();

  const txResult = runInTransaction((tx) => {
    let stage: ConfirmationStage = "READY";
    let highValueReconfirmed = false;
    let reconfirmedFromId: string | null = null;

    if (isHighValue) {
      if (input.high_value_ack_id) {
        const ackId = input.high_value_ack_id.trim();
        const prev = tx
          .prepare("SELECT * FROM order_confirmations WHERE id = ?")
          .get(ackId) as
          | {
              id: string;
              user_id: string;
              cart_hash: string;
              stage: ConfirmationStage;
              expires_at: string;
              used_at: string | null;
            }
          | undefined;

        if (!prev || prev.user_id !== userId) {
          throw new AppError(
            400,
            "INVALID_HIGH_VALUE_ACK",
            `High-value acknowledgement ID "${ackId}" is invalid.`
          );
        }
        if (prev.used_at) {
          throw new AppError(
            409,
            "CONFIRMATION_ALREADY_USED",
            `High-value acknowledgement ID "${ackId}" has already been used.`
          );
        }
        if (prev.expires_at <= nowIso) {
          throw new AppError(
            410,
            "CONFIRMATION_EXPIRED",
            `High-value acknowledgement ID "${ackId}" has expired. Request a fresh preview.`
          );
        }
        if (prev.stage !== "AWAITING_HIGH_VALUE_RECONFIRM") {
          throw new AppError(
            400,
            "INVALID_CONFIRMATION_STAGE",
            `ID "${ackId}" is not awaiting high-value reconfirmation.`
          );
        }
        if (prev.cart_hash !== cartHash) {
          throw new AppError(
            409,
            "CART_CHANGED",
            "Your cart or delivery address changed after the initial preview. Request a new preview first."
          );
        }

        // Consume the first-stage high-value confirmation token atomically
        tx.prepare("UPDATE order_confirmations SET used_at = ? WHERE id = ?").run(
          nowIso,
          ackId
        );
        stage = "READY";
        highValueReconfirmed = true;
        reconfirmedFromId = ackId;
      } else {
        stage = "AWAITING_HIGH_VALUE_RECONFIRM";
      }
    }

    const id = generateConfirmationId();
    tx.prepare(
      `
      INSERT INTO order_confirmations (
        id, user_id, restaurant_id, cart_snapshot_json, cart_hash,
        subtotal, delivery_fee, taxes, total_amount, delivery_address,
        estimated_eta_minutes, requires_high_value_confirm, stage,
        reconfirmed_from_id, expires_at, used_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      `
    ).run(
      id,
      userId,
      cart.restaurant!.id,
      JSON.stringify(cart.items),
      cartHash,
      cart.subtotal,
      cart.delivery_fee,
      cart.taxes,
      cart.total,
      deliveryAddress,
      cart.estimated_eta_minutes ?? 25,
      isHighValue ? 1 : 0,
      stage,
      reconfirmedFromId,
      expiresAt,
      nowIso
    );

    return { confirmationId: id, stage, highValueReconfirmed };
  });

  const { confirmationId, stage, highValueReconfirmed } = txResult;

  const nextStep =
    stage === "AWAITING_HIGH_VALUE_RECONFIRM"
      ? `Total ₹${cart.total} exceeds ₹${threshold}. Ask the user to explicitly re-confirm this high-value order, then call preview_order with high_value_ack_id="${confirmationId}" to get the final confirmation_id.`
      : `Present this summary to the user. Once confirmed, call place_order with confirmation_id="${confirmationId}".`;

  return {
    confirmation_id: confirmationId,
    stage,
    expires_at: expiresAt,
    expires_in_seconds: config.confirmationTtlSeconds,
    requires_high_value_confirmation: isHighValue,
    high_value_reconfirmed: highValueReconfirmed,
    high_value_threshold_inr: threshold,
    delivery_address: deliveryAddress,
    restaurant: {
      id: cart.restaurant!.id,
      name: cart.restaurant!.name,
      city: cart.restaurant!.city,
      cuisine: cart.restaurant!.cuisine,
    },
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: cart.total,
    estimated_eta_minutes: cart.estimated_eta_minutes ?? 25,
    exceeds_user_budget: cart.exceeds_user_budget,
    user_budget: cart.user_budget,
    next_step: nextStep,
  };
}

/**
 * Places an order strictly using a single-use, unexpired confirmation_id issued by preview_order.
 * Never accepts boolean confirmation flags. Enforces >₹2,000 re-confirmation in code.
 */
export function placeOrder(
  userId: string,
  profile: UserProfile,
  confirmationId: string
): OrderDTO {
  const trimmedId = confirmationId?.trim();
  if (!trimmedId) {
    throw new AppError(
      400,
      "CONFIRMATION_REQUIRED",
      "A valid confirmation_id from preview_order is required to place an order."
    );
  }

  const nowIso = new Date().toISOString();

  const orderId = runInTransaction((tx) => {
    const conf = tx
      .prepare("SELECT * FROM order_confirmations WHERE id = ?")
      .get(trimmedId) as
      | {
          id: string;
          user_id: string;
          restaurant_id: string;
          cart_snapshot_json: string;
          cart_hash: string;
          subtotal: number;
          delivery_fee: number;
          taxes: number;
          total_amount: number;
          delivery_address: string;
          estimated_eta_minutes: number;
          requires_high_value_confirm: number;
          stage: ConfirmationStage;
          reconfirmed_from_id: string | null;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;

    if (!conf) {
      throw new AppError(
        400,
        "INVALID_CONFIRMATION_ID",
        `Confirmation ID "${trimmedId}" was not found. Call preview_order first.`
      );
    }
    if (conf.user_id !== userId) {
      throw new AppError(
        403,
        "CONFIRMATION_USER_MISMATCH",
        "This confirmation_id does not belong to your account."
      );
    }
    if (conf.used_at !== null) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        `Confirmation ID "${trimmedId}" has already been used. Call preview_order for a new confirmation.`
      );
    }
    if (conf.expires_at <= nowIso) {
      throw new AppError(
        410,
        "CONFIRMATION_EXPIRED",
        `Confirmation ID "${trimmedId}" has expired. Call preview_order again.`
      );
    }

    // Hard-enforce > ₹2,000 re-confirmation in code
    if (
      conf.total_amount > config.highValueThresholdInr &&
      (conf.stage !== "READY" || !conf.reconfirmed_from_id)
    ) {
      throw new AppError(
        409,
        "HIGH_VALUE_RECONFIRMATION_REQUIRED",
        `Order total ₹${conf.total_amount} exceeds ₹${config.highValueThresholdInr}. Re-confirmation is required: ask the user to confirm, then call preview_order with high_value_ack_id="${conf.id}" before calling place_order.`,
        {
          total: conf.total_amount,
          high_value_threshold_inr: config.highValueThresholdInr,
          high_value_ack_id: conf.id,
        }
      );
    }

    // Ensure cart has not mutated since preview
    const liveCart = viewCart(userId, profile);
    if (!liveCart.restaurant || liveCart.items.length === 0) {
      throw new AppError(400, "EMPTY_CART", "Your cart is currently empty.");
    }
    const liveHash = computeCartHash(liveCart, conf.delivery_address);
    if (liveHash !== conf.cart_hash) {
      throw new AppError(
        409,
        "CART_CHANGED",
        "Your cart changed after preview_order. Call preview_order again to get an updated confirmation_id."
      );
    }

    // Re-validate restaurant open status, diet, and allergens at placement time
    revalidateCartSafety(liveCart, profile);

    // Atomically mark confirmation_id as consumed (guards against race/replay)
    const consumeInfo = tx
      .prepare(
        "UPDATE order_confirmations SET used_at = ? WHERE id = ? AND used_at IS NULL"
      )
      .run(nowIso, conf.id);
    if (Number(consumeInfo.changes) !== 1) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        `Confirmation ID "${trimmedId}" has already been used.`
      );
    }

    const restaurant = getRestaurantRecord(conf.restaurant_id);
    const newOrderId = generateOrderId();

    tx.prepare(
      `
      INSERT INTO orders (
        id, user_id, restaurant_id, restaurant_name, confirmation_id,
        status, subtotal, delivery_fee, taxes, total_amount,
        delivery_address, estimated_eta_minutes, items_json,
        placed_at, cancelled_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      `
    ).run(
      newOrderId,
      userId,
      restaurant.id,
      restaurant.name,
      conf.id,
      conf.subtotal,
      conf.delivery_fee,
      conf.taxes,
      conf.total_amount,
      conf.delivery_address,
      conf.estimated_eta_minutes,
      conf.cart_snapshot_json,
      nowIso,
      nowIso
    );

    tx.prepare(
      `
      INSERT INTO order_events (order_id, status, message, created_at)
      VALUES (?, 'PLACED', ?, ?)
      `
    ).run(newOrderId, STATUS_MESSAGES.PLACED, nowIso);

    // Clear the user's cart after order is placed
    tx.prepare("DELETE FROM cart_items WHERE user_id = ?").run(userId);
    tx.prepare("UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?").run(
      nowIso,
      userId
    );

    return newOrderId;
  });

  return trackOrder(userId, orderId);
}

interface RawOrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  confirmation_id: string;
  status: OrderStatus;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total_amount: number;
  delivery_address: string;
  estimated_eta_minutes: number;
  items_json: string;
  placed_at: string;
  cancelled_at: string | null;
  updated_at: string;
}

/**
 * Advances an order along PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
 * based on elapsed time since placement, persisting any newly reached lifecycle events.
 */
function advanceOrderLifecycle(order: RawOrderRow, nowMs: number): RawOrderRow {
  if (order.status === "CANCELLED" || order.status === "DELIVERED") {
    return order;
  }

  const placedMs = Date.parse(order.placed_at);
  const stageMs = Math.max(1, config.orderStageSeconds) * 1000;
  const elapsedStages = Math.floor(Math.max(0, nowMs - placedMs) / stageMs);
  const targetIndex = Math.min(elapsedStages, ORDER_STATUS_SEQUENCE.length - 1);
  const currentIndex = ORDER_STATUS_SEQUENCE.indexOf(order.status);

  if (targetIndex <= currentIndex) {
    return order;
  }

  const nowIso = new Date(nowMs).toISOString();
  const targetStatus = ORDER_STATUS_SEQUENCE[targetIndex];

  runInTransaction((tx) => {
    const insertEvent = tx.prepare(
      "INSERT INTO order_events (order_id, status, message, created_at) VALUES (?, ?, ?, ?)"
    );
    for (let i = currentIndex + 1; i <= targetIndex; i++) {
      const s = ORDER_STATUS_SEQUENCE[i];
      const eventTime = new Date(placedMs + i * stageMs).toISOString();
      insertEvent.run(order.id, s, STATUS_MESSAGES[s], eventTime);
    }
    tx.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(
      targetStatus,
      nowIso,
      order.id
    );
  });

  return { ...order, status: targetStatus, updated_at: nowIso };
}

function hydrateOrder(row: RawOrderRow): OrderDTO {
  const db = getDb();
  const nowMs = Date.now();
  const advanced = advanceOrderLifecycle(row, nowMs);

  const events = db
    .prepare(
      "SELECT status, message, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC"
    )
    .all(advanced.id) as unknown as OrderEventDTO[];

  const elapsedMin = (nowMs - Date.parse(advanced.placed_at)) / 60000;
  const etaRemaining =
    advanced.status === "DELIVERED" || advanced.status === "CANCELLED"
      ? 0
      : Math.max(1, Math.ceil(advanced.estimated_eta_minutes - elapsedMin));

  const canCancel =
    advanced.status === "PLACED" ||
    advanced.status === "ACCEPTED" ||
    advanced.status === "PREPARING";

  return {
    id: advanced.id,
    user_id: advanced.user_id,
    restaurant_id: advanced.restaurant_id,
    restaurant_name: advanced.restaurant_name,
    confirmation_id: advanced.confirmation_id,
    status: advanced.status,
    subtotal: advanced.subtotal,
    delivery_fee: advanced.delivery_fee,
    taxes: advanced.taxes,
    total: advanced.total_amount,
    delivery_address: advanced.delivery_address,
    estimated_eta_minutes: advanced.estimated_eta_minutes,
    eta_remaining_minutes: etaRemaining,
    items: JSON.parse(advanced.items_json) as CartItemDTO[],
    events,
    can_cancel: canCancel,
    placed_at: advanced.placed_at,
    cancelled_at: advanced.cancelled_at,
    updated_at: advanced.updated_at,
  };
}

export function trackOrder(userId: string, orderId: string): OrderDTO {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM orders WHERE UPPER(id) = UPPER(?)")
    .get(orderId.trim()) as unknown as RawOrderRow | undefined;

  if (!row) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order "${orderId}" was not found.`);
  }
  if (row.user_id !== userId) {
    throw new AppError(403, "ORDER_FORBIDDEN", "You do not have access to this order.");
  }
  return hydrateOrder(row);
}

export function listOrders(userId: string): OrderDTO[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY placed_at DESC")
    .all(userId) as unknown as RawOrderRow[];
  return rows.map(hydrateOrder);
}

export function cancelOrder(
  userId: string,
  orderId: string,
  reason?: string
): OrderDTO {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM orders WHERE UPPER(id) = UPPER(?)")
    .get(orderId.trim()) as unknown as RawOrderRow | undefined;

  if (!row) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order "${orderId}" was not found.`);
  }
  if (row.user_id !== userId) {
    throw new AppError(403, "ORDER_FORBIDDEN", "You do not have access to this order.");
  }

  // Refresh lifecycle first so cancellation checks reflect current stage
  const current = advanceOrderLifecycle(row, Date.now());
  if (current.status === "CANCELLED") {
    throw new AppError(409, "ORDER_ALREADY_CANCELLED", `Order "${current.id}" is already cancelled.`);
  }
  if (current.status === "OUT_FOR_DELIVERY" || current.status === "DELIVERED") {
    throw new AppError(
      409,
      "ORDER_NOT_CANCELLABLE",
      `Order "${current.id}" cannot be cancelled because it is already ${current.status}.`,
      { status: current.status }
    );
  }

  const nowIso = new Date().toISOString();
  const msg = reason?.trim()
    ? `Order cancelled by user: ${reason.trim()}`
    : "Order cancelled by user.";

  runInTransaction((tx) => {
    tx.prepare(
      "UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?"
    ).run(nowIso, nowIso, current.id);
    tx.prepare(
      "INSERT INTO order_events (order_id, status, message, created_at) VALUES (?, 'CANCELLED', ?, ?)"
    ).run(current.id, msg, nowIso);
  });

  return trackOrder(userId, current.id);
}
