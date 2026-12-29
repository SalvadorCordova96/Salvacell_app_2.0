import './load-config.mjs';
process.env.SALVACEL_ALLOW_PRODUCTION_DB = '1';
process.env.OPENCLAW_ADMIN_RPC_URL = process.env.OPENCLAW_ADMIN_RPC_URL || 'http://127.0.0.1:18789/api/v1/admin/rpc';
process.env.OPENCLAW_CUSTOMER_SEND_URL = process.env.OPENCLAW_CUSTOMER_SEND_URL || 'http://127.0.0.1:18789/api/v1/salvacel/customer-send';
process.env.OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE =
  process.env.OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE || 'C:\\Users\\Salva\\Documents\\Salvacell_Private_Backups\\openclaw-native-token';
process.env.SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE =
  process.env.SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE || 'C:\\Users\\Salva\\Documents\\Salvacell_Private_Backups\\openclaw-native-token';
process.env.SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE =
  process.env.SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE || 'C:\\Users\\Salva\\Documents\\Salvacell_Private_Backups\\openclaw-native-token';
process.env.OPENCLAW_HOOK_TOKEN_FILE =
  process.env.OPENCLAW_HOOK_TOKEN_FILE || 'C:\\Users\\Salva\\Documents\\Salvacell_Private_Backups\\openclaw-native-token';
process.env.SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE =
  process.env.SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE || 'C:\\Users\\Salva\\Documents\\Codex\\2026-10-10\\despliegalo-en-una-area-segura-y\\outputs\\Salvacel-local\\.local-secrets\\salvacel_customer_ai_callback_token';
process.env.OPENCLAW_HOOK_URL = process.env.OPENCLAW_HOOK_URL || 'http://127.0.0.1:18789/hooks/agent';
process.env.OPENCLAW_CUSTOMER_AGENT_ID = process.env.OPENCLAW_CUSTOMER_AGENT_ID || 'main';
process.env.SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR =
  process.env.SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR || 'C:\\Users\\Salva\\Desktop\\Salvacell_App\\openclaw\\state\\workspace';
import { createServer } from 'node:http';
import { readdirSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerChannelPort, registerReplyRuntimePort } from '../shared/customer-messaging/ports';
import { createCustomerReplyRuntimeAdapter } from '../agent/customer-messaging';
import { createOpenClawChannelAdapter } from '../integrations/customer-whatsapp/openclaw-adapter';

registerChannelPort(createOpenClawChannelAdapter());

registerReplyRuntimePort(
  createCustomerReplyRuntimeAdapter({
    defaultKind: 'openclaw',
    openclawHookUrl: process.env.OPENCLAW_HOOK_URL,
    openclawHookTokenFile: process.env.OPENCLAW_HOOK_TOKEN_FILE,
    openclawCustomerAgentId: process.env.OPENCLAW_CUSTOMER_AGENT_ID,
    workspaceDir: process.env.SALVACEL_CUSTOMER_AGENT_WORKSPACE_DIR,
  }),
);

const base = resolve('app/api');
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(resolve(dir, e.name)) : e.name === 'route.ts' ? [resolve(dir, e.name)] : [],
  );
}
const routes = walk(base)
  .map((file) => {
    const parts = relative(base, file).split(sep).slice(0, -1);
    const names: string[] = [];
    const pattern = '/api/' + parts.map((p) => (p.startsWith('[') ? (names.push(p.slice(1, -1)), '([^/]+)') : p)).join('/');
    return { file, names, pattern: new RegExp('^' + pattern + '/?$'), dynamic: names.length };
  })
  .sort((a, b) => a.dynamic - b.dynamic);

const port = Number(process.env.SALVACEL_BACKEND_PORT || 4531);
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const route = routes.find((r) => r.pattern.test(url.pathname));
    let response: Response;
    if (!route) {
      response = Response.json({ error: 'Ruta no encontrada.' }, { status: 404 });
    } else {
      const module = await import(pathToFileURL(route.file).href);
      const handler = module[req.method || 'GET'];
      if (!handler) {
        response = Response.json({ error: 'Método no permitido.' }, { status: 405 });
      } else {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 14_000_000) throw new Error('Request too large');
          chunks.push(chunk);
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
        }
        const request = new Request(url, {
          method: req.method,
          headers,
          ...(!['GET', 'HEAD'].includes(req.method || 'GET') ? { body: Buffer.concat(chunks) } : {}),
        });
        const match = url.pathname.match(route.pattern)!;
        const params = Object.fromEntries(route.names.map((key, i) => [key, decodeURIComponent(match[i + 1])]));
        response = await handler(request, { params: Promise.resolve(params) });
      }
    }
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error('Request failed:', error instanceof Error ? error.message : 'Unknown error');
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'No se pudo procesar la solicitud.' }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Salvacell production backend listening on http://127.0.0.1:${port} (PGPORT=${process.env.PGPORT}, DB=${process.env.PGDATABASE})`);
});
