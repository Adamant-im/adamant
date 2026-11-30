'use strict';

const { expect } = require('chai');

const Loader = require('../../../modules/loader.js');
const Sequence = require('../../../helpers/sequence.js');
const { removeQueuedJobs } = require('../../common/globalAfter.js');

// The loader's sync run undoes the unconfirmed pool before it loads blocks and
// re-applies it afterwards. Both phases mutate the u_* mirror in mem_accounts,
// so they must take balancesSequence like block application, fillPool and
// received transactions do (see Chain.applyBlock).
describe('loader sync - unconfirmed phases run in balancesSequence', function () {
  this.timeout(10000);

  const noop = () => {};
  const logger = { trace: noop, debug: noop, info: noop, log: noop, warn: noop, error: noop };

  let events;
  let balancesSequence;
  let holdBalances;
  let onBlocksLoaded;
  let loader;

  const genesis = { block: { id: 'genesis', height: 1 } };
  const peer = { ip: '127.0.0.1', port: 36666, height: 2, string: '127.0.0.1:36666' };

  // Occupies balancesSequence until the returned function is called.
  function hold (label) {
    let release;

    balancesSequence.add((cb) => {
      events.push(label + ':start');
      release = () => {
        events.push(label + ':end');
        cb();
      };
    });

    return () => release();
  }

  function waitFor (predicate) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      (function poll () {
        if (predicate()) {
          return resolve();
        }
        if (Date.now() - started > 5000) {
          return reject(new Error('Timed out; events: ' + events.join(', ')));
        }
        setTimeout(poll, 5);
      })();
    });
  }

  beforeEach((done) => {
    removeQueuedJobs();
    events = [];
    balancesSequence = new Sequence({});
    onBlocksLoaded = null;

    const scope = {
      logger,
      // Never resolves: keeps onBind's loadBlockChain from touching a database.
      db: { task: () => new Promise(noop), query: () => new Promise(noop) },
      network: { wsServer: { emit: noop } },
      schema: { validate: (data, schema, cb) => setImmediate(cb) },
      sequence: new Sequence({}),
      bus: { message: noop },
      genesisblock: genesis,
      balancesSequence,
      logic: { transaction: {}, account: {}, peers: { create: (p) => p } },
      config: { loading: { snapshot: undefined } }
    };

    loader = new Loader((err, instance) => {
      if (err) {
        return done(err);
      }

      instance.getNetwork = (cb) => setImmediate(cb, null, { height: 2, peers: [peer] });

      instance.onBind({
        transactions: {
          undoUnconfirmedList: (cb) => {
            events.push('undoUnconfirmedList');
            setImmediate(cb, null, []);
          },
          applyUnconfirmedList: (cb) => {
            events.push('applyUnconfirmedList');
            setImmediate(cb);
          }
        },
        blocks: {
          lastBlock: { get: () => genesis.block },
          lastReceipt: { get: () => null, isStale: () => true },
          isActive: { get: () => false },
          process: {
            loadBlocksFromPeer: (p, cb) => {
              events.push('loadBlocksFromPeer');
              const finish = () => setImmediate(cb, null, genesis.block);
              if (onBlocksLoaded) {
                return onBlocksLoaded(finish);
              }
              return finish();
            }
          }
        },
        peers: {},
        rounds: {},
        transport: {
          getPeers: (params, cb) => setImmediate(cb),
          getFromPeer: (p, options, cb) => setImmediate(cb, 'not used in this test')
        },
        multisignatures: {},
        system: { update: (cb) => setImmediate(cb) },
        memCheckpoints: null
      });
      instance.onBlockchainReady();

      return done();
    }, scope);
  });

  afterEach((done) => {
    removeQueuedJobs();
    // Let the finished run release its sync trigger before the next test.
    setTimeout(done, 20);
  });

  it('should wait for balancesSequence before undoing and re-applying the pool', async () => {
    holdBalances = hold('pool-before');

    // While blocks load, another pool mutation takes the lock again.
    let releaseDuringLoad;
    onBlocksLoaded = (finish) => {
      releaseDuringLoad = hold('pool-during');
      finish();
    };

    loader.onPeersReady();

    // Sync started but must not undo the pool while the lock is held.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).to.eql(['pool-before:start']);

    holdBalances();
    await waitFor(() => events.includes('loadBlocksFromPeer'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).to.not.include('applyUnconfirmedList');

    releaseDuringLoad();
    await waitFor(() => events.includes('applyUnconfirmedList'));

    expect(events).to.eql([
      'pool-before:start',
      'pool-before:end',
      'undoUnconfirmedList',
      'loadBlocksFromPeer',
      'pool-during:start',
      'pool-during:end',
      'applyUnconfirmedList'
    ]);
    expect(loader.syncing()).to.equal(false);
  });
});
