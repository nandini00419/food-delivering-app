import { Router } from "express";
import { z } from "zod";
import {
  getCatalogMeta,
  getMenu,
  getRestaurantById,
  searchDishes,
  searchRestaurants,
} from "../services/catalogService.js";
import type { DietType, VegType } from "../types.js";
import { optionalAuth, requireAuth } from "../utils/auth.js";
import { normalizeDiet } from "../utils/safety.js";
import { searchCatalogDishes } from "../services/catalogSearchService.js";

export const catalogRouter = Router();

const catalogSearchSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  limit: z.number().int().min(1).max(20).optional(),
  max_price: z.number().nonnegative().optional(),
});

function parseOptionalNumber(val: unknown): number | undefined {
  if (typeof val !== "string" || val.trim() === "") return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

function parseOptionalBool(val: unknown): boolean | undefined {
  if (typeof val !== "string") return undefined;
  const lower = val.trim().toLowerCase();
  if (lower === "true" || lower === "1") return true;
  if (lower === "false" || lower === "0") return false;
  return undefined;
}

function parseCsvList(val: unknown): string[] | undefined {
  if (typeof val !== "string" || val.trim() === "") return undefined;
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

catalogRouter.get("/meta", (_req, res) => {
  res.status(200).json(getCatalogMeta());
});

catalogRouter.get("/restaurants", optionalAuth, (req, res, next) => {
  try {
    const city =
      typeof req.query.city === "string" ? req.query.city : req.auth?.profile.city;
    const restaurants = searchRestaurants({
      city,
      cuisine: typeof req.query.cuisine === "string" ? req.query.cuisine : undefined,
      query: typeof req.query.query === "string" ? req.query.query : undefined,
      open_only: parseOptionalBool(req.query.open_only) ?? true,
      max_price_band: parseOptionalNumber(req.query.max_price_band),
      min_rating: parseOptionalNumber(req.query.min_rating),
      lat: parseOptionalNumber(req.query.lat) ?? req.auth?.profile.lat ?? undefined,
      lng: parseOptionalNumber(req.query.lng) ?? req.auth?.profile.lng ?? undefined,
      limit: parseOptionalNumber(req.query.limit),
    });
    res.status(200).json({ count: restaurants.length, restaurants });
  } catch (err) {
    next(err);
  }
});

catalogRouter.get("/restaurants/:id", optionalAuth, (req, res, next) => {
  try {
    const coords =
      req.auth?.profile.lat != null && req.auth?.profile.lng != null
        ? { lat: req.auth.profile.lat, lng: req.auth.profile.lng }
        : null;
    const restaurant = getRestaurantById(String(req.params.id), coords);
    res.status(200).json({ restaurant });
  } catch (err) {
    next(err);
  }
});

catalogRouter.get("/restaurants/:id/menu", optionalAuth, (req, res, next) => {
  try {
    const vegRaw = typeof req.query.veg_type === "string" ? req.query.veg_type : undefined;
    const vegType: VegType | undefined =
      vegRaw === "veg" || vegRaw === "egg" || vegRaw === "nonveg" ? vegRaw : undefined;
    const dietRaw = typeof req.query.diet === "string" ? req.query.diet : undefined;
    const diet: DietType | undefined = dietRaw ? normalizeDiet(dietRaw) : undefined;

    const menu = getMenu({
      restaurant_id: String(req.params.id),
      query: typeof req.query.query === "string" ? req.query.query : undefined,
      veg_type: vegType,
      jain_only: parseOptionalBool(req.query.jain_only),
      exclude_allergens: parseCsvList(req.query.exclude_allergens),
      min_spice: parseOptionalNumber(req.query.min_spice),
      max_spice: parseOptionalNumber(req.query.max_spice),
      max_price: parseOptionalNumber(req.query.max_price),
      max_prep_minutes: parseOptionalNumber(req.query.max_prep_minutes),
      max_eta_minutes: parseOptionalNumber(req.query.max_eta_minutes),
      diet,
      respect_profile: parseOptionalBool(req.query.respect_profile) ?? false,
      profile_diet: req.auth?.profile.diet,
      profile_allergens: req.auth?.profile.allergens,
      user_lat: parseOptionalNumber(req.query.lat) ?? req.auth?.profile.lat ?? undefined,
      user_lng: parseOptionalNumber(req.query.lng) ?? req.auth?.profile.lng ?? undefined,
    });

    res.status(200).json(menu);
  } catch (err) {
    next(err);
  }
});

catalogRouter.get("/dishes/search", optionalAuth, (req, res, next) => {
  try {
    const dietRaw = typeof req.query.diet === "string" ? req.query.diet : undefined;
    const respectProfile = parseOptionalBool(req.query.respect_profile) ?? false;
    const diet: DietType | undefined = dietRaw
      ? normalizeDiet(dietRaw)
      : respectProfile
        ? req.auth?.profile.diet
        : undefined;

    const queryAllergens = parseCsvList(req.query.exclude_allergens) ?? [];
    const excludeAllergens = respectProfile
      ? [...queryAllergens, ...(req.auth?.profile.allergens ?? [])]
      : queryAllergens;

    const dishes = searchDishes({
      city: typeof req.query.city === "string" ? req.query.city : req.auth?.profile.city,
      cuisine: typeof req.query.cuisine === "string" ? req.query.cuisine : undefined,
      query: typeof req.query.query === "string" ? req.query.query : undefined,
      diet,
      jain_only: parseOptionalBool(req.query.jain_only),
      exclude_allergens: excludeAllergens,
      min_spice: parseOptionalNumber(req.query.min_spice),
      max_spice: parseOptionalNumber(req.query.max_spice),
      max_price: parseOptionalNumber(req.query.max_price),
      max_eta_minutes: parseOptionalNumber(req.query.max_eta_minutes),
      open_only: parseOptionalBool(req.query.open_only) ?? true,
      user_lat: parseOptionalNumber(req.query.lat) ?? req.auth?.profile.lat ?? undefined,
      user_lng: parseOptionalNumber(req.query.lng) ?? req.auth?.profile.lng ?? undefined,
      limit: parseOptionalNumber(req.query.limit),
    });

    catalogRouter.post("/dishes/semantic-search", requireAuth, async (req, res, next) => {
      try {
        const parsed = catalogSearchSchema.parse(req.body ?? {});
        const sources = searchCatalogDishes({
          query: parsed.query,
          profile: req.auth!.profile,
          limit: parsed.limit,
          max_price: parsed.max_price,
        });
        res.status(200).json({
          query: parsed.query,
          mode: "keyword",
          sources,
        });
      } catch (err) {
        next(err);
      }
    });

    res.status(200).json({ count: dishes.length, dishes });
  } catch (err) {
    next(err);
  }
});
