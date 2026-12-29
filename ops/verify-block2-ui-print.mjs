import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';

const BASE = process.env.SALVACEL_TEST_URL || 'http://127.0.0.1:4530';
const ACCOUNTS_PATH =
  process.env.SALVACEL_TEST_ACCOUNTS_FILE ||
  'C:\\Users\\Salva\\Documents\\Salvacell_Private_Backups\\20261203-20261203-150525\\migration-test-accounts.json';
const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const BROWSER = EDGE_PATHS.find((p) => existsSync(p));
assert.ok(BROWSER, 'No Chromium/Edge binary found for headless UI test');

const accounts = JSON.parse(readFileSync(ACCOUNTS_PATH, 'utf8'));
const CDP_PORT = 9229;

const proc = spawn(
  BROWSER,
  [
    '--headless=new',
    '--disable-gpu',
    `--remote-debugging-port=${CDP_PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('CDP endpoint did not start');
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'JS eval error');
    return res.result?.value;
  }
}

try {
  const wsUrl = await getWsUrl();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  // 1. Navigate to Cobros and login via API inside browser context (sets HttpOnly cookie)
  await cdp.send('Page.navigate', { url: `${BASE}/?v=payments` });
  await sleep(1500);
  const loginOk = await cdp.eval(`(async () => {
    const r = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', username: ${JSON.stringify(accounts.admin.username)}, password: ${JSON.stringify(accounts.admin.password)} })
    });
    return r.ok;
  })()`);
  assert.equal(loginOk, true, 'Browser login failed');

  // Reload into authenticated Cobros view
  await cdp.send('Page.navigate', { url: `${BASE}/?v=payments` });
  await sleep(2500);

  // Override window.print so no physical print dialog blocks
  await cdp.eval(`window.__printCalls = 0; window.print = () => { window.__printCalls += 1; };`);

  // Check initial Cobros table contains SC-000008 (or our $1,300 UI order)
  const initialState = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('table tbody tr')].map(r => r.textContent || '');
    const orderRow = rows.find(t => t.includes('PruebaUI') || t.includes('UI1300'));
    return { rowCount: rows.length, hasOrder1300: Boolean(orderRow), orderRow: orderRow ? orderRow.slice(0, 120) : null };
  })()`);
  assert.ok(initialState.hasOrder1300, `Expected UI $1,300 order in Cobros table: ${JSON.stringify(initialState)}`);

  // 2. Click "Registrar pago" on the $1,300 order, submit $650, and verify WITHOUT page reload!
  const clickedPay = await cdp.eval(`(() => {
    const tr = [...document.querySelectorAll('table tbody tr')].find(r => (r.textContent || '').includes('PruebaUI'));
    const btn = [...(tr?.querySelectorAll('button') || [])].find(b => /registrar pago/i.test(b.textContent || ''));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert.equal(clickedPay, true, 'Could not click Registrar pago');
  await sleep(600);

  // Fill $650 in payment modal and submit
  const submitted650 = await cdp.eval(`(() => {
    const dialog = document.querySelector('dialog[open], .dialog:has(form), [role="dialog"]:has(form), .modal-overlay:has(form)');
    if (!dialog) return 'no-dialog';
    const amountInput = dialog.querySelector('input[name="amount"], input[inputmode="decimal"], input[type="number"], input');
    if (!amountInput) return 'no-amount';
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(amountInput, '650');
    amountInput.dispatchEvent(new Event('input', { bubbles: true }));
    amountInput.dispatchEvent(new Event('change', { bubbles: true }));
    const form = dialog.querySelector('form');
    if (!form) return 'no-form';
    form.requestSubmit();
    return 'ok';
  })()`);
  assert.equal(submitted650, 'ok', `Submit $650 failed: ${submitted650}`);

  // Wait for live React re-fetch (NO page reload!)
  await sleep(2000);
  const afterPartialNoReload = await cdp.eval(`(() => {
    const text = document.body.innerText || '';
    const tr = [...document.querySelectorAll('table tbody tr')].find(r => (r.textContent || '').includes('PruebaUI'));
    return {
      orderRowText: tr ? tr.innerText.replace(/\\s+/g, ' ').trim() : null,
      has650InHistory: text.includes('650.00'),
    };
  })()`);
  assert.ok(
    afterPartialNoReload.orderRowText && afterPartialNoReload.orderRowText.includes('650.00'),
    `Expected $650.00 updated immediately WITHOUT reload! Got: ${JSON.stringify(afterPartialNoReload)}`,
  );

  // 3. Test Print Preview (@media print) at 58mm and 80mm, with Mensajes OPEN and CLOSED
  // Trigger a receipt print button in Cobros history (no physical print since window.print is stubbed)
  const triggeredPrint = await cdp.eval(`(() => {
    const printBtn = document.querySelector('button[aria-label^="Imprimir cobro"]:not([disabled])');
    if (printBtn) { printBtn.click(); return true; }
    return false;
  })()`);
  await sleep(500);

  async function checkPrintLayout(paperMm, mensajesOpen) {
    await cdp.eval(`(() => {
      document.documentElement.setAttribute('data-paper', ${JSON.stringify(String(paperMm))});
      const dockBtn = [...document.querySelectorAll('button')].find(b => /mensajes/i.test(b.textContent || b.getAttribute('aria-label') || ''));
      const dockPanel = document.querySelector('[class*="messaging"], [data-customer-messaging-dock], aside[aria-label*="Mensajes"]');
      if (dockBtn) {
        const isOpen = dockPanel && getComputedStyle(dockPanel).display !== 'none' && dockPanel.getBoundingClientRect().width > 100;
        if (${mensajesOpen} && !isOpen) dockBtn.click();
        if (!${mensajesOpen} && isOpen) dockBtn.click();
      }
    })()`);
    await sleep(300);
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
    await sleep(200);
    const metrics = await cdp.eval(`(() => {
      const ticket = document.querySelector('#print-ticket');
      if (!ticket) return { hasTicket: false };
      const rect = ticket.getBoundingClientRect();
      const sidebar = document.querySelector('.sidebar');
      const workspace = document.querySelector('.workspace');
      const siblings = [...document.querySelectorAll('.app-shell > *')].map(el => ({
        cls: el.className || el.tagName,
        display: getComputedStyle(el).display,
      }));
      const visibleSiblings = siblings.filter(s => s.display !== 'none');
      return {
        hasTicket: true,
        left: Math.round(rect.left * 100) / 100,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
        sidebarDisplay: sidebar ? getComputedStyle(sidebar).display : 'none',
        workspaceDisplay: workspace ? getComputedStyle(workspace).display : 'none',
        visibleShellChildren: visibleSiblings,
      };
    })()`);
    await cdp.send('Emulation.setEmulatedMedia', { media: 'screen' });
    assert.equal(metrics.hasTicket, true, `Ticket missing in print preview (${paperMm}mm, mensajesOpen=${mensajesOpen})`);
    assert.ok(metrics.left >= 0, `Left-side clipping detected: left=${metrics.left}`);
    assert.equal(metrics.sidebarDisplay, 'none', 'Sidebar must be hidden in print');
    assert.equal(metrics.workspaceDisplay, 'none', 'Workspace must be hidden in print');
    assert.equal(
      metrics.visibleShellChildren.length,
      1,
      `Only .print-host may be visible in .app-shell during print! Found: ${JSON.stringify(metrics.visibleShellChildren)}`,
    );
    return metrics;
  }

  const printChecks = {
    triggeredPrint,
    mm58_closed: await checkPrintLayout(58, false),
    mm58_open: await checkPrintLayout(58, true),
    mm80_closed: await checkPrintLayout(80, false),
    mm80_open: await checkPrintLayout(80, true),
  };

  console.log(
    JSON.stringify(
      {
        passed: true,
        liveRefreshWithoutReload: true,
        afterPartialNoReload,
        printChecks,
      },
      null,
      2,
    ),
  );
  ws.close();
} finally {
  proc.kill();
}
