#!/usr/bin/env node

/**
 * Priva proof gateway.
 *
 * Local mode remains loopback-only. Render mode is an explicit production-like
 * testnet deployment profile for a managed host that terminates HTTPS; it
 * binds to the platform port, requires an HTTPS CORS origin, and still refuses
 * to start without real operator-supplied Telegram/issuer policy. The issuer
 * secret and bot token are read from the process environment and are never
 * returned by an endpoint or written to logs.
 */

import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AdmissionBudget } from '../vendor/zk-tele-runtime/dist/gateway/rate-limit.js';
import { shutdownGateway } from '../vendor/zk-tele-runtime/dist/gateway/shutdown.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Address } from '@ton/core';
import { buildTonGroth16VerifierMessage, TON_GROTH16_VERIFY_OPCODE } from '../vendor/zk-tele-runtime/dist/sdk/ton.js';
import { ZkTeleAuthGateway } from '../vendor/zk-tele-runtime/dist/gateway/server.js';
import { assertFieldElement } from '../vendor/zk-tele-runtime/dist/sdk/poseidon.js';
import { NullifierDeriver, toBasechainAddressLimbs } from '../vendor/zk-tele-runtime/dist/sdk/experimental/priva.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultArtifactsDir = path.join(root, 'vendor', 'zk-tele-auth', 'artifacts');
const MAX_BODY_BYTES = 64 * 1024;
const MAX_UINT32 = 0xffff_ffff;

function decimal(name, value, { nonZero = false } = {}) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value) || (nonZero && value === '0')) {
    throw new Error(`${name} must be a canonical${nonZero ? ' non-zero' : ''} decimal.`);
  }
  return value;
}

function positiveSafeInteger(name, value, fallback) {
  const candidate = value == null || value === '' ? fallback : Number(value);
  if (!Number.isSafeInteger(candidate) || candidate <= 0 || candidate > MAX_UINT32) {
    throw new Error(`${name} must be an integer in 1..2^32-1.`);
  }
  return candidate;
}

function parseBoolean(value, fallback = false) {
  if (value == null || value === '') return fallback;
  if (value === '1' || value.toLowerCase() === 'true') return true;
  if (value === '0' || value.toLowerCase() === 'false') return false;
  throw new Error('PRIVA_REQUIRE_PREMIUM must be true/false or 1/0.');
}

function parseBasechainAddress(name, value) {
  try {
    const address = Address.parse(value);
    if (address.workChain !== 0) throw new Error(`${name} must use workchain 0.`);
    return address;
  } catch (error) {
    throw new Error(`${name} must be a canonical basechain TON address: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function loadConfig(env) {
  function required(name) {
    const value = env[name]?.trim();
    if (!value) throw new Error(name + ' is required.');
    return value;
  }
  const mode = env.PRIVA_GATEWAY_MODE?.trim();
  if (!['local', 'render'].includes(mode)) throw new Error('Set PRIVA_GATEWAY_MODE=local or render.');
  const publicMode = mode === 'render';

  const key = env.TELEGRAM_WEB_APP_KEY_HEX?.trim();
  if (key && (env.TELEGRAM_BOT_TOKEN?.trim() || !/^[a-f0-9]{64}$/.test(key))) {
    throw new Error('Provide a 32-byte lowercase hex Telegram Web App key or bot token, never both.');
  }
  const telegram = key ? { webAppDataKey: Buffer.from(key, 'hex') } : { botToken: required('TELEGRAM_BOT_TOKEN') };
  const expectedIssuerKeyHash = publicMode ? required('PRIVA_ISSUER_KEY_HASH') : env.PRIVA_ISSUER_KEY_HASH?.trim();
  const expectedAppDomainHash = publicMode ? required('PRIVA_APP_DOMAIN_HASH') : env.PRIVA_APP_DOMAIN_HASH?.trim();

  const launchpad = parseBasechainAddress('PRIVA_LAUNCHPAD_ADDRESS', required('PRIVA_LAUNCHPAD_ADDRESS'));
  const launchpadAddress = launchpad.toRawString();
  const launchId = required('PRIVA_LAUNCH_ID');
  if (launchId.length > 128) throw new Error('PRIVA_LAUNCH_ID must be at most 128 characters.');

  const issuerSecret = decimal('PRIVA_ISSUER_SECRET', required('PRIVA_ISSUER_SECRET'), { nonZero: true });
  assertFieldElement(BigInt(issuerSecret), 'PRIVA_ISSUER_SECRET');

  const appDomain = required('PRIVA_APP_DOMAIN').toLowerCase().trim();
  const launchIdHash = decimal('PRIVA_LAUNCH_ID_HASH', required('PRIVA_LAUNCH_ID_HASH'), { nonZero: true });
  assertFieldElement(BigInt(launchIdHash), 'PRIVA_LAUNCH_ID_HASH');

  const corsOrigin = env.PRIVA_CORS_ORIGIN?.trim() || 'http://localhost:5173';
  let parsedOrigin;
  try {
    parsedOrigin = new URL(corsOrigin);
  } catch {
    throw new Error('PRIVA_CORS_ORIGIN must be an absolute HTTP(S) origin.');
  }
  if (parsedOrigin.username || parsedOrigin.password || !['http:', 'https:'].includes(parsedOrigin.protocol) || parsedOrigin.pathname !== '/' || parsedOrigin.search || parsedOrigin.hash) {
    throw new Error('PRIVA_CORS_ORIGIN must be an origin without a path, query, or fragment.');
  }
  if (publicMode && parsedOrigin.protocol !== 'https:') throw new Error('Render gateway CORS origin must use HTTPS.');

  const host = env.PRIVA_GATEWAY_HOST?.trim() || (publicMode ? '0.0.0.0' : '127.0.0.1');
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (!publicMode && !loopback) throw new Error('The local gateway only binds to loopback addresses.');
  if (publicMode && host !== '0.0.0.0') throw new Error('Render gateway must bind to 0.0.0.0.');

  const port = Number(env.PRIVA_GATEWAY_PORT || env.PORT || (publicMode ? 10000 : 8787));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PRIVA_GATEWAY_PORT must be a valid TCP port.');

  return Object.freeze({
    telegram,
    expectedIssuerKeyHash,
    expectedAppDomainHash,
    mode,
    issuerSecret,
    appDomain,
    launchId,
    launchIdHash,
    launchpadAddress,
    launchpadLimbs: toBasechainAddressLimbs(launchpad),
    maxTokenAgeSec: positiveSafeInteger('PRIVA_MAX_TOKEN_AGE_SEC', env.PRIVA_MAX_TOKEN_AGE_SEC, 3600),
    maxAuthorizationTtlSec: positiveSafeInteger('PRIVA_MAX_AUTHORIZATION_TTL_SEC', env.PRIVA_MAX_AUTHORIZATION_TTL_SEC, 300),
    requirePremium: parseBoolean(env.PRIVA_REQUIRE_PREMIUM, false),
    corsOrigin: parsedOrigin.origin,
    host,
    port,
    artifactsDir: path.resolve(env.ZK_TELE_AUTH_ARTIFACTS_DIR?.trim() || defaultArtifactsDir),
    perMinute: positiveSafeInteger('PRIVA_REQUESTS_PER_MINUTE', env.PRIVA_REQUESTS_PER_MINUTE, 60),
    burst: positiveSafeInteger('PRIVA_REQUEST_BURST', env.PRIVA_REQUEST_BURST, 12),
  });
}

function readBody(request, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    let rejected = false;
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      if (rejected) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > limit) {
        rejected = true;
        const error = new Error('request body too large');
        error.statusCode = 413;
        reject(error);
        request.resume();
        return;
      }
      body += chunk;
    });
    request.on('end', () => {
      if (!rejected) resolve(body);
    });
    request.on('error', reject);
  });
}

function jsonResponse(response, status, payload) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(payload));
}

function setCors(request, response, origin) {
  const requestOrigin = request.headers.origin;
  if (requestOrigin && requestOrigin !== origin) return false;
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  response.setHeader('Vary', 'Origin');
  return true;
}

function requireString(name, value) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} is required.`);
  return value.trim();
}

function nonceToField(nonce) {
  if (!/^[a-f0-9]{64}$/.test(nonce)) throw new Error('clientNonce must be 32-byte lowercase hexadecimal.');
  const value = BigInt(`0x${nonce}`);
  if (!value) throw new Error('clientNonce must be non-zero.');
  assertFieldElement(value, 'clientNonce');
  return value.toString();
}

function authorizationExpiry(body, now, maxTtl) {
  const raw = body.expiryEpoch == null ? now + maxTtl : Number(body.expiryEpoch);
  if (!Number.isSafeInteger(raw) || raw <= now || raw - now > maxTtl) {
    throw new Error('expiryEpoch must be in the configured local authorization window.');
  }
  return raw;
}

function splitProofMessage(message) {
  const payload = message.beginParse();
  if (payload.loadUint(32) !== TON_GROTH16_VERIFY_OPCODE) throw new Error('Unexpected Groth16 message opcode.');
  const proof = payload.loadRef();
  const publicInputs = payload.loadRef();
  payload.endParse();
  if (proof.bits.length !== 0 || proof.refs.length !== 3) throw new Error('Generated proof cell has an invalid shape.');
  if (publicInputs.bits.length === 0 && publicInputs.refs.length === 0) throw new Error('Generated public-input cell is empty.');
  return { proof, publicInputs };
}

async function authorize(body, config, gateway, signal) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('request body must be a JSON object.');
  requireString('initData', body.initData);
  const initData = body.initData;
  if (initData.length > 32768) throw new Error('initData exceeds 32 KiB.');
  if (body.operation !== 'BUY') throw new Error('only BUY authorizations are supported.');
  if (body.circuitVersion !== 1 && body.circuitVersion !== 'priva_purchase_auth/v1') throw new Error('unsupported purchase circuit version.');
  if (requireString('launchId', body.launchId) !== config.launchId) throw new Error('launchId does not match local gateway policy.');

  const launchpad = parseBasechainAddress('launchpadAddress', requireString('launchpadAddress', body.launchpadAddress));
  if (launchpad.toRawString() !== config.launchpadAddress) throw new Error('launchpadAddress does not match local gateway policy.');
  const recipient = parseBasechainAddress('recipientAddress', requireString('recipientAddress', body.recipientAddress));
  const nonce = nonceToField(requireString('clientNonce', body.clientNonce));
  const now = Math.floor(Date.now() / 1000);
  const expiryEpoch = authorizationExpiry(body, now, config.maxAuthorizationTtlSec);
  const recipientLimbs = toBasechainAddressLimbs(recipient);

  const result = await gateway.handlePrivaPurchaseAuthorization(initData, {
    launchIdHash: config.launchIdHash,
    launchpadAddressHi: config.launchpadLimbs.addressHi,
    launchpadAddressLo: config.launchpadLimbs.addressLo,
    recipientAddressHi: recipientLimbs.addressHi,
    recipientAddressLo: recipientLimbs.addressLo,
    clientNonce: nonce,
    expiryEpoch,
    operation: 'BUY',
    circuitVersion: 1,
  }, signal);

  const message = await buildTonGroth16VerifierMessage(result.proofPayload);
  const { proof, publicInputs } = splitProofMessage(message);
  return Object.freeze({
    proof: proof.toBoc({ idx: false }).toString('base64'),
    publicInputs: publicInputs.toBoc({ idx: false }).toString('base64'),
    launchId: config.launchId,
    recipientAddress: body.recipientAddress,
    circuitVersion: 1,
    expiryEpoch,
  });
}

export function createLocalGatewayServer(config, gateway) {
  const budget = new AdmissionBudget(config.perMinute, config.burst);
  return http.createServer(async (request, response) => {
    if (!setCors(request, response, config.corsOrigin)) {
      jsonResponse(response, 403, { error: 'origin not allowed' });
      return;
    }
    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }
    if (request.method === 'GET' && request.url === '/healthz') {
      jsonResponse(response, 200, { service: 'priva-gateway', mode: config.mode, configured: true, circuitVersion: 1 });
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/purchase-authorizations') {
      jsonResponse(response, 404, { error: 'not found' });
      return;
    }
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return jsonResponse(response, 415, { error: 'application/json required' });
    }
    const wait = budget.take();
    if (wait) {
      response.setHeader('Retry-After', String(wait));
      return jsonResponse(response, 429, { error: 'rate limit exceeded' });
    }
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    try {
      const body = JSON.parse(await readBody(request));
      const result = await authorize(body, config, gateway, controller.signal);
      if (!response.destroyed) jsonResponse(response, 200, result);
    } catch (error) {
      if (response.destroyed) return;
      // Parser, address, and worker errors may contain untrusted request data.
      const message = error?.message || '';
      const status = error?.statusCode === 413 ? 413
        : message.startsWith('prover busy') ? 429
        : message.includes('timed out') ? 504
        : message.startsWith('prover worker') || message.startsWith('self-check') ? 503
        : message.startsWith('Invalid Telegram') ? 401 : 400;
      if (status === 429 || status === 503) response.setHeader('Retry-After', '1');
      jsonResponse(response, status, { error: status >= 500 ? 'prover unavailable' : 'authorization rejected' });
    }
  });
}

export function verifyArtifacts(dir) {
  // Compare the mounted files to independent pins from the runtime checkout.
  const manifest = JSON.parse(readFileSync(path.join(root, 'vendor/zk-tele-runtime/artifacts/manifest.json'), 'utf8'));
  const pins = manifest.circuits.priva_purchase_auth.runtimeFiles;
  const init = JSON.parse(readFileSync(path.join(root, 'deployment/testnet/reviewed-init.json'), 'utf8'));
  for (const name of ['priva_purchase_auth.wasm', 'priva_purchase_auth_final.zkey', 'priva_purchase_auth_vkey.json']) {
    const relative = 'priva_purchase_auth/' + name;
    const digest = createHash('sha256').update(readFileSync(path.join(dir, relative))).digest('hex');
    if (digest !== pins['artifacts/' + relative] ||
        (name.endsWith('_vkey.json') && digest !== init.circuit.verificationKeySha256)) {
      throw new Error('Priva circuit artifact hash mismatch: ' + name);
    }
  }
}

export async function createConfiguredGateway(env = process.env) {
  const config = loadConfig(env);
  if (config.expectedAppDomainHash && await NullifierDeriver.hashAppDomain(config.appDomain) !== config.expectedAppDomainHash) {
    throw new Error('Application domain does not match the expected commitment.');
  }
  verifyArtifacts(config.artifactsDir);
  const gateway = new ZkTeleAuthGateway({
    ...config.telegram,
    issuerSecret: config.issuerSecret,
    expectedIssuerKeyHash: config.expectedIssuerKeyHash,
    appDomain: config.appDomain,
    maxTokenAgeSec: config.maxTokenAgeSec,
    maxAuthorizationTtlSec: config.maxAuthorizationTtlSec,
    enableExperimentalPriva: true,
    requirePremium: config.requirePremium,
    maxConcurrentProofs: 2,
    maxQueueDepth: 2,
    artifactOpts: { artifactsDir: config.artifactsDir },
  });
  await gateway.verifyStartupPolicy();
  const server = createLocalGatewayServer(config, gateway);
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  return { server, port: config.port, host: config.host, shutdown: () => shutdownGateway(server, gateway, 35000) };
}

export async function startLocalGateway() {
  const { server, host, port, shutdown } = await createConfiguredGateway();
  server.listen(port, host, () => console.log(`Priva testnet gateway listening on ${host}:${port}`));
  let stopping;
  const stop = () => { stopping ??= shutdown().catch(() => { process.exitCode = 1; }); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await startLocalGateway();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
