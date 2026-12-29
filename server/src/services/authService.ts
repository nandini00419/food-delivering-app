import crypto from "node:crypto";
import { config } from "../config.js";
import { getDb, runInTransaction } from "../db/index.js";
import type { DietType, UserProfile, UserRecord } from "../types.js";
import {
  generateBearerToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from "../utils/auth.js";
import { AppError } from "../utils/errors.js";
import { getDefaultCoordsForCity } from "../utils/geo.js";
import { normalizeAllergens, normalizeDiet } from "../utils/safety.js";

function issueToken(userId: string, label: string): string {
  const db = getDb();
  const rawToken = generateBearerToken();
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + config.tokenTtlDays * 24 * 60 * 60 * 1000
  ).toISOString();

  db.prepare(
    `
    INSERT INTO api_tokens (token_hash, user_id, label, expires_at, revoked_at, created_at)
    VALUES (?, ?, ?, ?, NULL, ?)
    `
  ).run(tokenHash, userId, label, expiresAt, now.toISOString());

  return rawToken;
}

function normalizeCity(raw?: string | null): string {
  const trimmed = (raw ?? "Bengaluru").trim();
  if (!trimmed) return "Bengaluru";
  return trimmed
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export interface SignupInput {
  email: string;
  password: string;
  name: string;
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number | null;
  default_address?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export function signupUser(input: SignupInput): {
  token: string;
  user: UserRecord;
  profile: UserProfile;
} {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const diet: DietType = input.diet ? normalizeDiet(input.diet) : "nonveg";
  const allergens = normalizeAllergens(input.allergens);
  const city = normalizeCity(input.city);
  const coords =
    input.lat != null && input.lng != null
      ? { lat: input.lat, lng: input.lng }
      : getDefaultCoordsForCity(city);

  const db = getDb();
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as
    | { id: string }
    | undefined;
  if (existing) {
    throw new AppError(
      409,
      "EMAIL_EXISTS",
      `An account with email "${email}" already exists.`
    );
  }

  const userId = `usr_${crypto.randomUUID()}`;
  const nowIso = new Date().toISOString();
  const passwordHash = hashPassword(input.password);
  const defaultAddress =
    input.default_address?.trim() || `${city} City Center, India`;

  const result = runInTransaction((tx) => {
    tx.prepare(
      `
      INSERT INTO users (id, email, password_hash, name, is_eval, created_at)
      VALUES (?, ?, ?, ?, 0, ?)
      `
    ).run(userId, email, passwordHash, name, nowIso);

    tx.prepare(
      `
      INSERT INTO user_profiles (
        user_id, diet, allergens_json, city, budget, default_address, lat, lng, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
    ).run(
      userId,
      diet,
      JSON.stringify(allergens),
      city,
      input.budget ?? null,
      defaultAddress,
      coords?.lat ?? null,
      coords?.lng ?? null,
      nowIso
    );

    const token = generateBearerToken();
    const tokenHash = hashToken(token);
    const expiresAt = new Date(
      Date.now() + config.tokenTtlDays * 24 * 60 * 60 * 1000
    ).toISOString();

    tx.prepare(
      `
      INSERT INTO api_tokens (token_hash, user_id, label, expires_at, revoked_at, created_at)
      VALUES (?, ?, 'web', ?, NULL, ?)
      `
    ).run(tokenHash, userId, expiresAt, nowIso);

    return { token };
  });

  return {
    token: result.token,
    user: { id: userId, email, name, is_eval: false, created_at: nowIso },
    profile: {
      user_id: userId,
      diet,
      allergens,
      city,
      budget: input.budget ?? null,
      default_address: defaultAddress,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
      updated_at: nowIso,
    },
  };
}

export function loginUser(input: { email: string; password: string }): {
  token: string;
  user: UserRecord;
  profile: UserProfile;
} {
  const email = input.email.trim().toLowerCase();
  const db = getDb();

  const row = db
    .prepare(
      `
      SELECT
        u.id, u.email, u.password_hash, u.name, u.is_eval, u.created_at,
        p.diet, p.allergens_json, p.city, p.budget, p.default_address, p.lat, p.lng, p.updated_at
      FROM users u
      JOIN user_profiles p ON p.user_id = u.id
      WHERE u.email = ?
      `
    )
    .get(email) as
    | {
        id: string;
        email: string;
        password_hash: string;
        name: string;
        is_eval: number;
        created_at: string;
        diet: DietType;
        allergens_json: string;
        city: string;
        budget: number | null;
        default_address: string | null;
        lat: number | null;
        lng: number | null;
        updated_at: string;
      }
    | undefined;

  if (!row || !verifyPassword(input.password, row.password_hash)) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  const token = issueToken(row.id, "web");

  return {
    token,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      is_eval: row.is_eval === 1,
      created_at: row.created_at,
    },
    profile: {
      user_id: row.id,
      diet: row.diet,
      allergens: JSON.parse(row.allergens_json) as string[],
      city: row.city,
      budget: row.budget,
      default_address: row.default_address,
      lat: row.lat,
      lng: row.lng,
      updated_at: row.updated_at,
    },
  };
}

export function revokeToken(tokenHash: string): void {
  const db = getDb();
  db.prepare(
    "UPDATE api_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL"
  ).run(new Date().toISOString(), tokenHash);
}

export interface EvalTokenInput {
  diet: string;
  allergens?: string[];
  city?: string;
  budget?: number | null;
  default_address?: string | null;
  lat?: number | null;
  lng?: number | null;
}

/**
 * Dynamically creates a fresh eval user + profile + Bearer token usable for both
 * Commerce REST endpoints and the /mcp Streamable HTTP endpoint.
 */
export function createEvalUserAndToken(input: EvalTokenInput): {
  token: string;
  user: UserRecord;
  profile: UserProfile;
} {
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const city = normalizeCity(input.city);
  const coords =
    input.lat != null && input.lng != null
      ? { lat: input.lat, lng: input.lng }
      : getDefaultCoordsForCity(city);

  const userId = `eval_${crypto.randomUUID()}`;
  const email = `${userId}@twiggy.local`;
  const name = `Eval User (${city}, ${diet})`;
  const nowIso = new Date().toISOString();
  const passwordHash = hashPassword(crypto.randomBytes(24).toString("hex"));
  const defaultAddress =
    input.default_address?.trim() || `${city} Default Delivery Address`;
  const budget = input.budget ?? null;

  const { token } = runInTransaction((tx) => {
    tx.prepare(
      `
      INSERT INTO users (id, email, password_hash, name, is_eval, created_at)
      VALUES (?, ?, ?, ?, 1, ?)
      `
    ).run(userId, email, passwordHash, name, nowIso);

    tx.prepare(
      `
      INSERT INTO user_profiles (
        user_id, diet, allergens_json, city, budget, default_address, lat, lng, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
    ).run(
      userId,
      diet,
      JSON.stringify(allergens),
      city,
      budget,
      defaultAddress,
      coords?.lat ?? null,
      coords?.lng ?? null,
      nowIso
    );

    const rawToken = generateBearerToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(
      Date.now() + config.tokenTtlDays * 24 * 60 * 60 * 1000
    ).toISOString();

    tx.prepare(
      `
      INSERT INTO api_tokens (token_hash, user_id, label, expires_at, revoked_at, created_at)
      VALUES (?, ?, 'eval', ?, NULL, ?)
      `
    ).run(tokenHash, userId, expiresAt, nowIso);

    return { token: rawToken };
  });

  return {
    token,
    user: { id: userId, email, name, is_eval: true, created_at: nowIso },
    profile: {
      user_id: userId,
      diet,
      allergens,
      city,
      budget,
      default_address: defaultAddress,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
      updated_at: nowIso,
    },
  };
}

export interface UpdateProfileInput {
  name?: string;
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number | null;
  default_address?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export function updateUserProfile(
  userId: string,
  currentProfile: UserProfile,
  input: UpdateProfileInput
): UserProfile {
  const db = getDb();
  const diet = input.diet !== undefined ? normalizeDiet(input.diet) : currentProfile.diet;
  const allergens =
    input.allergens !== undefined
      ? normalizeAllergens(input.allergens)
      : currentProfile.allergens;
  const city = input.city !== undefined ? normalizeCity(input.city) : currentProfile.city;
  const budget = input.budget !== undefined ? input.budget : currentProfile.budget;
  const defaultAddress =
    input.default_address !== undefined
      ? input.default_address?.trim() || null
      : currentProfile.default_address;

  let lat = input.lat !== undefined ? input.lat : currentProfile.lat;
  let lng = input.lng !== undefined ? input.lng : currentProfile.lng;
  if (input.city !== undefined && input.lat === undefined && input.lng === undefined) {
    const cityCoords = getDefaultCoordsForCity(city);
    lat = cityCoords?.lat ?? lat;
    lng = cityCoords?.lng ?? lng;
  }

  const nowIso = new Date().toISOString();

  runInTransaction((tx) => {
    if (input.name !== undefined && input.name.trim().length > 0) {
      tx.prepare("UPDATE users SET name = ? WHERE id = ?").run(input.name.trim(), userId);
    }
    tx.prepare(
      `
      UPDATE user_profiles
      SET diet = ?, allergens_json = ?, city = ?, budget = ?, default_address = ?, lat = ?, lng = ?, updated_at = ?
      WHERE user_id = ?
      `
    ).run(
      diet,
      JSON.stringify(allergens),
      city,
      budget,
      defaultAddress,
      lat,
      lng,
      nowIso,
      userId
    );
  });

  const updated = db
    .prepare(
      `
      SELECT user_id, diet, allergens_json, city, budget, default_address, lat, lng, updated_at
      FROM user_profiles
      WHERE user_id = ?
      `
    )
    .get(userId) as {
    user_id: string;
    diet: DietType;
    allergens_json: string;
    city: string;
    budget: number | null;
    default_address: string | null;
    lat: number | null;
    lng: number | null;
    updated_at: string;
  };

  return {
    user_id: updated.user_id,
    diet: updated.diet,
    allergens: JSON.parse(updated.allergens_json) as string[],
    city: updated.city,
    budget: updated.budget,
    default_address: updated.default_address,
    lat: updated.lat,
    lng: updated.lng,
    updated_at: updated.updated_at,
  };
}
