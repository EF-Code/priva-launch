import assert from 'node:assert/strict';
import { beginCell } from '@ton/core';
import manifest from './fixtures/testnet-manifest.valid.json' with { type: 'json' };
import init from '../deployment/testnet/reviewed-init.json' with { type: 'json' };

// Run the actual form handlers in an isolated process with a delayed gateway.
// No network, real Telegram session, or wallet is involved.
const controls = new Map();
const buttons = [];
function node(tag) {
  const el = {
    events: {}, classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(type, handler) { this.events[type] = handler; },
    append() {}, replaceChildren() {}, setAttribute() {}, reset() {}, showModal() {}, close() {},
  };
  if (tag === 'button') buttons.push(el);
  return el;
}
function get(selector) {
  if (!controls.has(selector)) controls.set(selector, node());
  return controls.get(selector);
}
globalThis.document = { querySelector: get, querySelectorAll: () => [], createElement: node };
globalThis.window = { Telegram: { WebApp: {
  initData: 'synthetic-session', ready() {}, expand() {}, setHeaderColor() {}, setBackgroundColor() {},
} } };
globalThis.__PRIVA_TESTNET_MANIFEST__ = manifest;
const launch = {
  ...init.policy.saleTerms, remainingSaleUnits: init.policy.saleTerms.totalSaleUnits,
  launchpadAddress: manifest.launchpadAddress, id: 'test-sale', name: 'Sale', symbol: 'TEST',
  participants: 0, raisedTon: 0, state: 'active', ends: 'test window',
};
const requests = [];
globalThis.fetch = async function (url, options) {
  assert.equal(this, globalThis, 'browser fetch needs a valid receiver');
  if (url === manifest.indexerUrl + '/v1/launches') return Response.json({ launches: [launch] });
  assert.equal(url, manifest.gatewayUrl + '/v1/purchase-authorizations');
  const request = JSON.parse(options.body);
  return new Promise(resolve => requests.push(() => {
    const empty = beginCell().endCell();
    resolve(Response.json({
      launchId: request.launchId, recipientAddress: request.recipientAddress, circuitVersion: 1,
      expiryEpoch: Math.floor(Date.now() / 1000) + 250,
      proof: beginCell().storeRef(empty).storeRef(empty).storeRef(empty).endCell().toBoc().toString('base64'),
      publicInputs: beginCell().storeBit(true).endCell().toBoc().toString('base64'),
    }));
  }));
};
await import('../src/app.js');
await new Promise(resolve => setImmediate(resolve));
const { tonWallet } = await import('../src/ton-wallet.js');
const account = { address: manifest.launchpadAddress, chain: '-3' };
let sends = 0;
tonWallet.setConnector({ wallet: { account }, openModal() {}, sendTransaction() { sends++; } });
const open = () => buttons.find(el => el.textContent === 'Review purchase').events.click();
const submit = () => get('#purchaseForm').events.submit({ preventDefault() {} });
open();
assert.equal(get('#purchaseUnits').value, '2352942');
assert.equal(get('#purchaseUnits').max, '50000000');
assert.match(get('#purchaseQuote').textContent, /0\.25000007 TON/);
const previous = submit();
assert.equal(get('#purchaseUnits').disabled, true);
get('#purchaseDialog').events.cancel();
open();
const current = submit();
requests.shift()();
await previous;
assert.equal(get('#purchaseSubmit').disabled, true);
requests.shift()();
await current;
assert.equal(get('#purchaseSubmit').textContent, 'Approve in wallet');
assert.equal(sends, 0);
tonWallet.applyWallet({ account: { ...account, address: '0:' + 'ab'.repeat(32) } });
await submit();
assert.equal(sends, 0);
assert.equal(get('#purchaseUnits').disabled, false);
assert.equal(get('#purchaseSubmit').textContent, 'Request proof and review');
console.log('✓ purchase form isolates cancelled proofs and invalidates changed recipients');
