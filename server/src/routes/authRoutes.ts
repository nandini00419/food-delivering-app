import { Router } from "express";
import { z } from "zod";
import {
  createEvalUserAndToken,
  loginUser,
  revokeToken,
  signupUser,
  updateUserProfile,
} from "../services/authService.js";
import { requireAuth } from "../utils/auth.js";

export const authRouter = Router();

const evalTokenSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string()).optional().default([]),
  city: z.string().min(1).optional().default("Bengaluru"),
  budget: z.number().nonnegative().nullable().optional(),
  default_address: z.string().nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

/**
 * MANDATORY Grading Contract:
 * POST /api/eval/token
 * Creates a fresh user + profile in the DB and returns { token: "<bearer_token>" }.
 */
authRouter.post("/eval/token", (req, res, next) => {
  try {
    const parsed = evalTokenSchema.parse(req.body ?? {});
    const created = createEvalUserAndToken(parsed);
    res.status(200).json({
      token: created.token,
      user_id: created.user.id,
      profile: created.profile,
    });
  } catch (err) {
    next(err);
  }
});

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6, "Password must be at least 6 characters."),
  name: z.string().min(1, "Name is required."),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().min(1).optional(),
  budget: z.number().nonnegative().nullable().optional(),
  default_address: z.string().nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

authRouter.post("/auth/signup", (req, res, next) => {
  try {
    const parsed = signupSchema.parse(req.body ?? {});
    const result = signupUser(parsed);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post("/auth/login", (req, res, next) => {
  try {
    const parsed = loginSchema.parse(req.body ?? {});
    const result = loginUser(parsed);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

authRouter.post("/auth/logout", requireAuth, (req, res, next) => {
  try {
    revokeToken(req.auth!.tokenHash);
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/auth/me", requireAuth, (req, res) => {
  res.status(200).json({
    user: req.auth!.user,
    profile: req.auth!.profile,
  });
});

const updateProfileSchema = z.object({
  name: z.string().min(1).optional(),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().min(1).optional(),
  budget: z.number().nonnegative().nullable().optional(),
  default_address: z.string().nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

const handleProfileUpdate = (
  req: Parameters<typeof authRouter.put>[1] extends (
    req: infer R,
    ...args: never[]
  ) => unknown
    ? R
    : never,
  res: Parameters<typeof authRouter.put>[1] extends (
    req: never,
    res: infer S,
    ...args: never[]
  ) => unknown
    ? S
    : never,
  next: (err?: unknown) => void
) => {
  try {
    const parsed = updateProfileSchema.parse(req.body ?? {});
    const profile = updateUserProfile(req.auth!.user.id, req.auth!.profile, parsed);
    res.status(200).json({ profile });
  } catch (err) {
    next(err);
  }
};

authRouter.put("/profile", requireAuth, handleProfileUpdate);
authRouter.patch("/profile", requireAuth, handleProfileUpdate);
