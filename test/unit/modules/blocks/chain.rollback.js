'use strict';

const { expect } = require('chai');

const Chain = require('../../../../modules/blocks/chain.js');
const Sequence = require('../../../../helpers/sequence.js');

describe('blocks/chain rollback parent read', () => {
  let chain;
  let balancesSequence;
  let lastBlock;
  let writes;
  let active;
  let parentRead;
  let cleaning;
  let bound;

  const noop = () => {};
  const logger = { trace: noop, debug: noop, info: noop, log: noop, warn: noop, error: noop };

  beforeEach(() => {
    writes = [];
    active = false;
    cleaning = false;
    lastBlock = {
      id: 'tip',
      height: 8,
      previousBlock: 'parent',
      transactions: []
    };
    balancesSequence = new Sequence({});
    parentRead = (id, cb) => setImmediate(cb, null, { id: id, height: 7, transactions: [] });

    chain = new Chain(logger, {}, {}, {}, { block: {} }, { message: noop }, balancesSequence, null);
    bound = {
      accounts: {
        getAccount: (filter, cb) => setImmediate(cb, null, {})
      },
      blocks: {
        isActive: {
          get: () => active,
          set: (value) => {
            active = value;
            return active;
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

  it('reads the parent before taking the balance queue and then publishes the parent tip', (done) => {
    let release;
    balancesSequence.add((cb) => {
      release = cb;
    });

    chain.deleteLastBlock((err, block) => {
      expect(err).to.equal(null);
      expect(block.id).to.equal('parent');
      expect(writes).to.deep.equal(['backwardTick', 'deleteBlock']);
      expect(active).to.equal(false);
      done();
    });

    setImmediate(() => {
      expect(writes).to.deep.equal([]);
      expect(active).to.equal(true);
      release();
    });
  });

  it('leaves the tip intact when the parent read fails', (done) => {
    parentRead = (id, cb) => setImmediate(cb, 'Parent block read timed out');

    chain.deleteLastBlock((err) => {
      expect(err).to.equal('Parent block read timed out');
      expect(lastBlock.id).to.equal('tip');
      expect(writes).to.deep.equal([]);
      expect(active).to.equal(false);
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
      expect(active).to.equal(false);
      done();
    });

    setImmediate(() => {
      cleaning = true;
      release();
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
});
