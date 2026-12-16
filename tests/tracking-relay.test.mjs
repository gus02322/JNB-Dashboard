// Cloudflare Worker of cloudflare/tracking-relay.js, with a fictive upstream. Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare/tracking-relay.js';

function upstream(calls) {
  return async (url, init) => { calls.push([url, init.method]); return new Response('{"ac":[]}', { status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '480', 'set-cookie': 'x=1' } }); };
}

test('forwards the relay calls to the tracking API with the quota headers', async () => {
  const calls = []; globalThis.fetch = upstream(calls);
  for (const p of ['/v2/point/43.678/-79.625/250', '/v2/callsign/ACA801', '/v2/hex/c023c9']) {
    const r = await worker.fetch(new Request('https://w.test' + p), {});
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-ratelimit-remaining'), '480');
    assert.equal(r.headers.get('set-cookie'), null);
  }
  const r = await worker.fetch(new Request('https://w.test/api/0/routeset', { method: 'POST', body: '{"planes":[]}' }), {});
  assert.equal(r.status, 200);
  assert.deepEqual(calls.map(c => c[0]), ['https://api.adsb.lol/v2/point/43.678/-79.625/250', 'https://api.adsb.lol/v2/callsign/ACA801', 'https://api.adsb.lol/v2/hex/c023c9', 'https://api.adsb.lol/api/0/routeset']);
});

test('refuses anything else, and a wrong key when RELAY_KEY is set', async () => {
  const calls = []; globalThis.fetch = upstream(calls);
  assert.equal((await worker.fetch(new Request('https://w.test/v2/all'), {})).status, 404);
  assert.equal((await worker.fetch(new Request('https://w.test/v2/callsign/../../x'), {})).status, 404);
  assert.equal((await worker.fetch(new Request('https://w.test/v2/callsign/ACA801'), { RELAY_KEY: 's' })).status, 403);
  const ok = await worker.fetch(new Request('https://w.test/v2/callsign/ACA801', { headers: { 'x-relay-key': 's' } }), { RELAY_KEY: 's' });
  assert.equal(ok.status, 200);
  assert.equal(calls.length, 1);
});
