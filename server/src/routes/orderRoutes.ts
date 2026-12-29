import { Router } from "express";
import { z } from "zod";
import {
  cancelOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from "../services/orderService.js";
import { requireAuth } from "../utils/auth.js";

export const orderRouter = Router();

orderRouter.use(requireAuth);

const previewSchema = z.object({
  delivery_address: z.string().min(1).optional(),
  high_value_ack_id: z.string().min(1).optional(),
});

orderRouter.post("/preview", (req, res, next) => {
  try {
    const parsed = previewSchema.parse(req.body ?? {});
    const preview = previewOrder(req.auth!.user.id, req.auth!.profile, parsed);
    res.status(200).json({ preview });
  } catch (err) {
    next(err);
  }
});

const placeOrderSchema = z.object({
  confirmation_id: z.string().min(1, "confirmation_id from preview_order is required."),
});

orderRouter.post("/", (req, res, next) => {
  try {
    const parsed = placeOrderSchema.parse(req.body ?? {});
    const order = placeOrder(
      req.auth!.user.id,
      req.auth!.profile,
      parsed.confirmation_id
    );
    res.status(201).json({ order });
  } catch (err) {
    next(err);
  }
});

orderRouter.get("/", (req, res, next) => {
  try {
    const orders = listOrders(req.auth!.user.id);
    res.status(200).json({ count: orders.length, orders });
  } catch (err) {
    next(err);
  }
});

orderRouter.get("/:id", (req, res, next) => {
  try {
    const order = trackOrder(req.auth!.user.id, String(req.params.id));
    res.status(200).json({ order });
  } catch (err) {
    next(err);
  }
});

const cancelSchema = z.object({
  reason: z.string().max(300).optional(),
});

orderRouter.post("/:id/cancel", (req, res, next) => {
  try {
    const parsed = cancelSchema.parse(req.body ?? {});
    const order = cancelOrder(req.auth!.user.id, String(req.params.id), parsed.reason);
    res.status(200).json({ order });
  } catch (err) {
    next(err);
  }
});
