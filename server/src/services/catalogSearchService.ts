import type { UserProfile } from "../types.js";
import {
  searchDishes,
  searchRestaurants,
  type DishSearchResultDTO,
} from "./catalogService.js";
import { isWithinOpenHours } from "../utils/hours.js";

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

export interface CatalogSearchOptions {
  query: string;
  profile: UserProfile;
  limit?: number;
  max_price?: number;
}

const NON_FOOD_QUERY_TERMS = new Set([
  "a",
  "an",
  "and",
  "anything",
  "best",
  "below",
  "cheap",
  "cheapest",
  "delicious",
  "dinner",
  "dish",
  "dishes",
  "find",
  "food",
  "for",
  "give",
  "good",
  "i",
  "in",
  "eat",
  "eating",
  "jain",
  "jains",
  "lunch",
  "less",
  "looking",
  "maximum",
  "me",
  "meal",
  "meals",
  "my",
  "non",
  "nonveg",
  "of",
  "order",
  "popular",
  "please",
  "should",
  "recommend",
  "recommendation",
  "recommendations",
  "rated",
  "rs",
  "rupees",
  "show",
  "something",
  "suggest",
  "suggestions",
  "the",
  "than",
  "to",
  "top",
  "tonight",
  "try",
  "want",
  "under",
  "up",
  "veg",
  "vegetarian",
  "vegan",
  "would",
  "what",
  "with",
]);

function getQueryTerms(query: string): string[] {
  const cleaned = query
    .toLowerCase()
    .replace(/₹/g, " ")
    .replace(/[^\w\s]/g, " ");
  return [...new Set(cleaned.split(/\s+/).filter((term) =>
    term.length > 1 &&
    !NON_FOOD_QUERY_TERMS.has(term) &&
    !/^\d+$/.test(term)
  ))].slice(0, 6);
}

function getRequestedMaxPrice(query: string): number | undefined {
  const match = /\b(?:under|below|less than|up to|max(?:imum)?)\s*(?:₹|rs\.?\s*)?([\d,]+)\b/i.exec(
    query
  );
  if (!match) return undefined;
  const amount = Number.parseInt(match[1].replace(/,/g, ""), 10);
  return Number.isFinite(amount) ? amount : undefined;
}

function getEffectiveMaxPrice(options: CatalogSearchOptions): number | undefined {
  const prices = [
    options.max_price,
    options.profile.budget ?? undefined,
    getRequestedMaxPrice(options.query),
  ].filter((price): price is number => price !== undefined);
  return prices.length > 0 ? Math.min(...prices) : undefined;
}

function toGroundedDish(dish: DishSearchResultDTO): GroundedDishSource {
  return {
    dish_id: dish.id,
    dish_name: dish.name,
    restaurant_id: dish.restaurant_id,
    restaurant_name: dish.restaurant_name,
    city: dish.restaurant_city,
    cuisine: dish.restaurant_cuisine,
    price: dish.price,
    veg_type: dish.veg_type,
    allergens: dish.allergens,
    dish_rating: dish.rating,
    restaurant_rating: dish.restaurant_rating,
    estimated_eta_minutes: dish.estimated_eta_minutes,
    distance_km: dish.distance_km,
    similarity: 0,
    explanation: "Matched by catalog text search.",
  };
}

export function searchCatalogDishes(
  options: CatalogSearchOptions
): GroundedDishSource[] {
  const { profile } = options;
  const cityTerms = new Set(profile.city.toLowerCase().split(/\s+/));
  const queryTerms = getQueryTerms(options.query).filter((term) => !cityTerms.has(term));
  const sharedFilters = {
    city: profile.city,
    diet: profile.diet,
    exclude_allergens: profile.allergens,
    max_price: getEffectiveMaxPrice(options),
    open_only: true,
    limit: 100,
    user_lat: profile.lat ?? undefined,
    user_lng: profile.lng ?? undefined,
  };
  const candidates = new Map<string, DishSearchResultDTO>();

  for (const term of queryTerms.length > 0 ? queryTerms : [undefined]) {
    const matches = searchDishes({
      ...sharedFilters,
      query: term,
    });
    for (const dish of matches) candidates.set(dish.id, dish);
  }

  const availableRestaurantIds = new Set(
    searchRestaurants({
      city: profile.city,
      open_only: true,
      limit: 120,
    })
      .filter((restaurant) => restaurant.within_scheduled_hours)
      .map((restaurant) => restaurant.id)
  );
  const terms = new Set(queryTerms);
  const rankedDishes = [...candidates.values()].sort((left, right) => {
    const leftAvailable = availableRestaurantIds.has(left.restaurant_id) ? 1 : 0;
    const rightAvailable = availableRestaurantIds.has(right.restaurant_id) ? 1 : 0;
    if (leftAvailable !== rightAvailable) return rightAvailable - leftAvailable;

    const leftText = `${left.name} ${left.restaurant_cuisine}`.toLowerCase();
    const rightText = `${right.name} ${right.restaurant_cuisine}`.toLowerCase();
    const leftMatches = [...terms].filter((term) => leftText.includes(term)).length;
    const rightMatches = [...terms].filter((term) => rightText.includes(term)).length;
    if (leftMatches !== rightMatches) return rightMatches - leftMatches;

    if (left.rating !== right.rating) return right.rating - left.rating;
    if (left.restaurant_rating !== right.restaurant_rating) {
      return right.restaurant_rating - left.restaurant_rating;
    }
    return left.price - right.price || left.id.localeCompare(right.id);
  });

  return rankedDishes
    .slice(0, Math.min(Math.max(options.limit ?? 6, 1), 20))
    .map(toGroundedDish);
}
