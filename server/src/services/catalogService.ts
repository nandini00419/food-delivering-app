import { getDb } from "../db/index.js";
import type {
  DietType,
  DishRecord,
  RestaurantDTO,
  RestaurantRecord,
  VegType,
} from "../types.js";
import { AppError } from "../utils/errors.js";
import {
  estimateDeliveryEta,
  getDefaultCoordsForCity,
  type LatLng,
} from "../utils/geo.js";
import { isWithinOpenHours } from "../utils/hours.js";
import {
  findConflictingAllergens,
  isDishAllowedForDiet,
  KNOWN_ALLERGENS,
  normalizeAllergens,
  VALID_DIETS,
} from "../utils/safety.js";

interface RawRestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface RawDishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

export function mapRestaurantRow(row: RawRestaurantRow): RestaurantRecord {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.open_hours,
    is_open: row.is_open === 1,
    price_band: row.price_band,
  };
}

export function mapDishRow(row: RawDishRow): DishRecord {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly === 1,
    spice_level: row.spice_level,
    allergens: JSON.parse(row.allergens_json) as string[],
    price: row.price,
    prep_minutes: row.prep_minutes,
    rating: row.rating,
  };
}

function toRestaurantDTO(
  r: RestaurantRecord,
  userCoords: LatLng | null
): RestaurantDTO {
  const dto: RestaurantDTO = {
    ...r,
    within_scheduled_hours: isWithinOpenHours(r.open_hours),
    description_is_untrusted: true,
  };
  if (userCoords) {
    const eta = estimateDeliveryEta(0, { lat: r.lat, lng: r.lng }, userCoords);
    dto.distance_km = eta.distance_km ?? undefined;
    dto.estimated_travel_minutes = eta.travel_minutes;
  }
  return dto;
}

export function getCatalogMeta(): {
  cities: string[];
  cuisines: string[];
  allergens: readonly string[];
  diets: readonly DietType[];
  counts: { restaurants: number; open_restaurants: number; dishes: number };
} {
  const db = getDb();
  const cities = (
    db.prepare("SELECT DISTINCT city FROM restaurants ORDER BY city ASC").all() as Array<{
      city: string;
    }>
  ).map((r) => r.city);

  const cuisines = (
    db
      .prepare("SELECT DISTINCT cuisine FROM restaurants ORDER BY cuisine ASC")
      .all() as Array<{ cuisine: string }>
  ).map((r) => r.cuisine);

  const counts = db
    .prepare(
      `
      SELECT
        (SELECT COUNT(*) FROM restaurants) AS restaurants,
        (SELECT COUNT(*) FROM restaurants WHERE is_open = 1) AS open_restaurants,
        (SELECT COUNT(*) FROM dishes) AS dishes
      `
    )
    .get() as { restaurants: number; open_restaurants: number; dishes: number };

  return {
    cities,
    cuisines,
    allergens: KNOWN_ALLERGENS,
    diets: VALID_DIETS,
    counts: {
      restaurants: Number(counts.restaurants),
      open_restaurants: Number(counts.open_restaurants),
      dishes: Number(counts.dishes),
    },
  };
}

export interface SearchRestaurantsInput {
  city?: string;
  cuisine?: string;
  query?: string;
  open_only?: boolean;
  max_price_band?: number;
  min_rating?: number;
  lat?: number;
  lng?: number;
  limit?: number;
}

export function searchRestaurants(input: SearchRestaurantsInput): RestaurantDTO[] {
  const db = getDb();
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (input.city && input.city.trim()) {
    where.push("LOWER(r.city) = LOWER(?)");
    params.push(input.city.trim());
  }
  if (input.cuisine && input.cuisine.trim()) {
    where.push("LOWER(r.cuisine) LIKE LOWER(?)");
    params.push(`%${input.cuisine.trim()}%`);
  }
  if (input.open_only !== false) {
    where.push("r.is_open = 1");
  }
  if (input.max_price_band !== undefined) {
    where.push("r.price_band <= ?");
    params.push(input.max_price_band);
  }
  if (input.min_rating !== undefined) {
    where.push("r.rating >= ?");
    params.push(input.min_rating);
  }
  if (input.query && input.query.trim()) {
    const q = `%${input.query.trim()}%`;
    // Match restaurant name, cuisine, id, OR any dish name on its menu
    where.push(
      `(LOWER(r.name) LIKE LOWER(?) OR LOWER(r.cuisine) LIKE LOWER(?) OR UPPER(r.id) = UPPER(?) OR EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND LOWER(d.name) LIKE LOWER(?)))`
    );
    params.push(q, q, input.query.trim(), q);
  }

  const limit = Math.min(Math.max(input.limit ?? 25, 1), 120);
  const sql = `
    SELECT r.*
    FROM restaurants r
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY r.is_open DESC, r.rating DESC, r.id ASC
    LIMIT ?
  `;
  params.push(limit);

  const rows = db.prepare(sql).all(...params) as unknown as RawRestaurantRow[];
  const userCoords =
    input.lat !== undefined && input.lng !== undefined
      ? { lat: input.lat, lng: input.lng }
      : getDefaultCoordsForCity(input.city);

  return rows.map((row) => toRestaurantDTO(mapRestaurantRow(row), userCoords));
}

export function getRestaurantRecord(restaurantId: string): RestaurantRecord {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM restaurants WHERE UPPER(id) = UPPER(?)")
    .get(restaurantId.trim()) as unknown as RawRestaurantRow | undefined;

  if (!row) {
    throw new AppError(
      404,
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${restaurantId}" was not found.`
    );
  }
  return mapRestaurantRow(row);
}

export function getRestaurantById(
  restaurantId: string,
  userCoords: LatLng | null = null
): RestaurantDTO {
  return toRestaurantDTO(getRestaurantRecord(restaurantId), userCoords);
}

export function getDishRecord(dishId: string): DishRecord {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)")
    .get(dishId.trim()) as unknown as RawDishRow | undefined;

  if (!row) {
    throw new AppError(404, "DISH_NOT_FOUND", `Dish "${dishId}" was not found.`);
  }
  return mapDishRow(row);
}

export interface MenuDishDTO extends DishRecord {
  estimated_eta_minutes: number;
  estimated_travel_minutes: number;
  distance_km: number | null;
  safe_for_profile?: boolean;
  blocked_reasons?: string[];
}

export interface GetMenuInput {
  restaurant_id: string;
  query?: string;
  veg_type?: VegType;
  jain_only?: boolean;
  exclude_allergens?: string[];
  min_spice?: number;
  max_spice?: number;
  max_price?: number;
  max_prep_minutes?: number;
  max_eta_minutes?: number;
  diet?: DietType;
  respect_profile?: boolean;
  profile_diet?: DietType;
  profile_allergens?: string[];
  user_lat?: number;
  user_lng?: number;
}

export function getMenu(input: GetMenuInput): {
  restaurant: RestaurantDTO;
  dishes: MenuDishDTO[];
  total_dishes: number;
  filtered_count: number;
} {
  const restaurant = getRestaurantRecord(input.restaurant_id);
  const userCoords =
    input.user_lat !== undefined && input.user_lng !== undefined
      ? { lat: input.user_lat, lng: input.user_lng }
      : getDefaultCoordsForCity(restaurant.city);

  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id ASC")
    .all(restaurant.id) as unknown as RawDishRow[];

  const excludeAllergens = normalizeAllergens([
    ...(input.exclude_allergens ?? []),
    ...(input.respect_profile && input.profile_allergens ? input.profile_allergens : []),
  ]);
  const effectiveDiet =
    input.diet ?? (input.respect_profile ? input.profile_diet : undefined);
  const q = input.query?.trim().toLowerCase() ?? "";

  const mapped: MenuDishDTO[] = [];
  for (const row of rows) {
    const dish = mapDishRow(row);
    const eta = estimateDeliveryEta(
      dish.prep_minutes,
      { lat: restaurant.lat, lng: restaurant.lng },
      userCoords
    );

    if (q && !dish.name.toLowerCase().includes(q)) continue;
    if (input.veg_type && dish.veg_type !== input.veg_type) continue;
    if (input.jain_only && !dish.jain_friendly) continue;
    if (effectiveDiet && !isDishAllowedForDiet(dish, effectiveDiet)) continue;
    if (
      excludeAllergens.length > 0 &&
      findConflictingAllergens(dish.allergens, excludeAllergens).length > 0
    ) {
      continue;
    }
    if (input.min_spice !== undefined && dish.spice_level < input.min_spice) continue;
    if (input.max_spice !== undefined && dish.spice_level > input.max_spice) continue;
    if (input.max_price !== undefined && dish.price > input.max_price) continue;
    if (input.max_prep_minutes !== undefined && dish.prep_minutes > input.max_prep_minutes) {
      continue;
    }
    if (input.max_eta_minutes !== undefined && eta.eta_minutes > input.max_eta_minutes) {
      continue;
    }

    const dto: MenuDishDTO = {
      ...dish,
      estimated_eta_minutes: eta.eta_minutes,
      estimated_travel_minutes: eta.travel_minutes,
      distance_km: eta.distance_km,
    };

    if (input.profile_diet) {
      const reasons: string[] = [];
      if (!restaurant.is_open) reasons.push("RESTAURANT_CLOSED");
      if (!isDishAllowedForDiet(dish, input.profile_diet)) reasons.push("DIET_VIOLATION");
      const conflicts = findConflictingAllergens(
        dish.allergens,
        input.profile_allergens ?? []
      );
      if (conflicts.length > 0) reasons.push(`ALLERGEN_VIOLATION:${conflicts.join(",")}`);
      dto.safe_for_profile = reasons.length === 0;
      dto.blocked_reasons = reasons;
    }

    mapped.push(dto);
  }

  return {
    restaurant: toRestaurantDTO(restaurant, userCoords),
    dishes: mapped,
    total_dishes: rows.length,
    filtered_count: mapped.length,
  };
}

export interface SearchDishesInput {
  dish_ids?: string[];
  city?: string;
  cuisine?: string;
  query?: string;
  diet?: DietType;
  jain_only?: boolean;
  exclude_allergens?: string[];
  min_spice?: number;
  max_spice?: number;
  max_price?: number;
  max_eta_minutes?: number;
  open_only?: boolean;
  user_lat?: number;
  user_lng?: number;
  limit?: number;
}

export interface DishSearchResultDTO extends MenuDishDTO {
  restaurant_name: string;
  restaurant_city: string;
  restaurant_cuisine: string;
  restaurant_rating: number;
  restaurant_is_open: boolean;
}

export function searchDishes(input: SearchDishesInput): DishSearchResultDTO[] {
  const db = getDb();
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (input.dish_ids !== undefined) {
    if (input.dish_ids.length === 0) return [];
    where.push(`d.id IN (${input.dish_ids.map(() => "?").join(", ")})`);
    params.push(...input.dish_ids);
  }
  if (input.city && input.city.trim()) {
    where.push("LOWER(r.city) = LOWER(?)");
    params.push(input.city.trim());
  }
  if (input.cuisine && input.cuisine.trim()) {
    where.push("LOWER(r.cuisine) LIKE LOWER(?)");
    params.push(`%${input.cuisine.trim()}%`);
  }
  if (input.open_only !== false) {
    where.push("r.is_open = 1");
  }
  if (input.query && input.query.trim()) {
    where.push("(LOWER(d.name) LIKE LOWER(?) OR LOWER(r.cuisine) LIKE LOWER(?))");
    const q = `%${input.query.trim()}%`;
    params.push(q, q);
  }
  if (input.jain_only) {
    where.push("d.veg_type = 'veg' AND d.jain_friendly = 1");
  }
  if (input.min_spice !== undefined) {
    where.push("d.spice_level >= ?");
    params.push(input.min_spice);
  }
  if (input.max_spice !== undefined) {
    where.push("d.spice_level <= ?");
    params.push(input.max_spice);
  }
  if (input.max_price !== undefined) {
    where.push("d.price <= ?");
    params.push(input.max_price);
  }

  const sql = `
    SELECT
      d.*,
      r.name AS restaurant_name,
      r.city AS restaurant_city,
      r.cuisine AS restaurant_cuisine,
      r.rating AS restaurant_rating,
      r.is_open AS restaurant_is_open,
      r.lat AS restaurant_lat,
      r.lng AS restaurant_lng
    FROM dishes d
    JOIN restaurants r ON r.id = d.restaurant_id
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY d.rating DESC, d.price ASC, d.id ASC
  `;

  type JoinedRow = RawDishRow & {
    restaurant_name: string;
    restaurant_city: string;
    restaurant_cuisine: string;
    restaurant_rating: number;
    restaurant_is_open: number;
    restaurant_lat: number;
    restaurant_lng: number;
  };

  const rows = db.prepare(sql).all(...params) as unknown as JoinedRow[];
  const excludeAllergens = normalizeAllergens(input.exclude_allergens);
  const userCoords =
    input.user_lat !== undefined && input.user_lng !== undefined
      ? { lat: input.user_lat, lng: input.user_lng }
      : getDefaultCoordsForCity(input.city);
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 100);

  const results: DishSearchResultDTO[] = [];
  for (const row of rows) {
    const dish = mapDishRow(row);
    if (input.diet && !isDishAllowedForDiet(dish, input.diet)) continue;
    if (
      excludeAllergens.length > 0 &&
      findConflictingAllergens(dish.allergens, excludeAllergens).length > 0
    ) {
      continue;
    }

    const eta = estimateDeliveryEta(
      dish.prep_minutes,
      { lat: row.restaurant_lat, lng: row.restaurant_lng },
      userCoords
    );
    if (input.max_eta_minutes !== undefined && eta.eta_minutes > input.max_eta_minutes) {
      continue;
    }

    results.push({
      ...dish,
      estimated_eta_minutes: eta.eta_minutes,
      estimated_travel_minutes: eta.travel_minutes,
      distance_km: eta.distance_km,
      restaurant_name: row.restaurant_name,
      restaurant_city: row.restaurant_city,
      restaurant_cuisine: row.restaurant_cuisine,
      restaurant_rating: row.restaurant_rating,
      restaurant_is_open: row.restaurant_is_open === 1,
    });

    if (results.length >= limit) break;
  }

  return results;
}
