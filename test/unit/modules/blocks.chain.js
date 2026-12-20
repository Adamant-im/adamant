'use strict';

const { expect } = require('chai');

const Chain = require('../../../modules/blocks/chain.js');
const Sequence = require('../../../helpers/sequence.js');
const UnconfirmedWriteError = require('../../../helpers/unconfirmedWriteError.js');

describe('blocks/chain applyBlock serialization', () => {
  let chain;
  let balancesSequence;
  let events;
  let active;
  let bound;
  let batchDepth;
  let batchEnds;

  const noop = () => {};
  const logger = { trace: noop, debug: noop, info: noop, log: noop, warn: noop, error: noop };

  beforeEach(() => {
    events = [];
    active = false;
    batchDepth = 0;
    batchEnds = [];
    balancesSequence = new Sequence({});

    chain = new Chain(logger, {}, {}, {}, { block: {} }, { message: noop }, balancesSequence, {
      beginBalanceBatch: () => {
        batchDepth += 1;
      },
      endBalanceBatch: (emitChanges) => {
        batchEnds.push(emitChanges);
        if (batchDepth > 0) {
          batchDepth -= 1;
        }
      }
    });
    bound = {
      accounts: {},
      blocks: {
        isActive: {
          get: () => active,
          set: (value) => {
            active = value;
            return active;
          }
        },
        lastBlock: { set: noop }
      },
      rounds: {
        calc: () => 1,
        tick: (block, cb) => {
          events.push('tick');
          setImmediate(cb);
        }
      },
      transactions: {
        undoUnconfirmedList: (cb) => {
          events.push('undoUnconfirmedList');
          setImmediate(cb, null, [], []);
        },
        applyUnconfirmedIds: (ids, cb) => {
          events.push('applyUnconfirmedIds');
          setImmediate(cb);
        }
      },
      memCheckpoints: null
    };
    chain.onBind(bound);
  });

  it('should not start applying a block while another balancesSequence task runs', (done) => {
    let release;

    // A pool mutation (for example fillPool or a received transaction) holds the lock.
    balancesSequence.add((cb) => {
      events.push('pool:start');
      release = () => {
        events.push('pool:end');
        cb();
      };
    });

    chain.applyBlock({ id: '1', height: 2, transactions: [] }, false, (err) => {
      expect(err).to.not.exist;
      expect(events).to.deep.equal([
        'pool:start',
        'pool:end',
        'undoUnconfirmedList',
        'tick',
        'applyUnconfirmedIds'
      ]);
      expect(active).to.equal(false);
      done();
    }, false);

    setImmediate(() => setImmediate(() => {
      // The block waits for the lock but is already marked active, so graceful
      // shutdown keeps waiting for it.
      expect(events).to.deep.equal(['pool:start']);
      expect(active).to.equal(true);
      release();
    }));
  });

  it('should keep a pool mutation queued behind an in-flight block application', (done) => {
    chain.applyBlock({ id: '2', height: 3, transactions: [] }, false, (err) => {
      expect(err).to.not.exist;
    }, false);

    balancesSequence.add((cb) => {
      events.push('pool');
      cb();
    }, () => {
      expect(events).to.deep.equal(['undoUnconfirmedList', 'tick', 'applyUnconfirmedIds', 'pool']);
      done();
    });
  });

  // Consensus: nodes before this change unwind the staged transactions after
  // a failed unconfirmed apply and still apply and save the block (their unwind
  // callback dropped the error). Rejecting the block would fork this node off.
  it('should still apply the block after a failed unconfirmed apply, then reset the mirror', (done) => {
    const first = { id: 'a' };
    const second = { id: 'b' };
    bound.transactions.undoUnconfirmedList = (cb) => {
      events.push('undoUnconfirmedList');
      setImmediate(cb, null, ['pooled']);
    };
    bound.transactions.applyUnconfirmedIds = (ids, cb) => {
      events.push('restored:' + ids.join(','));
      setImmediate(cb);
    };
    bound.accounts.setAccountAndGet = (filter, cb) => setImmediate(cb, null, {});
    bound.accounts.getAccount = (filter, cb) => setImmediate(cb, null, {});
    bound.transactions.applyUnconfirmed = (transaction, sender, cb) => {
      events.push('apply:' + transaction.id);
      setImmediate(cb, transaction === second ? 'Application name already exists' : null);
    };
    bound.transactions.undoUnconfirmed = (transaction, cb) => {
      events.push('undo:' + transaction.id);
      setImmediate(cb);
    };
    bound.transactions.apply = (transaction, block, sender, cb) => {
      events.push('confirm:' + transaction.id);
      setImmediate(cb);
    };
    bound.transactions.removeUnconfirmedTransaction = noop;
    bound.transactions.resetUnconfirmedState = (cb) => {
      events.push('resetUnconfirmedState');
      setImmediate(cb);
    };

    chain.applyBlock({ id: '3', height: 4, transactions: [first, second] }, false, (err) => {
      expect(err).to.not.exist;
      expect(events).to.deep.equal([
        'undoUnconfirmedList',
        'apply:a',
        'apply:b',
        'undo:a',
        'confirm:a',
        'confirm:b',
        'resetUnconfirmedState',
        'tick',
        'restored:pooled'
      ]);
      expect(active).to.equal(false);
      done();
    }, false);
  });

  it('should not confirm the block after a failed unconfirmed write', (done) => {
    const failure = new UnconfirmedWriteError('write failed');
    let recovered = null;
    bound.accounts.setAccountAndGet = (filter, cb) => setImmediate(cb, null, {});
    bound.transactions.applyUnconfirmed = (transaction, sender, cb) => setImmediate(cb, failure);
    bound.transactions.apply = () => {
      throw new Error('confirmed apply must not run');
    };
    bound.transactions.recoverUnconfirmedState = (err) => {
      recovered = err;
    };

    chain.applyBlock({ id: '5', height: 6, transactions: [{ id: 'x' }] }, false, (err) => {
      expect(err).to.equal(failure);
      expect(recovered).to.equal(failure);
      expect(events).to.deep.equal(['undoUnconfirmedList']);
      done();
    }, false);
  });

  it('should release isActive when applyBlock throws before finalize', (done) => {
    bound.transactions.undoUnconfirmedList = () => {
      throw new Error('undoUnconfirmedList failed');
    };

    chain.applyBlock({ id: '6', height: 7, transactions: [] }, false, (err) => {
      expect(err).to.be.instanceOf(Error);
      expect(err.message).to.equal('undoUnconfirmedList failed');
      expect(active).to.equal(false);
      expect(batchDepth).to.equal(0);
      expect(batchEnds).to.deep.equal([false]);
      done();
    }, false);
  });

  it('should clear the activity flag when a sequence closes with a block queued', (done) => {
    const error = new UnconfirmedWriteError('Write outcome unavailable');
    balancesSequence.add((cb) => {
      balancesSequence.close(error);
      cb();
    });
    chain.applyBlock({ id: '4', height: 5, transactions: [] }, false, (err) => {
      expect(err).to.equal(error);
      expect(events).to.deep.equal([]);
      expect(active).to.equal(false);
      done();
    }, false);
  });
});
