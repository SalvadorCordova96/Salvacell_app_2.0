import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createOpenClawChannelAdapter } from '../backend/integrations/customer-whatsapp/openclaw-adapter.ts';

const TOKEN_FILE =
  process.env.OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE ||
  'C:\\Users\\Salva\\Documents\\Salvacell_Private_Backups\\openclaw-native-token';
const RPC_URL = process.env.OPENCLAW_ADMIN_RPC_URL || 'http://127.0.0.1:18789/api/v1/admin/rpc';
const SEND_URL = process.env.OPENCLAW_CUSTOMER_SEND_URL || 'http://127.0.0.1:18789/api/v1/salvacel/customer-send';
const token = readFileSync(TOKEN_FILE, 'utf8').trim();

// 1. Bridge status proof (read-only)
const bridgeRes = await fetch('http://127.0.0.1:18789/api/v1/salvacel/bridge-status', {
  headers: { Authorization: `Bearer ${token}` },
});
assert.equal(bridgeRes.status, 200, `bridge-status expected 200, got ${bridgeRes.status}`);
const bridgeJson = await bridgeRes.json();
assert.equal(bridgeJson?.salvacelBridge?.outboundBridgeOnly, true, 'outboundBridgeOnly must be true');

// 2. Unauthorized check (must reject without token)
const unauthRes = await fetch(RPC_URL, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 'unauth-1', method: 'channels.status', params: {} }),
});
assert.equal(unauthRes.status, 401, `Expected 401 without token, got ${unauthRes.status}`);

// 3. Disallowed RPC method check (must reject with 403)
const forbidRes = await fetch(RPC_URL, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 'forbid-1', method: 'config.set', params: {} }),
});
assert.equal(forbidRes.status, 403, `Expected 403 for disallowed method, got ${forbidRes.status}`);

// 4. Real "Consultar estado" through Salvacel's OpenClawChannelAdapter (read-only, no linking/sending!)
const adapter = createOpenClawChannelAdapter({
  env: {
    ...process.env,
    OPENCLAW_ADMIN_RPC_URL: RPC_URL,
    OPENCLAW_CUSTOMER_SEND_URL: SEND_URL,
    OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE: TOKEN_FILE,
    SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE: TOKEN_FILE,
    SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE: TOKEN_FILE,
  },
});
const status = await adapter.getStatus({ accountId: 'default' });
assert.ok(status && typeof status.state === 'string', 'Expected valid ChannelStatus');

console.log(
  JSON.stringify(
    {
      passed: true,
      mode: 'real_readonly_status',
      bridgeStatus200: true,
      outboundBridgeOnly: bridgeJson.salvacelBridge.outboundBridgeOnly,
      unauthBlocked401: true,
      disallowedMethodBlocked403: true,
      channelState: status.state,
      autoReplyBlocked: status.autoReplyBlocked,
      connectedPhoneRedacted: Boolean(status.connectedPhone),
    },
    null,
    2,
  ),
);
