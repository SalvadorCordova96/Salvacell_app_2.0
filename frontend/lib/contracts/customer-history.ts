import { z } from "zod";
import { orderStatusSchema } from "@/shared/contracts/orders";

export const customerHistoryKindSchema = z.enum(["orders", "sales"]);
export const customerHistoryQuerySchema = z.object({
  kind: customerHistoryKindSchema,
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export const customerHistoryCursorSchema = z.object({
  createdAt: z.string().max(80),
  id: z.number().int().positive(),
  filterHash: z.string().length(64),
}).strict();

export const orderHistoryItemSchema = z.object({
  id: z.number().int().positive(),
  createdAt: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string(),
  customerId: z.number().int().positive(),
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
  repairTypes: z.array(z.string()),
}).strict();

export const saleHistoryItemSchema = z.object({
  id: z.number().int().positive(),
  customerId: z.number().int().positive(),
  createdAt: z.string(),
  totalCents: z.number().int(),
  currency: z.enum(["MXN", "USD"]),
  voidedAt: z.string().nullable(),
  items: z.array(z.object({ productName: z.string(), quantity: z.number().int() }).strict()),
}).strict();

export const customerHistoryPageSchema = z.object({
  kind: customerHistoryKindSchema,
  items: z.array(z.union([orderHistoryItemSchema, saleHistoryItemSchema])),
  total: z.number().int().nonnegative(),
  nextCursor: z.string().max(512).nullable(),
}).strict();

export type CustomerHistoryKind = z.infer<typeof customerHistoryKindSchema>;
export type CustomerHistoryQuery = z.infer<typeof customerHistoryQuerySchema>;
export type CustomerHistoryPage = z.infer<typeof customerHistoryPageSchema>;
export type CustomerOrderHistoryItem = z.infer<typeof orderHistoryItemSchema>;
export type CustomerSaleHistoryItem = z.infer<typeof saleHistoryItemSchema>;
