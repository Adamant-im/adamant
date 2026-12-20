'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const Chain = require('../../../modules/blocks/chain.js');
const Sequence = require('../../../helpers/sequence.js');

describe('blocks/chain rollback parent read', () => {
  let chain;
  let balancesSequence;
  let lastBlock;
  let writes;
  let activeCount;
  let parentRead;
  let cleaning;
  let bound;
  let errors;

  const noop = () => {};
  const logger = {
    trace: noop,
    debug: noop,
    info: noop,
    log: noop,
    warn: noop,
    error: function () {
      errors.push(Array.prototype.slice.call(arguments));
    }
  };

  function isActive () {
    return activeCount > 0;
  }

  beforeEach(() => {
    writes = [];
    activeCount = 0;
    cleaning = false;
    errors = [];
    lastBlock = {
      id: 'tip',
      height: 8,
      previousBlock: 'parent',
      transactions: []
    };
    balancesSequence = new Sequence({});
    parentRead = (id, cb) => setImmediate(cb, null, { id: id, height: 7, transactions: [] });

    chain = new Chain(logger, {}, {}, {}, { block: {} }, { message: noop }, balancesSequence, {
      beginBalanceBatch: noop,
      endBalanceBatch: noop
    });
    bound = {
      accounts: {
        getAccount: (filter, cb) => setImmediate(cb, null, {})
      },
      blocks: {
        isActive: {
          get: isActive,
          set: (value) => {
            if (value) {
              activeCount += 1;
            } else if (activeCount > 0) {
              activeCount -= 1;
            }
            return activeCount > 0;
          }
        },
        isCleaning: {
          get: () => cleaning
        },
        lastBlock: {
          get: () => lastBlock,
          set: (block) => {
            lastBlock = block;
            return lastBlock;
          }
        },
        utils: {
          loadBlockById: (id, cb) => parentRead(id, cb)
        }
      },
      rounds: {
        backwardTick: (block, previous, cb) => {
          writes.push('backwardTick');
          setImmediate(cb);
        }
      },
      transactions: {
        undo: (transaction, block, sender, cb) => {
          writes.push('undo');
          setImmediate(cb);
        },
        undoUnconfirmed: (transaction, cb) => setImmediate(cb)
      }
    };
    chain.onBind(bound);
    chain.deleteBlock = (id, cb) => {
      writes.push('deleteBlock');
      setImmediate(cb);
    };
  });

  afterEach(() => {
    sinon.restore();
  });

  it('reads the parent before taking the balance queue and then publishes the parent tip', (done) => {
    let release;
    balancesSequence.add((cb) => {
      release = cb;
    });

    chain.deleteLastBlock((err, block) => {
      expect(err).to.equal(null);
      expect(block.id).to.equal('parent');
      expect(writes).to.deep.equal(['backwardTick', 'deleteBlock']);
      expect(isActive()).to.equal(false);
      done();
    });

    setImmediate(() => {
      expect(writes).to.deep.equal([]);
      expect(isActive()).to.equal(true);
      release();
    });
  });

  it('leaves the tip intact when the parent read fails', (done) => {
    parentRead = (id, cb) => setImmediate(cb, 'Parent block read timed out');

    chain.deleteLastBlock((err) => {
      expect(err).to.equal('Parent block read timed out');
      expect(lastBlock.id).to.equal('tip');
      expect(writes).to.deep.equal([]);
      expect(isActive()).to.equal(false);
      done();
    });
  });

  it('does not mutate when shutdown starts before the balance write', (done) => {
    let release;
    balancesSequence.add((cb) => {
      release = cb;
    });

    chain.deleteLastBlock((err) => {
      expect(err).to.equal('Cleaning up');
      expect(lastBlock.id).to.equal('tip');
      expect(writes).to.deep.equal([]);
      expect(isActive()).to.equal(false);
      done();
    });

    setImmediate(() => {
      cleaning = true;
      release();
    });
  });

  it('publishes the parent tip before the next balance task starts', (done) => {
    let seenTip;
    let probeDone = false;
    let rollbackDone = false;

    function finishIfReady () {
      if (!probeDone || !rollbackDone) {
        return;
      }

      expect(seenTip).to.equal('parent');
      expect(lastBlock.id).to.equal('winner');
      done();
    }

    chain.deleteBlock = (id, cb) => {
      writes.push('deleteBlock');
      balancesSequence.add((next) => {
        seenTip = lastBlock.id;
        lastBlock = { id: 'winner', height: 8, previousBlock: 'parent', transactions: [] };
        next();
      }, () => {
        probeDone = true;
        finishIfReady();
      });
      setImmediate(cb);
    };

    chain.deleteLastBlock((err, block) => {
      expect(err).to.equal(null);
      expect(block.id).to.equal('parent');
      rollbackDone = true;
      finishIfReady();
    });
  });

  it('closes the rollback balance batch when the worker throws', (done) => {
    const batchEnds = [];
    let batchDepth = 0;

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
    chain.onBind(bound);
    lastBlock.transactions = [{ id: 'tx', senderPublicKey: 'sender' }];
    bound.accounts.getAccount = () => {
      throw new Error('getAccount failed');
    };

    chain.deleteLastBlock((err) => {
      expect(err).to.be.instanceOf(Error);
      expect(err.message).to.equal('getAccount failed');
      expect(batchDepth).to.equal(0);
      expect(batchEnds).to.deep.equal([false]);
      expect(isActive()).to.equal(false);
      done();
    });
  });

  it('does not discard another balance batch when a waiting rollback is cancelled', (done) => {
    let release;
    const batchEnds = [];

    chain = new Chain(logger, {}, {}, {}, { block: {} }, { message: noop }, balancesSequence, {
      beginBalanceBatch: noop,
      endBalanceBatch: (emitChanges) => {
        batchEnds.push(emitChanges);
      }
    });
    chain.onBind(bound);
    chain.deleteBlock = (id, cb) => {
      writes.push('deleteBlock');
      setImmediate(cb);
    };

    balancesSequence.add((cb) => {
      release = cb;
    });

    chain.deleteLastBlock((err) => {
      expect(err).to.equal('Cleaning up');
      expect(batchEnds).to.deep.equal([]);
      expect(writes).to.deep.equal([]);
      release();
      done();
    });

    setImmediate(() => {
      cleaning = true;
    });
  });

  it('cancels a rollback that is still waiting when shutdown starts', (done) => {
    let release;
    balancesSequence.add((cb) => {
      release = cb;
    });

    chain.deleteLastBlock((err) => {
      expect(err).to.equal('Cleaning up');
      expect(lastBlock.id).to.equal('tip');
      expect(writes).to.deep.equal([]);
      expect(isActive()).to.equal(false);
      release();
      done();
    });

    setImmediate(() => {
      cleaning = true;
    });
  });

  it('does not start a parent read after shutdown has begun', (done) => {
    cleaning = true;
    let reads = 0;
    parentRead = (id, cb) => {
      reads += 1;
      setImmediate(cb, null, { id: id, height: 7, transactions: [] });
    };

    chain.deleteLastBlock((err) => {
      expect(err).to.equal('Cleaning up');
      expect(reads).to.equal(0);
      expect(writes).to.deep.equal([]);
      expect(isActive()).to.equal(false);
      done();
    });
  });

  it('does not mutate when the tip changes during the parent read', (done) => {
    parentRead = (id, cb) => {
      lastBlock = { id: 'other', height: 9, previousBlock: 'tip', transactions: [] };
      setImmediate(cb, null, { id: id, height: 7, transactions: [] });
    };

    chain.deleteLastBlock((err) => {
      expect(err).to.equal('Rollback tip changed before mutation');
      expect(writes).to.deep.equal([]);
      expect(lastBlock.id).to.equal('other');
      done();
    });
  });

  it('keeps isActive set when another block mutation is still running', (done) => {
    activeCount = 1;

    chain.deleteLastBlock((err) => {
      expect(err).to.equal(null);
      expect(activeCount).to.equal(1);
      expect(isActive()).to.equal(true);
      done();
    });
  });

  it('cancels a rollback that waits too long for the balance queue', (done) => {
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    });

    balancesSequence.add(() => {});

    chain.deleteLastBlock((err) => {
      clock.restore();
      expect(err).to.equal('Rollback timed out waiting for the balance queue');
      expect(lastBlock.id).to.equal('tip');
      expect(writes).to.deep.equal([]);
      expect(isActive()).to.equal(false);
      done();
    });

    setImmediate(() => {
      clock.tick(30000);
    });
  });

  it('logs rollback stall phases with separate phase and total times', function (done) {
    this.timeout(5000);
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    });
    let finishRead;
    let release;
    let finishTick;

    parentRead = (id, cb) => {
      finishRead = () => cb(null, { id: id, height: 7, transactions: [] });
    };
    balancesSequence.add((cb) => {
      release = cb;
    });
    bound.rounds.backwardTick = (block, previous, cb) => {
      writes.push('backwardTick');
      finishTick = cb;
    };

    chain.deleteLastBlock((err) => {
      clock.restore();
      expect(err).to.equal(null);
      done();
    });

    setImmediate(() => {
      clock.tick(10000);
      const reading = errors.find((entry) => entry[2] && entry[2].phase === 'reading');
      expect(reading).to.exist;
      expect(reading[2].phaseElapsedMs).to.equal(10000);
      expect(reading[2].elapsedMs).to.equal(10000);

      finishRead();
      setImmediate(() => {
        clock.tick(10000);
        const waiting = errors.find((entry) => entry[2] && entry[2].phase === 'waiting');
        expect(waiting).to.exist;
        expect(waiting[2].phaseElapsedMs).to.equal(10000);
        expect(waiting[2].elapsedMs).to.equal(20000);
        expect(waiting[2].balanceQueue).to.be.a('number');
        release();
        setImmediate(() => {
          clock.tick(10000);
          const mutating = errors.find((entry) => entry[2] && entry[2].phase === 'mutating');
          expect(mutating).to.exist;
          expect(mutating[2].phaseElapsedMs).to.equal(10000);
          expect(mutating[2].elapsedMs).to.equal(30000);
          finishTick();
        });
      });
    });
  });
});
