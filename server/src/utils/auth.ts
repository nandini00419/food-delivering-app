import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { getDb } from "../db/index.js";
import type { AuthenticatedContext, DietType, UserProfile, UserRecord } from "../types.js";
import { AppError } from "./errors.js";

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexDigest] = parts;
  const expected = Buffer.from(hexDigest, "hex");
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function generateBearerToken(): string {
  return `twg_${crypto.randomBytes(32).toString("base64url")}`;
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

export function resolveAuthFromToken(rawToken: string): AuthenticatedContext {
  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();

  const row = db
    .prepare(
      `
      SELECT
        t.token_hash,
        t.expires_at,
        t.revoked_at,
        u.id AS user_id,
        u.email,
        u.name,
        u.is_eval,
        u.created_at,
        p.diet,
        p.allergens_json,
        p.city,
        p.budget,
        p.default_address,
        p.lat,
        p.lng,
        p.updated_at
      FROM api_tokens t
      JOIN users u ON u.id = t.user_id
      JOIN user_profiles p ON p.user_id = u.id
      WHERE t.token_hash = ?
      `
    )
    .get(tokenHash) as
    | {
        token_hash: string;
        expires_at: string;
        revoked_at: string | null;
        user_id: string;
        email: string;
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

  if (!row) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid or unknown Bearer token.");
  }
  if (row.revoked_at) {
    throw new AppError(401, "TOKEN_REVOKED", "This Bearer token has been revoked.");
  }
  if (row.expires_at <= nowIso) {
    throw new AppError(401, "TOKEN_EXPIRED", "This Bearer token has expired.");
  }

  const user: UserRecord = {
    id: row.user_id,
    email: row.email,
    name: row.name,
    is_eval: row.is_eval === 1,
    created_at: row.created_at,
  };

  const profile: UserProfile = {
    user_id: row.user_id,
    diet: row.diet,
    allergens: JSON.parse(row.allergens_json) as string[],
    city: row.city,
    budget: row.budget,
    default_address: row.default_address,
    lat: row.lat,
    lng: row.lng,
    updated_at: row.updated_at,
  };

  return { user, profile, tokenHash: row.token_hash };
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
    }
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(
        401,
        "AUTH_REQUIRED",
        "Missing Authorization header. Expected 'Bearer <token>'."
      );
    }
    req.auth = resolveAuthFromToken(token);
    next();
  } catch (err) {
    next(err);
  }
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = extractBearerToken(req);
    if (token) {
      req.auth = resolveAuthFromToken(token);
    }
    next();
  } catch (err) {
    next(err);
  }
}
