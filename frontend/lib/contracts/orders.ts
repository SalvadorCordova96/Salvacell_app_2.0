import { z } from "zod";

export const orderStatusSchema = z.enum([
  "nueva", "proceso", "esperando_refaccion", "terminada", "entregada", "cancelada",
]);

export const orderSortSchema = z.enum(["date", "client", "due", "status"]);
export const orderDirectionSchema = z.enum(["asc", "desc"]);

export const orderListQuerySchema = z.object({
  status: orderStatusSchema.optional(),
  query: z.string().trim().max(120).default(""),
  dueOnly: z.enum(["true", "false"]).default("false").transform(value => value === "true"),
  sort: orderSortSchema.default("date"),
  direction: orderDirectionSchema.default("desc"),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export const orderCursorSchema = z.object({
  sort: orderSortSchema,
  direction: orderDirectionSchema,
  filterHash: z.string().length(64),
  id: z.number().int().positive(),
  value: z.union([z.string().max(160), z.number().int()]),
  secondValue: z.string().max(160).optional(),
}).strict();

export const orderListItemSchema = z.object({
  id: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string(),
  customerId: z.number().int().positive().nullable(),
  brand: z.string(),
  model: z.string(),
  problem: z.string(),
  repairType: z.string(),
  currency: z.enum(["MXN", "USD"]),
  serviceCents: z.number().int(),
  partsCents: z.number().int(),
  reviewCents: z.number().int(),
  revision: z.number().int().nonnegative(),
  totalCents: z.number().int(),
  paidCents: z.number().int(),
  depositCents: z.number().int(),
  dueCents: z.number().int(),
  status: orderStatusSchema,
  legacyOrderNumber: z.string().nullable(),
  promisedDate: z.string().nullable(),
}).strict();

export const orderDetailSchema = orderListItemSchema.extend({
  notes: z.string(),
  customerTotalCents: z.number().int().nullable(),
  reviewUsdCents: z.number().int(),
  applyReview: z.number().int(),
  exchangeRate: z.number().nullable(),
  quoteId: z.number().int().positive().nullable(),
  legacyOrderDate: z.string().nullable(),
  legacyStatus: z.string().nullable(),
  imei: z.string(),
  accessoriesLeft: z.string(),
  physicalCondition: z.string(),
  technician: z.string(),
  warrantyDays: z.number().int().nonnegative(),
  deliveredAt: z.string().nullable(),
  cancelReason: z.string(),
}).strict();

export const orderPageSchema = z.object({
  items: z.array(orderListItemSchema),
  total: z.number().int().nonnegative(),
  statusCounts: z.record(orderStatusSchema, z.number().int().nonnegative()),
  nextCursor: z.string().max(512).nullable(),
}).strict();

export const orderDueSummarySchema = z.object({
  MXN: z.object({ amountCents: z.number().int(), orderCount: z.number().int().nonnegative() }).strict(),
  USD: z.object({ amountCents: z.number().int(), orderCount: z.number().int().nonnegative() }).strict(),
}).strict();

export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type OrderSort = z.infer<typeof orderSortSchema>;
export type OrderDirection = z.infer<typeof orderDirectionSchema>;
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;
export type OrderCursor = z.infer<typeof orderCursorSchema>;
export type OrderListItem = z.infer<typeof orderListItemSchema>;
export type OrderDetail = z.infer<typeof orderDetailSchema>;
export type OrderPage = z.infer<typeof orderPageSchema>;
export type OrderDueSummary = z.infer<typeof orderDueSummarySchema>;
