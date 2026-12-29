import assert from 'node:assert/strict';
import { SimulatedChannelAdapter } from '../backend/integrations/customer-whatsapp/simulated-adapter.ts';

const adapter = new SimulatedChannelAdapter({ linkScenario: 'rotate_then_connect', qrTtlMs: 30_000 });

// 1. Initial status must be disconnected and autoReplyBlocked=true
const statusBefore = await adapter.getStatus({ accountId: 'default' });
assert.equal(statusBefore.state, 'disconnected');
assert.equal(statusBefore.autoReplyBlocked, true);

// 2. Start simulated QR linking session (no real WhatsApp!)
const qrSession1 = await adapter.startLink({ accountId: 'default', actorUserId: 1 });
assert.ok(['linking', 'qr_ready', 'pending_qr'].includes(qrSession1.status), `Unexpected status: ${qrSession1.status}`);
assert.ok(qrSession1.qrDataUrl && qrSession1.qrDataUrl.startsWith('data:image/svg+xml;base64,'), 'Expected synthetic SVG QR data URL');
const sid = qrSession1.linkSessionId || qrSession1.id;
assert.ok(sid);

// 3. Poll simulated QR session (rotates QR, never prints QR payload)
const qrSession2 = await adapter.getLinkStatus({ linkSessionId: sid, accountId: 'default', actorUserId: 1 });
assert.ok(['qr_ready', 'pending_qr', 'connected', 'linking'].includes(qrSession2.status));

// 4. Test expiry scenario
const expAdapter = new SimulatedChannelAdapter({ linkScenario: 'expire', qrTtlMs: 5_000 });
const expStart = await expAdapter.startLink({ accountId: 'default', actorUserId: 1 });
const expPoll = await expAdapter.getLinkStatus({ linkSessionId: expStart.linkSessionId || expStart.id, accountId: 'default', actorUserId: 1 });
assert.equal(expPoll.status, 'expired');

console.log(
  JSON.stringify(
    {
      passed: true,
      mode: 'simulated',
      initialState: statusBefore.state,
      autoReplyBlocked: statusBefore.autoReplyBlocked,
      qrGenerated: true,
      qrPayloadRedacted: true,
      pollStatus: qrSession2.status,
      expiryHandled: expPoll.status === 'expired',
    },
    null,
    2,
  ),
);
