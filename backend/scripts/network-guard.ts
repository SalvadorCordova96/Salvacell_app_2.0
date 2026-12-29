import { Socket } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
export function installNetworkGuard(allowedPort: number) {
  globalThis.fetch = async () => { throw new Error('Isolation: outbound fetch disabled.'); };
  const originalConnect = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: any[]) {
    const first = args[0];
    const options = Array.isArray(first) ? first[0] : first;
    const port = typeof options === 'object' ? Number(options.port) : Number(options);
    const host = typeof options === 'object' ? options.host : args[1];
    if (host !== '127.0.0.1' || port !== allowedPort) throw new Error('Isolation: outbound socket target blocked.');
    return (originalConnect as any).apply(this, args);
  } as typeof Socket.prototype.connect;
  syncBuiltinESMExports();
}
