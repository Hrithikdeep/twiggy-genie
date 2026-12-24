// Thin HTTP layer: check login, parse input with zod, call a service, send JSON.
// All business rules live in the service files, so MCP tools can reuse them.
import { Router } from "express";
import type pg from "pg";
import { currentUserId, requireUser } from "../auth/require-user.js";
import { addItem, clearCart, getCart, setQuantity } from "./cart.js";
import { cancelOrder, createPreview, listOrders, placeOrder, trackOrder } from "./orders.js";
import { addItemSchema, placeOrderSchema, previewSchema, searchSchema, setQuantitySchema } from "./schemas.js";
import { getMenu, searchRestaurants } from "./search.js";

export function commerceRoutes(pool: pg.Pool): Router {
  const router = Router();
  const auth = requireUser(pool);

  router.get("/restaurants", auth, async (req, res) => {
    res.json(await searchRestaurants(pool, currentUserId(res), searchSchema.parse(req.query)));
  });

  router.get("/restaurants/:id/menu", auth, async (req, res) => {
    res.json(await getMenu(pool, currentUserId(res), String(req.params.id)));
  });

  router.get("/cart", auth, async (_req, res) => {
    res.json(await getCart(pool, currentUserId(res)));
  });

  router.post("/cart/items", auth, async (req, res) => {
    res.json(await addItem(pool, currentUserId(res), addItemSchema.parse(req.body)));
  });

  router.put("/cart/items/:dishId", auth, async (req, res) => {
    res.json(await setQuantity(pool, currentUserId(res), String(req.params.dishId), setQuantitySchema.parse(req.body)));
  });

  router.delete("/cart", auth, async (_req, res) => {
    res.json(await clearCart(pool, currentUserId(res)));
  });

  router.post("/orders/preview", auth, async (req, res) => {
    // The body is optional here ({} or { max_total }), so a missing body is {}.
    const body = previewSchema.parse(req.body ?? {});
    res.status(201).json(await createPreview(pool, currentUserId(res), body));
  });

  router.post("/orders", auth, async (req, res) => {
    res.status(201).json(await placeOrder(pool, currentUserId(res), placeOrderSchema.parse(req.body)));
  });

  router.get("/orders", auth, async (_req, res) => {
    res.json(await listOrders(pool, currentUserId(res)));
  });

  router.get("/orders/:id", auth, async (req, res) => {
    res.json(await trackOrder(pool, currentUserId(res), String(req.params.id)));
  });

  router.post("/orders/:id/cancel", auth, async (req, res) => {
    res.json(await cancelOrder(pool, currentUserId(res), String(req.params.id)));
  });

  return router;
}
