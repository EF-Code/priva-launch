import { gatewayEnv, origin, route, reply } from '../services/hosted-testnet.mjs';
import { createConfiguredGateway, verifyArtifacts } from '../services/local-gateway.mjs';

let startup;
async function initialize() {
  const { PRIVA_ISSUER_SECRET, TELEGRAM_WEB_APP_KEY_HEX } = process.env;
  if (!PRIVA_ISSUER_SECRET || !TELEGRAM_WEB_APP_KEY_HEX) {
    verifyArtifacts(gatewayEnv.ZK_TELE_AUTH_ARTIFACTS_DIR);
    return null;
  }
  const { server } = await createConfiguredGateway({
    ...gatewayEnv, PRIVA_ISSUER_SECRET, TELEGRAM_WEB_APP_KEY_HEX,
  });
  return server.listeners('request')[0];
}

export default async function handler(req, res) {
  req.url = route(req, 'gateway');
  if (req.headers.origin && req.headers.origin !== origin) return reply(res, 403, { error: 'origin not allowed' });
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.writeHead(204);
    return res.end();
  }
  let handle;
  try {
    startup ??= initialize();
    handle = await startup;
  } catch {
    return reply(res, 503, { error: 'gateway startup validation failed' });
  }
  if (req.method === 'GET' && ['/healthz', '/readyz'].includes(req.url)) {
    return reply(res, handle || req.url === '/healthz' ? 200 : 503, {
      service: 'priva-gateway', network: 'testnet', configured: Boolean(handle), circuitVersion: 1,
      launchId: gatewayEnv.PRIVA_LAUNCH_ID, launchpadAddress: gatewayEnv.PRIVA_LAUNCHPAD_ADDRESS,
    });
  }
  if (req.method !== 'POST' || req.url !== '/v1/purchase-authorizations') return reply(res, 404, { error: 'not found' });
  if (!handle) return reply(res, 503, { error: 'proof issuance unavailable' });
  return handle(req, res);
}
