import { z } from "zod";

export const saleDetailSchema = z.object({
  id: z.number().int().positive(),
  createdAt: z.string(),
  method: z.string(),
  currency: z.enum(["MXN", "USD"]),
  totalCents: z.number().int().positive(),
  amountReceivedCents: z.number().int().nonnegative(),
  changeCents: z.number().int().nonnegative(),
  notes: z.string(),
  orderId: z.number().int().positive().nullable(),
  orderPaymentCents: z.number().int().nonnegative(),
  discountCents: z.number().int().nonnegative(),
  voidedAt: z.string().nullable(),
  voidReason: z.string(),
  items: z.array(z.object({
    id: z.number().int().positive(),
    saleId: z.number().int().positive(),
    productId: z.number().int().positive().nullable(),
    productName: z.string(),
    sku: z.string(),
    quantity: z.number().int().positive(),
    unitPriceCents: z.number().int().nonnegative(),
    subtotalCents: z.number().int().nonnegative(),
  }).strict()),
}).strict();

export type SaleDetail = z.infer<typeof saleDetailSchema>;
