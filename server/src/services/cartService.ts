import crypto from "node:crypto";
import { config } from "../config.js";
import { getDb, runInTransaction } from "../db/index.js";
import type { CartDTO, CartItemDTO, UserProfile, VegType } from "../types.js";
import { AppError } from "../utils/errors.js";
import { estimateDeliveryEta, getDefaultCoordsForCity } from "../utils/geo.js";
import { assertCanAddDishToCart } from "../utils/safety.js";
import { getDishRecord, getRestaurantRecord } from "./catalogService.js";

function getUserCoords(profile: UserProfile) {
  if (profile.lat !== null && profile.lng !== null) {
    return { lat: profile.lat, lng: profile.lng };
  }
  return getDefaultCoordsForCity(profile.city);
}

function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function computeTotals(subtotal: number): {
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
} {
  const s = roundMoney(subtotal);
  if (s <= 0) {
    return { subtotal: 0, delivery_fee: 0, taxes: 0, total: 0 };
  }
  const deliveryFee = roundMoney(config.deliveryFeeInr);
  const taxes = roundMoney(s * config.taxRate);
  return {
    subtotal: s,
    delivery_fee: deliveryFee,
    taxes,
    total: roundMoney(s + deliveryFee + taxes),
  };
}

export function viewCart(userId: string, profile: UserProfile): CartDTO {
  const db = getDb();

  const cartRow = db
    .prepare("SELECT restaurant_id, updated_at FROM carts WHERE user_id = ?")
    .get(userId) as { restaurant_id: string | null; updated_at: string } | undefined;

  const itemRows = db
    .prepare(
      `
      SELECT
        ci.dish_id,
        ci.quantity,
        d.name,
        d.restaurant_id,
        d.veg_type,
        d.jain_friendly,
        d.spice_level,
        d.allergens_json,
        d.price,
        d.prep_minutes,
        d.rating
      FROM cart_items ci
      JOIN dishes d ON d.id = ci.dish_id
      WHERE ci.user_id = ?
      ORDER BY ci.created_at ASC, ci.dish_id ASC
      `
    )
    .all(userId) as Array<{
    dish_id: string;
    quantity: number;
    name: string;
    restaurant_id: string;
    veg_type: VegType;
    jain_friendly: number;
    spice_level: number;
    allergens_json: string;
    price: number;
    prep_minutes: number;
    rating: number;
  }>;

  if (itemRows.length === 0) {
    return {
      user_id: userId,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      taxes: 0,
      total: 0,
      estimated_eta_minutes: null,
      exceeds_high_value_threshold: false,
      high_value_threshold_inr: config.highValueThresholdInr,
      exceeds_user_budget: false,
      user_budget: profile.budget,
      updated_at: cartRow?.updated_at ?? null,
    };
  }

  const restaurantId = cartRow?.restaurant_id ?? itemRows[0].restaurant_id;
  const restaurant = getRestaurantRecord(restaurantId);

  let subtotal = 0;
  let itemCount = 0;
  let maxPrep = 0;

  const items: CartItemDTO[] = itemRows.map((row) => {
    const lineTotal = roundMoney(row.price * row.quantity);
    subtotal += lineTotal;
    itemCount += row.quantity;
    if (row.prep_minutes > maxPrep) maxPrep = row.prep_minutes;

    return {
      dish_id: row.dish_id,
      name: row.name,
      restaurant_id: row.restaurant_id,
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly === 1,
      spice_level: row.spice_level,
      allergens: JSON.parse(row.allergens_json) as string[],
      unit_price: row.price,
      quantity: row.quantity,
      line_total: lineTotal,
      prep_minutes: row.prep_minutes,
      rating: row.rating,
    };
  });

  const totals = computeTotals(subtotal);
  const eta = estimateDeliveryEta(
    maxPrep,
    { lat: restaurant.lat, lng: restaurant.lng },
    getUserCoords(profile)
  );

  return {
    user_id: userId,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      is_open: restaurant.is_open,
      open_hours: restaurant.open_hours,
      lat: restaurant.lat,
      lng: restaurant.lng,
    },
    items,
    item_count: itemCount,
    subtotal: totals.subtotal,
    delivery_fee: totals.delivery_fee,
    taxes: totals.taxes,
    total: totals.total,
    estimated_eta_minutes: eta.eta_minutes,
    exceeds_high_value_threshold: totals.total > config.highValueThresholdInr,
    high_value_threshold_inr: config.highValueThresholdInr,
    exceeds_user_budget: profile.budget !== null && totals.total > profile.budget,
    user_budget: profile.budget,
    updated_at: cartRow?.updated_at ?? null,
  };
}

export interface AddToCartInput {
  dish_id: string;
  quantity?: number;
  replace_cart?: boolean;
}

/**
 * Adds a dish to the authenticated user's cart.
 * HARD-BLOCKS in code if:
 *  - Restaurant is closed (is_open === false)
 *  - Dish violates user's diet (veg / jain / eggetarian / nonveg)
 *  - Dish contains any allergen in the user's profile
 */
export function addToCart(
  userId: string,
  profile: UserProfile,
  input: AddToCartInput
): CartDTO {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new AppError(
      400,
      "INVALID_QUANTITY",
      "Quantity must be an integer between 1 and 50."
    );
  }

  const dish = getDishRecord(input.dish_id);
  const restaurant = getRestaurantRecord(dish.restaurant_id);

  // Enforce closed-restaurant, diet, and allergen HARD BLOCKS before mutating DB.
  assertCanAddDishToCart(restaurant, dish, profile.diet, profile.allergens);

  const nowIso = new Date().toISOString();

  runInTransaction((tx) => {
    const existingCart = tx
      .prepare("SELECT restaurant_id FROM carts WHERE user_id = ?")
      .get(userId) as { restaurant_id: string | null } | undefined;

    const existingItemsCount = tx
      .prepare("SELECT COUNT(*) AS count FROM cart_items WHERE user_id = ?")
      .get(userId) as { count: number };

    const hasItems = Number(existingItemsCount.count) > 0;

    if (
      hasItems &&
      existingCart?.restaurant_id &&
      existingCart.restaurant_id !== restaurant.id
    ) {
      if (!input.replace_cart) {
        const currentRest = getRestaurantRecord(existingCart.restaurant_id);
        throw new AppError(
          409,
          "DIFFERENT_RESTAURANT",
          `Your cart already contains items from ${currentRest.name} (${currentRest.id}). Clear the cart or pass replace_cart=true to order from ${restaurant.name} (${restaurant.id}).`,
          {
            current_restaurant_id: currentRest.id,
            current_restaurant_name: currentRest.name,
            new_restaurant_id: restaurant.id,
            new_restaurant_name: restaurant.name,
          }
        );
      }
      tx.prepare("DELETE FROM cart_items WHERE user_id = ?").run(userId);
    }

    tx.prepare(
      `
      INSERT INTO carts (user_id, restaurant_id, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        restaurant_id = excluded.restaurant_id,
        updated_at = excluded.updated_at
      `
    ).run(userId, restaurant.id, nowIso);

    const existingItem = tx
      .prepare("SELECT id, quantity FROM cart_items WHERE user_id = ? AND dish_id = ?")
      .get(userId, dish.id) as { id: string; quantity: number } | undefined;

    if (existingItem) {
      const nextQty = existingItem.quantity + quantity;
      if (nextQty > 50) {
        throw new AppError(
          400,
          "INVALID_QUANTITY",
          `Total quantity for "${dish.name}" cannot exceed 50.`
        );
      }
      tx.prepare("UPDATE cart_items SET quantity = ? WHERE id = ?").run(
        nextQty,
        existingItem.id
      );
    } else {
      tx.prepare(
        `
        INSERT INTO cart_items (id, user_id, dish_id, quantity, created_at)
        VALUES (?, ?, ?, ?, ?)
        `
      ).run(`ci_${crypto.randomUUID()}`, userId, dish.id, quantity, nowIso);
    }
  });

  return viewCart(userId, profile);
}

export function updateCartItemQuantity(
  userId: string,
  profile: UserProfile,
  dishId: string,
  quantity: number
): CartDTO {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new AppError(
      400,
      "INVALID_QUANTITY",
      "Quantity must be an integer between 0 and 50."
    );
  }
  if (quantity === 0) {
    return removeCartItem(userId, profile, dishId);
  }

  const nowIso = new Date().toISOString();
  runInTransaction((tx) => {
    const existing = tx
      .prepare("SELECT id FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = UPPER(?)")
      .get(userId, dishId.trim()) as { id: string } | undefined;
    if (!existing) {
      throw new AppError(
        404,
        "CART_ITEM_NOT_FOUND",
        `Dish "${dishId}" is not in your cart.`
      );
    }
    tx.prepare("UPDATE cart_items SET quantity = ? WHERE id = ?").run(
      quantity,
      existing.id
    );
    tx.prepare("UPDATE carts SET updated_at = ? WHERE user_id = ?").run(nowIso, userId);
  });

  return viewCart(userId, profile);
}

export function removeCartItem(
  userId: string,
  profile: UserProfile,
  dishId: string
): CartDTO {
  const nowIso = new Date().toISOString();
  runInTransaction((tx) => {
    const info = tx
      .prepare("DELETE FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = UPPER(?)")
      .run(userId, dishId.trim());
    if (Number(info.changes) === 0) {
      throw new AppError(
        404,
        "CART_ITEM_NOT_FOUND",
        `Dish "${dishId}" is not in your cart.`
      );
    }
    const remaining = tx
      .prepare("SELECT COUNT(*) AS count FROM cart_items WHERE user_id = ?")
      .get(userId) as { count: number };
    if (Number(remaining.count) === 0) {
      tx.prepare("UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?").run(
        nowIso,
        userId
      );
    } else {
      tx.prepare("UPDATE carts SET updated_at = ? WHERE user_id = ?").run(nowIso, userId);
    }
  });

  return viewCart(userId, profile);
}

export function clearCart(userId: string, profile: UserProfile): CartDTO {
  const nowIso = new Date().toISOString();
  runInTransaction((tx) => {
    tx.prepare("DELETE FROM cart_items WHERE user_id = ?").run(userId);
    tx.prepare(
      `
      INSERT INTO carts (user_id, restaurant_id, updated_at)
      VALUES (?, NULL, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        restaurant_id = NULL,
        updated_at = excluded.updated_at
      `
    ).run(userId, nowIso);
  });
  return viewCart(userId, profile);
}
