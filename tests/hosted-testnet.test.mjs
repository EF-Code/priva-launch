import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { parseTestnetManifest, requireTestnetPurchases, getDeploymentStatus } from '../src/deployment-config.js';
import { PrivaGatewayClient } from '../src/gateway-client.js';
import manifest from '../deployment/testnet/reviewed-manifest.json' with { type: 'json' };
import { NullifierDeriver } from '../vendor/zk-tele-runtime/dist/sdk/nullifier.js';
import { origin, gatewayEnv, indexerEnv } from '../services/hosted-testnet.mjs';
import indexer from '../api/indexer.mjs';
import gateway from '../api/gateway.mjs';

// This test runs in its own process. Never use a real Telegram or issuer credential.
delete process.env.PRIVA_ISSUER_SECRET;
delete process.env.TELEGRAM_WEB_APP_KEY_HEX;
const config = parseTestnetManifest(manifest);
assert.equal(gatewayEnv.PRIVA_LAUNCHPAD_ADDRESS, config.launchpadAddress);
assert.equal(indexerEnv.PRIVA_LAUNCH_ID, gatewayEnv.PRIVA_LAUNCH_ID);
assert.equal(await NullifierDeriver.hashAppDomain(new URL(origin).hostname), gatewayEnv.PRIVA_APP_DOMAIN_HASH);
assert.equal(await NullifierDeriver.hashAppDomain(gatewayEnv.PRIVA_LAUNCH_ID), gatewayEnv.PRIVA_LAUNCH_ID_HASH);
assert.equal(getDeploymentStatus(config).enabled, false);
assert.throws(() => requireTestnetPurchases(config), /read-only/);
assert.throws(() => parseTestnetManifest({ ...manifest, access: 'unrestricted' }), /access restriction/);
const client = new PrivaGatewayClient({ endpoint: manifest.gatewayUrl, fetchImpl: assert.fail });
await assert.rejects(client.requestTestnetPurchaseAuthorization({}, config), /read-only/);
const server = http.createServer((req, res) => req.url.includes('indexer') ? indexer(req, res) : gateway(req, res));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const request = (path, opts) => fetch('http://127.0.0.1:' + server.address().port + path, opts);
  const live = await request('/gateway/healthz', { headers: { origin } });
  assert.equal(live.status, 200);
  assert.equal((await live.json()).configured, false);
  assert.equal((await request('/api/gateway?route=readyz')).status, 503);
  assert.equal((await request('/gateway/v1/purchase-authorizations', { method: 'POST', body: '{}' })).status, 503);
  assert.equal((await request('/gateway/healthz', { headers: { origin: 'https://invalid.test' } })).status, 403);
  assert.equal((await (await request('/indexer/healthz')).json()).chainConfigured, true);
  assert.equal((await request('/api/indexer?route=v1/purchases/abc')).status, 404);
  console.log('✓ Hosted gateway, indexer and read-only purchase gates');
} finally {
  server.close();
}
