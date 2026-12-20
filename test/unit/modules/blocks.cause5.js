'use strict';

const { expect } = require('chai');

const Sequence = require('../../../helpers/sequence.js');
const Chain = require('../../../modules/blocks/chain.js');
const Utils = require('../../../modules/blocks/utils.js');
const Process = require('../../../modules/blocks/process.js');

describe('cause-5 recovery with a blocked dbSequence', () => {
  function recoverCauseFive (tip, done) {
    const dbSequence = new Sequence({});
    const processSequence = new Sequence({});
    const balancesSequence = new Sequence({});
    const logger = {
      trace: function () {},
      debug: function () {},
      info: function () {},
      log: function () {},
      warn: function () {},
      error: function () {}
    };
    let lastBlock = tip;
    let activeCount = 0;
    const applied = [];

    const db = {
      query: function () {
        return Promise.resolve([{ b_id: 'parent', b_height: 9 }]);
      }
    };
    const utils = new Utils(
        logger,
        {
          dbRead: function (row) {
            return row && row.b_id ? {
              id: row.b_id,
              height: row.b_height,
              previousBlock: 'grand',
              transactions: []
            } : null;
          }
        },
        { dbRead: function () { return null; } },
        db,
        dbSequence,
        { block: { id: 'genesis' } }
    );
    const chain = new Chain(logger, {}, {}, db, { block: { id: 'genesis' } }, { message: function () {} }, balancesSequence, null);
    const blocks = {
      chain: chain,
      utils: utils,
      isActive: {
        get: function () {
          return activeCount > 0;
        },
        set: function (value) {
          if (value) {
            activeCount += 1;
          } else if (activeCount > 0) {
            activeCount -= 1;
          }
          return activeCount > 0;
        }
      },
      isCleaning: {
        get: function () {
          return false;
        }
      },
      lastBlock: {
        get: function () {
          return lastBlock;
        },
        set: function (block) {
          lastBlock = block;
          return lastBlock;
        }
      },
      lastReceipt: {
        update: function () {}
      },
      verify: {
        verifyReceipt: function () {
          return { verified: true, errors: [] };
        },
        logVerificationFailure: function () {},
        processBlock: function (block, broadcast, cb) {
          applied.push(block.id);
          lastBlock = block;
          setImmediate(cb);
        }
      }
    };

    chain.onBind({
      accounts: {
        getAccount: function (filter, cb) {
          setImmediate(cb, null, {});
        }
      },
      blocks: blocks,
      rounds: {
        backwardTick: function (block, previous, cb) {
          setImmediate(cb);
        },
        calc: function () {
          return 1;
        },
        ticking: function () {
          return false;
        }
      },
      transactions: {
        undo: function (transaction, block, sender, cb) {
          setImmediate(cb);
        },
        undoUnconfirmed: function (transaction, cb) {
          setImmediate(cb);
        }
      }
    });
    chain.deleteBlock = function (id, cb) {
      setImmediate(cb);
    };

    const process = new Process(
        logger,
        {
          objectNormalize: function (block) {
            return block;
          }
        },
        {},
        {},
        { validate: function () { return true; } },
        db,
        dbSequence,
        processSequence,
        { block: { id: 'genesis' } }
    );
    process.onBind({
      blocks: blocks,
      loader: {
        isReadyToSync: function () { return true; },
        syncing: function () { return false; }
      },
      rounds: {
        calc: function () { return 1; },
        ticking: function () { return false; }
      },
      transport: {},
      delegates: { fork: function () {} }
    });

    // Public and peer reads stay stuck. Parent lookup must not use this queue.
    // Sequence shifts the active worker, so a later task proves the queue did not advance.
    let laterDbTaskRan = false;
    dbSequence.add(function () {});
    dbSequence.add(function (cb) {
      laterDbTaskRan = true;
      cb();
    });

    process.onReceiveBlock({
      id: 'winner',
      height: 10,
      previousBlock: 'parent',
      timestamp: 19,
      generatorPublicKey: 'winner-key'
    });
    process.onReceiveBlock({
      id: 'next',
      height: 11,
      previousBlock: 'winner',
      timestamp: 21,
      generatorPublicKey: 'next-key'
    });

    const started = Date.now();
    (function waitForRecovery () {
      if (lastBlock.id === 'next' && applied[0] === 'winner' && applied[1] === 'next') {
        expect(laterDbTaskRan).to.equal(false);
        expect(processSequence.count()).to.equal(0);
        expect(balancesSequence.count()).to.equal(0);
        expect(activeCount).to.equal(0);
        done();
        return;
      }

      if (Date.now() - started > 2000) {
        done(new Error('cause-5 recovery stayed blocked: tip=' + lastBlock.id + ' applied=' + applied.join(',')));
        return;
      }

      setTimeout(waitForRecovery, 20);
    }());
  }

  it('applies the winner and the next block after a locally forged tip', function (done) {
    this.timeout(5000);
    recoverCauseFive({
      id: 'local',
      height: 10,
      previousBlock: 'parent',
      timestamp: 20,
      generatorPublicKey: 'local-key',
      transactions: []
    }, done);
  });

  it('applies the winner and the next block after a peer-received tip', function (done) {
    this.timeout(5000);
    recoverCauseFive({
      id: 'peer-tip',
      height: 10,
      previousBlock: 'parent',
      timestamp: 20,
      generatorPublicKey: 'previous-peer-key',
      transactions: []
    }, done);
  });
});
