// Keep the original issuer namespace stable across hosting changes. Browser
// CORS is separate from the contract's immutable appDomainHash.
import init from '../deployment/testnet/reviewed-init.json' with { type: 'json' };
import observed from '../deployment/testnet/observed-deployments.json' with { type: 'json' };
import metadata from '../docs/testnet/v1/metadata.json' with { type: 'json' };

export const origin = 'https://priva-launch-testnet.vercel.app';
const { policy } = init;
const terms = policy.saleTerms;
const common = {
  PRIVA_CORS_ORIGIN: origin,
  PRIVA_LAUNCHPAD_ADDRESS: observed.launchpad.address,
  PRIVA_LAUNCH_ID: 'priva-testnet-fixed-v1-20260812',
};
export const indexerEnv = {
  ...common,
  PRIVA_INDEXER_MODE: 'render',
  PRIVA_LAUNCH_NAME: metadata.name,
  PRIVA_LAUNCH_SYMBOL: metadata.symbol,
  PRIVA_LAUNCH_ENDS: 'Controlled testnet window',
  PRIVA_IDENTITY_CAP_NANOTON: terms.identityCapNanoTon,
  PRIVA_PRICE_NANOTON: terms.priceNanoTonPerSaleUnit,
  PRIVA_TOTAL_SALE_UNITS: terms.totalSaleUnits,
  PRIVA_REFUND_GAS_RESERVE_NANOTON: terms.refundGasReserveNanoTon,
  PRIVA_MINT_MESSAGE_VALUE_NANOTON: terms.mintMessageValueNanoTon,
};
export const gatewayEnv = {
  ...common,
  PRIVA_GATEWAY_MODE: 'render',
  PRIVA_APP_DOMAIN: 'ef-code.github.io',
  PRIVA_ISSUER_KEY_HASH: policy.issuerKeyHash,
  PRIVA_APP_DOMAIN_HASH: policy.appDomainHash,
  PRIVA_LAUNCH_ID_HASH: policy.launchIdHash,
  PRIVA_MAX_TOKEN_AGE_SEC: policy.maxTokenAgeSec,
  PRIVA_MAX_AUTHORIZATION_TTL_SEC: policy.maxAuthorizationTtlSec,
  PRIVA_REQUIRE_PREMIUM: String(policy.requirePremium),
  ZK_TELE_AUTH_ARTIFACTS_DIR: 'vendor/zk-tele-runtime/artifacts',
};

export function route(request, service) {
  const url = new URL(request.url, origin);
  const prefix = '/' + service + '/';
  if (url.pathname.startsWith(prefix)) return url.pathname.slice(prefix.length - 1);
  return '/' + (url.searchParams.get('route') || '');
}

export function reply(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
