import { Router } from "express";
import { z } from "zod";
import {
  addToCart,
  clearCart,
  removeCartItem,
  updateCartItemQuantity,
  viewCart,
} from "../services/cartService.js";
import { requireAuth } from "../utils/auth.js";

export const cartRouter = Router();

cartRouter.use(requireAuth);

cartRouter.get("/", (req, res, next) => {
  try {
    const cart = viewCart(req.auth!.user.id, req.auth!.profile);
    res.status(200).json({ cart });
  } catch (err) {
    next(err);
  }
});

const addItemSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(50).optional().default(1),
  replace_cart: z.boolean().optional().default(false),
});

cartRouter.post("/items", (req, res, next) => {
  try {
    const parsed = addItemSchema.parse(req.body ?? {});
    const cart = addToCart(req.auth!.user.id, req.auth!.profile, parsed);
    res.status(200).json({ cart });
  } catch (err) {
    next(err);
  }
});

const updateItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

cartRouter.patch("/items/:dishId", (req, res, next) => {
  try {
    const parsed = updateItemSchema.parse(req.body ?? {});
    const cart = updateCartItemQuantity(
      req.auth!.user.id,
      req.auth!.profile,
      String(req.params.dishId),
      parsed.quantity
    );
    res.status(200).json({ cart });
  } catch (err) {
    next(err);
  }
});

cartRouter.delete("/items/:dishId", (req, res, next) => {
  try {
    const cart = removeCartItem(
      req.auth!.user.id,
      req.auth!.profile,
      String(req.params.dishId)
    );
    res.status(200).json({ cart });
  } catch (err) {
    next(err);
  }
});

cartRouter.delete("/", (req, res, next) => {
  try {
    const cart = clearCart(req.auth!.user.id, req.auth!.profile);
    res.status(200).json({ cart });
  } catch (err) {
    next(err);
  }
});
