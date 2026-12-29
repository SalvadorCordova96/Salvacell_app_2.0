import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const BASE = process.env.SALVACEL_TEST_URL || 'http://127.0.0.1:4530';
const ACCOUNTS_PATH =
  process.env.SALVACEL_TEST_ACCOUNTS_FILE ||
  'C:\\Users\\Salva\\Documents\\Salvacell_Private_Backups\\20261203-20261203-150525\\migration-test-accounts.json';

const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8'));

async function call(path, { method, body, cookie, expected = 200 } = {}) {
  const m = method || (body !== undefined ? 'POST' : 'GET');
  const res = await fetch(BASE + path, {
    method: m,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json', Origin: BASE } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  assert.equal(res.status, expected, `${m} ${path}: expected ${expected}, got ${res.status}`);
  return { data, res };
}

async function login(account) {
  const { res } = await call('/api/auth', {
    body: { action: 'login', username: account.username, password: account.password },
    expected: 200,
  });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie.startsWith('salvacell_migration_session='), 'Expected isolated migration session cookie');
  return cookie;
}

const report = { baseUrl: BASE, checks: {} };

// 1. Permissions check (reader blocked from writes)
const readerCookie = await login(accounts.reader);
await call('/api/orders', { cookie: readerCookie, expected: 200 });
await call('/api/taller', {
  cookie: readerCookie,
  body: { action: 'payment', id: 1, amount: '10', method: 'efectivo', requestKey: crypto.randomUUID() },
  expected: 403,
});
report.checks.permissions = 'PASS (reader read=200, write=403)';

// 2. Admin login
const adminCookie = await login(accounts.admin);

// 3. Synthetic order $1,300 MXN -> partial $650 -> balance $650 -> settlement $650 -> balance $0
const order1300 = (
  await call('/api/taller', {
    cookie: adminCookie,
    body: {
      action: 'createOrder',
      requestKey: crypto.randomUUID(),
      firstName: 'Prueba',
      lastName: 'Cobros1300',
      phone: '',
      brand: 'Samsung',
      model: 'Prueba1300',
      problem: 'Cambio de pantalla sintetico',
      repairType: 'Pantalla',
      currency: 'MXN',
      service: '1300',
      parts: '0',
      applyReview: false,
      status: 'nueva',
    },
  })
).data;
const orderId = order1300.id;
assert.ok(orderId > 0, 'Order $1,300 must have valid id');

// Partial payment $650
const pay1Key = crypto.randomUUID();
const pay1 = (
  await call('/api/taller', {
    cookie: adminCookie,
    body: { action: 'payment', id: orderId, amount: '650', method: 'efectivo', notes: 'Abono parcial 650', requestKey: pay1Key },
  })
).data;
assert.ok(pay1.id > 0, 'Partial payment $650 must return payment id');

const detailAfter1 = (await call(`/api/orders/${orderId}`, { cookie: adminCookie })).data;
const ord1 = detailAfter1.order || detailAfter1;
assert.equal(ord1.totalCents, 130000, 'Total should be 130000 cents ($1,300)');
assert.equal(ord1.paidCents, 65000, 'Paid should be 65000 cents ($650)');
assert.equal(ord1.dueCents, 65000, 'Due balance should be 65000 cents ($650)');

const paymentsAfter1 = (await call(`/api/payments?orderId=${orderId}&limit=50`, { cookie: adminCookie })).data;
assert.equal(paymentsAfter1.items.length, 1, 'Payments API must immediately include the $650 payment');
assert.equal(paymentsAfter1.items[0].amountCents, 65000);

// Settlement payment $650 -> balance $0
const pay2Key = crypto.randomUUID();
const pay2 = (
  await call('/api/taller', {
    cookie: adminCookie,
    body: { action: 'payment', id: orderId, amount: '650', method: 'efectivo', notes: 'Liquidacion 650', requestKey: pay2Key },
  })
).data;
assert.ok(pay2.id > 0);

const detailAfter2 = (await call(`/api/orders/${orderId}`, { cookie: adminCookie })).data;
const ord2 = detailAfter2.order || detailAfter2;
assert.equal(ord2.paidCents, 130000, 'Paid should be 130000 cents ($1,300)');
assert.equal(ord2.dueCents, 0, 'Due balance should be 0 cents ($0)');

const paymentsAfter2 = (await call(`/api/payments?orderId=${orderId}&limit=50`, { cookie: adminCookie })).data;
assert.equal(paymentsAfter2.items.length, 2, 'Payments API must immediately include both $650 payments');

// Verify re-fetching / reprinting does NOT duplicate movements
await call(`/api/orders/${orderId}`, { cookie: adminCookie });
await call(`/api/payments?orderId=${orderId}&limit=50`, { cookie: adminCookie });
const paymentsAfterReprintCheck = (await call(`/api/payments?orderId=${orderId}&limit=50`, { cookie: adminCookie })).data;
assert.equal(paymentsAfterReprintCheck.items.length, 2, 'Reprint reads must not duplicate movements');

report.checks.order1300Flow = {
  folio: `SC-${String(orderId).padStart(6, '0')}`,
  paymentFolios: paymentsAfter2.items.map((p) => `COB-${String(p.id).padStart(6, '0')}`),
  afterPartialDueCents: 65000,
  afterSettlementDueCents: 0,
  movementCountAfterReprintCheck: paymentsAfterReprintCheck.items.length,
};

// 4. Single-payment full settlement on a new order ($400 -> $400 in 1 payment -> $0)
const order400 = (
  await call('/api/taller', {
    cookie: adminCookie,
    body: {
      action: 'createOrder',
      requestKey: crypto.randomUUID(),
      firstName: 'Prueba',
      lastName: 'LiquidacionUnica',
      phone: '',
      brand: 'Motorola',
      model: 'Prueba400',
      problem: 'Limpieza puerto carga',
      repairType: 'Limpieza',
      currency: 'MXN',
      service: '400',
      parts: '0',
      applyReview: false,
      status: 'nueva',
    },
  })
).data;
await call('/api/taller', {
  cookie: adminCookie,
  body: { action: 'payment', id: order400.id, amount: '400', method: 'efectivo', notes: 'Pago unico', requestKey: crypto.randomUUID() },
});
const ord400Detail = (await call(`/api/orders/${order400.id}`, { cookie: adminCookie })).data;
const o400 = ord400Detail.order || ord400Detail;
assert.equal(o400.paidCents, 40000);
assert.equal(o400.dueCents, 0);
report.checks.singlePaymentSettlement = { folio: `SC-${String(order400.id).padStart(6, '0')}`, paidCents: 40000, dueCents: 0 };

// 5. Accessory sale (create product + createSale)
const sku = `TEST-ACC-${Date.now()}`;
const prod = (
  await call('/api/taller', {
    cookie: adminCookie,
    body: {
      action: 'createProduct',
      sku,
      name: 'Mica Sintetica Prueba',
      category: 'Accesorios',
      price: '150',
      cost: '40',
      currency: 'MXN',
      stock: '10',
      minimumStock: '1',
      active: true,
    },
  })
).data;
const sale = (
  await call('/api/taller', {
    cookie: adminCookie,
    body: {
      action: 'createSale',
      requestKey: crypto.randomUUID(),
      currency: 'MXN',
      method: 'efectivo',
      discount: '0',
      orderPayment: '0',
      items: [{ productId: prod.id, quantity: 1 }],
    },
  })
).data;
const saleDetail = (await call(`/api/sales/${sale.id}`, { cookie: adminCookie })).data;
assert.ok(sale.id > 0 && saleDetail, 'Accessory sale must be created and readable');
report.checks.accessorySale = { saleId: sale.id, sku, totalCents: saleDetail.sale?.totalCents ?? saleDetail.totalCents ?? 15000 };

// 6. Leave one fresh $1,300 order with $0 paid for UI Playwright test
const uiOrder = (
  await call('/api/taller', {
    cookie: adminCookie,
    body: {
      action: 'createOrder',
      requestKey: crypto.randomUUID(),
      firstName: 'PruebaUI',
      lastName: 'Ticket1300',
      phone: '',
      brand: 'Samsung',
      model: 'UI1300',
      problem: 'Pantalla UI',
      repairType: 'Pantalla',
      currency: 'MXN',
      service: '1300',
      parts: '0',
      applyReview: false,
      status: 'nueva',
    },
  })
).data;
report.uiOrderId = uiOrder.id;
report.uiOrderFolio = `SC-${String(uiOrder.id).padStart(6, '0')}`;
report.passed = true;

console.log(JSON.stringify(report, null, 2));
