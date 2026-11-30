'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const Process = require('../../../modules/blocks/process.js');

// generateBlock forges from the pool. It must leave out transactions that fail
// verification (processBlock would refuse the whole block), and hand the block
// its own copies so block processing cannot change the pooled entries.
describe('blocks process - generateBlock', function () {
  let processModule;
  let pooled;
  let created;
  let processed;

  const valid = () => ({
    id: 'valid',
    type: 9,
    senderPublicKey: 'aa',
    asset: { state: { key: 'k', value: 'v', type: 0, extra: null } },
    signatures: ['11'.repeat(64)]
  });

  const invalid = () => ({
    id: 'invalid',
    type: 0,
    senderPublicKey: 'bb',
    asset: {}
  });

  beforeEach(function () {
    pooled = [valid(), invalid()];
    created = null;
    processed = null;

    const logger = { debug: sinon.spy(), error: sinon.spy(), info: sinon.spy(), trace: sinon.spy() };
    const blockLogic = {
      create: sinon.spy((data) => {
        created = data;
        return { id: 'forged', transactions: data.transactions };
      })
    };
    const transactionLogic = {
      ready: () => true,
      verify: (trs, sender, cb) => setImmediate(cb, trs.id === 'invalid' ? 'Transaction is already confirmed: invalid' : null)
    };

    processModule = new Process(logger, blockLogic, {}, transactionLogic, {}, {}, {}, {}, {});
    processModule.onBind({
      accounts: { getAccount: (query, cb) => setImmediate(cb, null, { publicKey: query.publicKey }) },
      blocks: {
        lastBlock: { get: () => ({ id: '1', height: 1 }) },
        verify: {
          processBlock: (block, broadcast, cb) => {
            processed = block;
            // Block processing assigns blockId and normalizes the asset, which
            // deletes null fields.
            block.transactions.forEach((trs) => {
              trs.blockId = block.id;
              delete trs.asset.state.extra;
              trs.signatures.push('22'.repeat(64));
            });
            setImmediate(cb);
          }
        }
      },
      delegates: {},
      loader: {},
      rounds: {},
      transactions: { getUnconfirmedTransactionList: () => pooled },
      transport: {}
    });
  });

  it('should forge only transactions that pass verification', function (done) {
    processModule.generateBlock({}, 100, function (err) {
      expect(err).to.not.exist;
      expect(created.transactions.map((trs) => trs.id)).to.eql(['valid']);
      done();
    });
  });

  it('should give the block its own transaction, asset and signatures', function (done) {
    const original = valid();

    processModule.generateBlock({}, 100, function (err) {
      expect(err).to.not.exist;
      expect(processed.transactions[0]).to.not.equal(pooled[0]);
      // The pooled entry is untouched by block processing.
      expect(pooled[0]).to.deep.equal(original);
      expect(pooled[0]).to.not.have.property('blockId');
      done();
    });
  });
});
