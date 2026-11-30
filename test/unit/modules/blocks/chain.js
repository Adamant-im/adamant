'use strict';

const { expect } = require('chai');

const Chain = require('../../../../modules/blocks/chain.js');
const Sequence = require('../../../../helpers/sequence.js');

describe('blocks/chain applyBlock serialization', () => {
  let chain;
  let balancesSequence;
  let events;
  let active;

  const noop = () => {};
  const logger = { trace: noop, debug: noop, info: noop, log: noop, warn: noop, error: noop };

  beforeEach(() => {
    events = [];
    active = false;
    balancesSequence = new Sequence({});

    chain = new Chain(logger, {}, {}, {}, { block: {} }, { message: noop }, balancesSequence, null);
    chain.onBind({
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
          setImmediate(cb, null, []);
        },
        applyUnconfirmedIds: (ids, cb) => {
          events.push('applyUnconfirmedIds');
          setImmediate(cb);
        }
      },
      memCheckpoints: null
    });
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
});
