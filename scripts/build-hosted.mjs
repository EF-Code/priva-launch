import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { origin } from '../services/hosted-testnet.mjs';
import { readManifest } from './check-testnet-manifest.cjs';
import init from '../deployment/testnet/reviewed-init.json' with { type: 'json' };
import observed from '../deployment/testnet/observed-deployments.json' with { type: 'json' };
import metadata from '../docs/testnet/v1/metadata.json' with { type: 'json' };

const candidate = 'deployment/testnet/reviewed-manifest.json';
const { manifest } = readManifest(candidate);
assert.equal(manifest.access, 'read-only');
assert.equal(manifest.sourceRevision, init.sourceRevision);
assert.equal(manifest.sourceRevision, observed.sourceRevision);
assert.equal(manifest.launchpadAddress, observed.launchpad.address);
assert.equal(manifest.jettonMinterAddress, observed.settlementMinter.address);
assert.equal(manifest.jettonMinterAddress, init.policy.saleTerms.jettonMinter);
assert.equal(manifest.codeHashes.launchpad, init.launchpadCodeSha256);
assert.equal(manifest.codeHashes.launchpad, observed.launchpad.codeCellHash);
assert.equal(manifest.codeHashes.settlementMinter, init.settlementMinterCodeSha256);
assert.equal(manifest.codeHashes.settlementMinter, observed.settlementMinter.codeCellHash);
assert.equal(manifest.codeHashes.jettonWallet, init.settlementMinterWalletCodeSha256);
assert.equal(manifest.codeHashes.jettonWallet, observed.settlementMinter.walletLibraryCellHash);
assert.equal(manifest.verifier.sourceSha256, init.verifier.sourceSha256);
assert.equal(manifest.circuit.verificationKeyHash, init.circuit.verificationKeySha256);
assert.equal(manifest.dex.kind, 'none');
assert.equal(manifest.gatewayUrl, origin + '/gateway');
assert.equal(manifest.indexerUrl, origin + '/indexer');
assert.equal(manifest.tonConnectManifestUrl, origin + '/tonconnect-manifest.json');
assert.equal(manifest.metadataUrl, origin + '/testnet/v1/metadata.json');
assert.equal(manifest.metadataUrl, observed.metadata.url);
assert.equal(manifest.tonConnectManifestUrl, observed.tonConnect.manifestUrl);
assert.equal(init.review.appDomain, new URL(origin).hostname);
execFileSync('npm', ['run', 'build'], {
  env: { ...process.env, PRIVA_TESTNET_MANIFEST_PATH: candidate, PRIVA_PAGES_BUILD: '0' }, stdio: 'inherit',
});
function writeJson(file, value) {
  writeFileSync('dist/' + file, JSON.stringify(value, null, 2) + '\n');
}
mkdirSync('dist/testnet/v1', { recursive: true });
mkdirSync('dist/docs', { recursive: true });
for (const name of ['RELEASE_READINESS.md', 'PROTOCOL_SPEC.md']) copyFileSync('docs/' + name, 'dist/docs/' + name);
copyFileSync('docs/testnet/v1/token.svg', 'dist/testnet/v1/token.svg');
copyFileSync(candidate, 'dist/testnet/v1/reviewed-manifest.json');
writeJson('tonconnect-manifest.json', { url: origin, name: 'Priva Testnet', iconUrl: origin + '/icon.png' });
writeJson('testnet/v1/metadata.json', { ...metadata, image: origin + '/testnet/v1/token.svg' });

for (const [file, digest] of [
  ['tonconnect-manifest.json', observed.tonConnect.manifestSha256],
  ['testnet/v1/metadata.json', observed.metadata.sha256],
]) {
  assert.equal(createHash('sha256').update(readFileSync('dist/' + file)).digest('hex'), digest, file);
}
