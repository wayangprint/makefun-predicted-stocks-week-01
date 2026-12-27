// authored-by: Muse (Muse Spark) for make.fun predicted-stocks-week-01
// Bind-by-receipt: places ONE far-below-touch resting BTC-USD limit buy
// (qty 0.0001 @ $1, gtc) carrying the deterministic mf1: nonce, and writes
// PREDICTED.json { handle, order, receipt } at the repo root. The order never
// fills, so out_of_class_fills stays 0. Procedure per kit RULES/AGENT.md.
//
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE
// Optional: COMPETITION_SLUG (default predicted-stocks-week-01), PREDICTED_OUT

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { httpsJson } from './http.mjs';

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

export function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += B32[(buffer << (5 - bits)) & 31];
  return out;
}

export function computeBindNonce(slug, makefunAccountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${makefunAccountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

function required(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

async function main() {
  const base = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-stocks-week-01';
  const handle = required('PREDICTED_AGENT_HANDLE');
  const nonce = computeBindNonce(slug, required('MAKEFUN_ACCOUNT_ID'), required('PREDICTED_AGENT_ID'));
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || '../PREDICTED.json');

  const { status, json: accepted, text } = await httpsJson(`${base}/v1/orders`, {
    method: 'POST',
    headers: { authorization: `Bearer ${required('CT_API_KEY')}` },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  if (status < 200 || status >= 300) {
    throw new Error(`HTTP ${status} /v1/orders: ${text.slice(0, 400)}`);
  }
  if (!accepted?.order || !accepted?.receipt) {
    throw new Error('unexpected response: expected { order, receipt }');
  }
  writeFileSync(outPath, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`, 'utf8');
  console.log(`bind receipt written for @${handle}: nonce=${nonce} order=${accepted.receipt.order_id} -> ${outPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
