import { z } from "zod";

export const paymentListQuerySchema = z.object({
  query: z.string().trim().max(120).default(""),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  orderId: z.coerce.number().int().positive().optional(),
}).strict();

export const paymentListItemSchema = z.object({
  id: z.number().int().positive(),
  orderId: z.number().int().positive(),
  amountCents: z.number().int().positive(),
  kind: z.string(),
  method: z.string(),
  notes: z.string(),
  createdAt: z.string(),
  currency: z.enum(["MXN", "USD"]),
  firstName: z.string(),
  lastName: z.string(),
  brand: z.string(),
  model: z.string(),
  voidedAt: z.string().nullable(),
  voidReason: z.string(),
}).strict();

export const paymentCursorSchema = z.object({ id: z.number().int().positive(), filterHash: z.string().length(64) }).strict();

export const paymentPageSchema = z.object({
  items: z.array(paymentListItemSchema),
  total: z.number().int().nonnegative(),
  nextCursor: z.string().max(512).nullable(),
}).strict();

export type PaymentListQuery = z.infer<typeof paymentListQuerySchema>;
export type PaymentListItem = z.infer<typeof paymentListItemSchema>;
export type PaymentCursor = z.infer<typeof paymentCursorSchema>;
export type PaymentPage = z.infer<typeof paymentPageSchema>;
