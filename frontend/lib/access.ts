export const MESSAGING_PERMISSIONS = {
  read: "messaging.read",
  send: "messaging.send",
  teach: "messaging.teach",
  configure: "messaging.configure",
} as const;

export const MODULE_PERMISSIONS = {
  home: ["workshop.read"],
  summary: ["payments.write", "cash.write", "admin.manage"],
  finance: ["finance.read", "finance.write", "finance.personal.read", "finance.personal.write"],
  orders: ["orders.read", "orders.write", "repairs.write", "parts.write", "procurement.read", "procurement.write", "suppliers.read"],
  customers: ["customers.read", "customers.write"],
  quotes: ["orders.read", "orders.write", "repairs.write", "quotes.write"],
  payments: ["payments.write", "cash.write"],
  parts: ["parts.write", "procurement.read", "procurement.write", "suppliers.read"],
  pos: ["pos.write"],
  inventory: ["admin.manage"],
  suppliers: ["suppliers.read", "procurement.read", "procurement.write"],
  admin: ["admin.manage"],
  settings: ["settings.write", "users.manage", "backup.manage", "admin.manage", "messaging.configure", "messaging.teach"],
  messaging: ["messaging.read", "messaging.send", "messaging.teach", "messaging.configure"],
} as const;

export const DATA_PERMISSIONS = {
  orders: ["orders.read", "orders.write", "repairs.write"],
  customers: ["customers.read", "customers.write"],
  quotes: ["orders.read", "orders.write", "repairs.write", "quotes.write"],
  parts: ["parts.write", "procurement.read", "procurement.write", "suppliers.read"],
  suppliers: ["suppliers.read", "procurement.read", "procurement.write", "admin.manage"],
  procurement: ["procurement.read", "procurement.write"],
  payments: ["payments.write"],
  cash: ["cash.write"],
  inventory: ["pos.write", "admin.manage"],
  inventoryCost: ["procurement.write", "admin.manage"],
  pos: ["pos.write"],
  warranties: ["warranties.write", "admin.manage"],
  financeBusiness: ["finance.read", "finance.write"],
  financePersonal: ["finance.personal.read", "finance.personal.write"],
  messaging: ["messaging.read", "messaging.send", "messaging.teach", "messaging.configure"],
} as const;

export const ACTION_PERMISSIONS: Record<string, string> = {
  createCustomer: "customers.write", updateCustomer: "customers.write",
  createReception: "orders.write", createOrder: "orders.write", updateOrder: "orders.write", status: "orders.write", convertQuote: "orders.write", resolveOrder: "orders.write",
  createQuote: "quotes.write", updateQuote: "quotes.write", setQuoteClientPrice: "quotes.write",
  addPart: "parts.write", updatePart: "parts.write", createPartQuote: "parts.write", chooseSupplierResponse: "parts.write", closeSupplierPriceRequest: "parts.write", requestPrice: "parts.write", resolvePriceRequest: "parts.write",
  createWarrantyClaim: "warranties.write", updateWarrantyClaim: "warranties.write",
  payment: "payments.write", voidPayment: "payments.write",
  createSale: "pos.write", voidSale: "pos.write",
  recordCashOutflow: "cash.write", voidCashOutflow: "cash.write", createRecurringExpense: "cash.write", updateRecurringExpense: "cash.write", payRecurringOccurrence: "cash.write", closeCashDay: "cash.write",
  createSupplier: "admin.manage", updateSupplier: "admin.manage",
  createSupplierPriceRequest: "procurement.write", receiveSupplierResponse: "procurement.write", reviewSupplierInboundMessage: "procurement.write", createPurchaseOrder: "procurement.write", markPurchaseOrdered: "procurement.write", recordSupplierPayment: "procurement.write", receivePurchaseOrder: "procurement.write", cancelPurchaseOrder: "procurement.write", transferPurchasePartToInventory: "procurement.write", installPurchasedPart: "procurement.write",
  createProduct: "admin.manage", updateProduct: "admin.manage", adjustStock: "admin.manage",
  settings: "settings.write", configurePin: "settings.write", warrantyTerms: "settings.write", createBrand: "settings.write", updateBrand: "settings.write", createService: "settings.write", updateService: "settings.write", updateMethod: "settings.write",
  restoreBackup: "backup.manage", importHistoricalOrders: "backup.manage", importLegacyOrders: "backup.manage",
  unlock: "orders.sensitive", revealUnlock: "orders.sensitive",
  createFinancialAccount: "finance.write", createFinancialCategory: "finance.write", createFinancialDebt: "finance.write", createFinancialObligation: "finance.write", recordFinancialMovement: "finance.write", recordFinancialDebtPayment: "finance.write", reverseFinancialMovement: "finance.write",
};

export type WorkshopModule = keyof typeof MODULE_PERMISSIONS;
export type WorkshopDataScope = keyof typeof DATA_PERMISSIONS;

export function hasAnyPermission(permissions: readonly string[], required: readonly string[]): boolean {
  return permissions.includes("*") || required.some((permission) => permissions.includes(permission));
}

export function canViewModule(module: WorkshopModule, permissions: readonly string[]): boolean {
  return hasAnyPermission(permissions, MODULE_PERMISSIONS[module]);
}

export function canReadData(scope: WorkshopDataScope, permissions: readonly string[]): boolean {
  return hasAnyPermission(permissions, DATA_PERMISSIONS[scope]);
}
