const assert = require('assert');

async function runPurchaseFlowTests() {
  const { beginCell } = await import('@ton/core');
  const { purchaseBounds, calculatePurchaseValue, createClientNonce, prepareTestnetPurchase } = await import('../src/purchase-flow.js');
  const address = 'EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c';
  const deployment = { mode: 'testnet', launchpadAddress: address, gatewayUrl: 'https://gateway.example.test' };
  const launch = {
    id: 'launch-1',
    launchpadAddress: address,
    priceNanoTonPerSaleUnit: '85000000',
    remainingSaleUnits: '1000',
    refundGasReserveNanoTon: '5000000',
    mintMessageValueNanoTon: '50000000',
  };
  const quote = calculatePurchaseValue({ launch, saleUnits: '10' });
  assert.equal(quote.maxValue, 850000000n);
  assert.equal(quote.value, 855000000n);
  const terms = require('../deployment/testnet/reviewed-init.json').policy.saleTerms;
  const reviewed = { ...terms, remainingSaleUnits: terms.totalSaleUnits };
  const { minUnits, maxUnits } = purchaseBounds(reviewed);
  assert.equal(minUnits, 2352942n);
  assert.equal(maxUnits, 50000000n);
  const smallest = calculatePurchaseValue({ launch: reviewed, saleUnits: minUnits });
  assert.equal(smallest.value, 250000070n);
  assert.throws(() => calculatePurchaseValue({ launch: reviewed, saleUnits: minUnits - 1n }), /Minimum/);
  assert.throws(() => calculatePurchaseValue({ launch: reviewed, saleUnits: maxUnits + 1n }), /per-account/);
  assert.equal(calculatePurchaseValue({ launch: reviewed, saleUnits: maxUnits }).maxValue, BigInt(terms.identityCapNanoTon));
  assert.equal(purchaseBounds({ ...reviewed, remainingSaleUnits: '17' }).maxUnits, 17n);
  let nonceAttempts = 0;
  const safeNonce = createClientNonce((bytes) => {
    nonceAttempts += 1;
    bytes.fill(0);
    if (nonceAttempts > 1) bytes[31] = 1;
  });
  assert.equal(safeNonce, `${'0'.repeat(63)}1`);
  assert.equal(nonceAttempts, 2);
  assert.throws(() => calculatePurchaseValue({ launch, saleUnits: '1001' }), /remaining supply/);
  const empty = beginCell().endCell();
  const proof = beginCell().storeRef(empty).storeRef(empty).storeRef(empty).endCell().toBoc({ idx: false }).toString('base64');
  const publicInputs = beginCell().storeUint(1, 8).endCell().toBoc({ idx: false }).toString('base64');
  const nowEpoch = Math.floor(Date.now() / 1000);
  const gatewayClient = {
    requestTestnetPurchaseAuthorization: async (request, manifest) => {
      assert.equal(request.launchpadAddress, manifest.launchpadAddress);
      assert.equal(request.operation, 'BUY');
      return { proof, publicInputs, launchId: request.launchId, recipientAddress: request.recipientAddress, circuitVersion: 1, expiryEpoch: nowEpoch + 240 };
    },
  };
  const prepared = await prepareTestnetPurchase({
    deployment,
    launch,
    saleUnits: '10',
    recipientAddress: address,
    initData: 'auth_date=1&hash=signed',
    clientNonce: 'a'.repeat(64),
    gatewayClient,
    nowEpoch,
  });
  assert.equal(prepared.request.launchId, 'launch-1');
  assert.equal(prepared.saleUnits, 10n);
  assert.equal(prepared.maxValue, 850000000n);
  assert.equal(prepared.transaction.messages.length, 1);
  await assert.rejects(prepareTestnetPurchase({ ...prepared, deployment, launch: { ...launch, launchpadAddress: 'EQ111111111111111111111111111111111111111111111111' } }), /does not match/);
  console.log('✅ Testnet purchase authorization and explicit transaction preparation tests passed');
}

module.exports = { runPurchaseFlowTests };
