/**
 * Ops On Time tracking relay (Cloudflare Worker, free plan).
 *
 * The Google relay (apps-script/live-relay.gs) calls the tracking API through this Worker when its
 * ADSB_API_BASE script property holds the Worker URL. Cloudflare's addresses are not shared with every
 * Google Apps Script in the world, so the daily quota of the tracking API (about 500 calls per address)
 * is ours. Only the calls the relay makes are forwarded; the quota headers go back to the relay.
 *
 * Optional secret: Worker variable RELAY_KEY = the same value as the ADSB_API_KEY script property.
 * Without it, anyone who knows the Worker URL could spend our quota.
 */
const UPSTREAM = 'https://api.adsb.lol';
const PASS_HEADERS = ['content-type', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (env && env.RELAY_KEY && request.headers.get('x-relay-key') !== env.RELAY_KEY) return new Response('forbidden', { status: 403 });
    const get = request.method === 'GET' && /^\/v2\/(point\/-?[\d.]+\/-?[\d.]+\/\d+|callsign\/[A-Z0-9]{2,10}|hex\/[0-9a-f]{6})$/i.test(url.pathname);
    const post = request.method === 'POST' && url.pathname === '/api/0/routeset';
    if (!get && !post) return new Response('not found', { status: 404 });
    const up = await fetch(UPSTREAM + url.pathname, {
      method: request.method,
      headers: { 'content-type': 'application/json', 'user-agent': 'ops-on-time-relay' },
      body: post ? await request.text() : undefined,
    });
    const headers = new Headers();
    PASS_HEADERS.forEach(k => { const v = up.headers.get(k); if (v) headers.set(k, v); });
    return new Response(up.body, { status: up.status, headers });
  },
};
