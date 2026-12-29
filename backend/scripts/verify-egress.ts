import assert from 'node:assert/strict';
import {Socket} from 'node:net';
import {installNetworkGuard} from './network-guard';
installNetworkGuard(55432);
await assert.rejects(fetch('http://127.0.0.1:8787'),/outbound fetch disabled/);
for(const port of [5432,55433,8787,18789]) assert.throws(()=>new Socket().connect({host:'127.0.0.1',port}),/socket target blocked/);
assert.throws(()=>new Socket().connect({host:'localhost',port:55432}),/socket target blocked/);
console.log('Egress guard: fetch and 5 unauthorized socket destinations rejected synchronously before I/O.');
