import { z } from "zod";
import { orderStatusSchema } from "@/shared/contracts/orders";

const currencyTotalsSchema = z.object({ MXN: z.object({ amountCents: z.number().int(), count: z.number().int().nonnegative() }).strict(), USD: z.object({ amountCents: z.number().int(), count: z.number().int().nonnegative() }).strict() }).strict();

export const homeSummarySchema = z.object({
  settings: z.object({ timezone: z.string(), overdueDays: z.number().int().nonnegative(), lowStockThreshold: z.number().int().nonnegative() }).strict(),
  orders: z.object({ readyCount: z.number().int().nonnegative(), readyDueMxn: z.number().int(), readyDueUsd: z.number().int(), overdueCount: z.number().int().nonnegative(), agedDebtCount: z.number().int().nonnegative(), todayCount: z.number().int().nonnegative(), urgent: z.array(z.object({ id: z.number().int().positive(), createdAt: z.string(), firstName: z.string(), lastName: z.string(), phone: z.string(), brand: z.string(), model: z.string(), currency: z.enum(["MXN", "USD"]), dueCents: z.number().int(), status: orderStatusSchema, promisedDate: z.string().nullable() }).strict()).max(8) }).strict(),
  pendingParts: z.number().int().nonnegative(),
  lowStock: z.number().int().nonnegative(),
  todayPayments: currencyTotalsSchema,
  todaySales: currencyTotalsSchema,
}).strict();

export type HomeSummary = z.infer<typeof homeSummarySchema>;
