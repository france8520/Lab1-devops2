// Step 5.6 "Break it on purpose" - local version (no Docker: stop/start the product-service process)
// usage (from the lab root, with nothing else on ports 3001-3003/8080): node tests/step-5.6-experiments.mjs
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.argv[2] || process.cwd();
const outFile = process.argv[3] || path.join(root, 'docs', 'step-5.6-results.md');
const GW = 'http://localhost:8080';
const procs = {};
const logs = {};
const out = [];
const md = (s = '') => { out.push(s); console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (d) => JSON.stringify(d);

function start(name) {
  logs[name] = logs[name] || [];
  const p = spawn(process.execPath, ['src/index.js'], { cwd: path.join(root, name), stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (b) => logs[name].push(b.toString()));
  p.stderr.on('data', (b) => logs[name].push(b.toString()));
  procs[name] = p;
}
function stop(name) {
  return new Promise((r) => { procs[name].once('exit', r); procs[name].kill(); });
}
async function waitUntil(url, want, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1000) }); if (want === 'up' ? r.ok : false) return; }
    catch { if (want === 'down') return; }
    await sleep(300);
  }
  throw new Error(`timeout waiting for ${url} ${want}`);
}
async function call(method, p, { token, body, headers = {}, base = GW } = {}) {
  const t0 = performance.now();
  const res = await fetch(base + p, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, ms: Math.round(performance.now() - t0), headers: res.headers };
}
const row = (label, r) => md(`| ${label} | ${r.status} | ${r.ms} ms | \`${short(r.data)}\` |`);
const tableHead = () => { md('| Request | HTTP | Time | Body |'); md('|---|---|---|---|'); };
const cartCircuit = async () => (await call('GET', '/health', { base: 'http://localhost:3002' })).data.productCircuit;
const stockOf = async (id) => (await call('GET', `/api/products/${id}`)).data.stock;

const PID = 1, QTY = 2;
try {
  for (const s of ['product-service', 'cart-service', 'order-service', 'gateway']) start(s);
  await waitUntil(`${GW}/health`, 'up');

  const alice = (await call('POST', '/auth/login', { body: { username: 'alice', password: 'alice123' } })).data.accessToken;
  await call('DELETE', '/api/cart', { token: alice });
  await call('POST', '/api/cart/items', { token: alice, body: { productId: PID, qty: QTY } });

  md('# Step 5.6 · Break it on purpose — results');
  md();
  md(`Run on ${new Date().toISOString()} · local processes (no Docker): "stop product-service" = kill its Node process.`);
  md(`Setup: alice's cart holds product ${PID} × ${QTY}. Gateway = ${GW}.`);

  // ---- 1
  md(); md('## 1. Stop Product Service, call /health, /api/cart, /api/orders'); md();
  await stop('product-service');
  await waitUntil('http://localhost:3001/health', 'down');
  tableHead();
  row('GET /health', await call('GET', '/health'));
  row('GET /api/cart', await call('GET', '/api/cart', { token: alice }));
  row('POST /api/orders', await call('POST', '/api/orders', { token: alice }));
  md(); md(`Cart Service's circuit to Product Service after step 1: **${await cartCircuit()}**`);

  // ---- 2
  md(); md('## 2. Call GET /api/cart 3 more times, then check the circuit'); md();
  tableHead();
  for (let i = 1; i <= 3; i++) row(`GET /api/cart #${i}`, await call('GET', '/api/cart', { token: alice }));
  const h2 = await call('GET', '/health', { base: 'http://localhost:3002' });
  md(); md(`\`GET localhost:3002/health\` → \`${short(h2.data)}\``);
  const fast = await call('GET', '/api/cart', { token: alice });
  md(); md(`Next GET /api/cart while OPEN → HTTP ${fast.status} in **${fast.ms} ms** · \`${short(fast.data)}\``);

  // ---- 3
  md(); md('## 3. Start Product Service, wait 10 s, call again'); md();
  start('product-service');
  await waitUntil('http://localhost:3001/health', 'up');
  md(`Circuit right after Product Service is back (before 10 s): **${await cartCircuit()}**`);
  await sleep(10000);
  const back = await call('GET', '/api/cart', { token: alice });
  md(); tableHead(); row('GET /api/cart (after 10 s)', back);
  md(); md(`Circuit after that call: **${await cartCircuit()}**`);

  // ---- 4
  md(); md('## 4. Order with X-Simulate-Payment: fail → stock must come back'); md();
  const s4before = await stockOf(PID);
  const pay = await call('POST', '/api/orders', { token: alice, headers: { 'x-simulate-payment': 'fail' } });
  const s4after = await stockOf(PID);
  tableHead(); row('POST /api/orders (payment fail)', pay);
  md(); md(`Stock of product ${PID}: before **${s4before}** → after **${s4after}** (${s4before === s4after ? 'restored by compensation ✔' : 'NOT restored ✘'})`);
  md(`Order ${pay.data.id}: status **${pay.data.status}**, failure_reason **${pay.data.failure_reason}**`);

  // ---- 5
  md(); md('## 5. POST /api/orders twice with the same Idempotency-Key'); md();
  const key = `exp5-${Date.now()}`;
  const s5before = await stockOf(PID);
  const o1 = await call('POST', '/api/orders', { token: alice, headers: { 'idempotency-key': key } });
  const o2 = await call('POST', '/api/orders', { token: alice, headers: { 'idempotency-key': key } });
  const s5after = await stockOf(PID);
  md(`Idempotency-Key: \`${key}\``); md();
  md('| Request | HTTP | Order id | Status | Idempotent-Replayed |'); md('|---|---|---|---|---|');
  md(`| 1st POST /api/orders | ${o1.status} | ${o1.data.id} | ${o1.data.status} | ${o1.headers.get('idempotent-replayed') || '-'} |`);
  md(`| 2nd POST /api/orders | ${o2.status} | ${o2.data.id} | ${o2.data.status} | ${o2.headers.get('idempotent-replayed') || '-'} |`);
  md(); md(`Same id: **${o1.data.id === o2.data.id ? 'yes ✔' : 'no ✘'}** · stock ${s5before} → ${s5after} (deducted once: ${s5before - s5after === QTY ? 'yes ✔' : 'no ✘'})`);

  // cleanup: give the stock back and leave the cart empty
  const c = await call('POST', `/api/orders/${o1.data.id}/cancel`, { token: alice });
  await call('DELETE', '/api/cart', { token: alice });
  md(); md(`Cleanup: order ${o1.data.id} cancelled (${c.data.status}), stock back to ${await stockOf(PID)}, cart emptied.`);
} catch (err) {
  console.error('EXPERIMENT ERROR:', err);
  for (const [n, l] of Object.entries(logs)) console.error(`## ${n}\n${l.join('').slice(-1500)}`);
  process.exitCode = 1;
} finally {
  writeFileSync(outFile, out.join('\n') + '\n');
  for (const p of Object.values(procs)) if (p.exitCode === null) p.kill();
}
