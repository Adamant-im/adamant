const { expect } = require('chai');
const { removeQueuedJobs } = require('../../common/globalAfter.js');

const TransactionPool = require('../../../logic/transactionPool.js');
const UnconfirmedWriteError = require('../../../helpers/unconfirmedWriteError.js');

describe('TransactionPool', () => {
  let transactionPool;

  const singleTransaction = {
    id: '17190511997607511181',
    senderPublicKey:
      '108f664525da4610f54d6c366a1533fef081ca0eb322c470efb29c0bd250d0a0',
    receivedAt: new Date()
  };

  const someTransactions = [
    {
      id: '16207561138663598511',
      senderPublicKey:
        'b80bb6459608dcdeb9a98d1f2b0111b2bf11e53ef2933e6769bb0198e3a97aae',
      receivedAt: new Date()
    },
    {
      id: '8787084714365585523',
      senderPublicKey:
        'b0b4d346382aa07b23c0b733d040424532201b9eb22004b66a79d4b44e9d1449',
      receivedAt: new Date()
    },
    {
      id: '14422771217432719682',
      senderPublicKey:
        'cef765962b59710195fe09f1f7fa6968dd0f12324447c0ce62779c8f7fefd5fb',
      receivedAt: new Date()
    }
  ];

  beforeEach(() => removeQueuedJobs());

  beforeEach(() => {
    transactionPool = new TransactionPool(
        1000,
        10,
        1000,
        {},
        { message: () => {} },
        console
    );
  });

  afterEach(() => removeQueuedJobs());

  describe('addUnconfirmedTransaction()', () => {
    it('should add a new transaction in empty list', () => {
      expect(transactionPool.getUnconfirmedTransactionList()).to.be.empty;

      transactionPool.addUnconfirmedTransaction(singleTransaction);
      expect(transactionPool.getUnconfirmedTransactionList()).to.eql([
        singleTransaction
      ]);
    });

    it('should add new transactions and not duplicate them', () => {
      transactionPool.addUnconfirmedTransaction(singleTransaction);
      transactionPool.addUnconfirmedTransaction(singleTransaction);
      expect(transactionPool.getUnconfirmedTransactionList()).to.have.lengthOf(
          1
      );

      someTransactions.forEach((trx) =>
        transactionPool.addUnconfirmedTransaction(trx)
      );
      expect(transactionPool.getUnconfirmedTransactionList()).to.have.lengthOf(
          1 + someTransactions.length
      );
    });
  });

  describe('removeUnconfirmedTransaction()', () => {
    it('should remove an existing transaction by ID', () => {
      transactionPool.addUnconfirmedTransaction(singleTransaction);
      expect(
          transactionPool.getUnconfirmedTransaction(singleTransaction.id)
      ).to.eql(singleTransaction);

      transactionPool.removeUnconfirmedTransaction(singleTransaction.id);
      expect(transactionPool.getUnconfirmedTransaction(singleTransaction.id)).to
          .be.undefined;
      expect(transactionPool.getUnconfirmedTransactionList()).to.be.empty;
    });

    it('should remove just one transaction from a bigger list', () => {
      [singleTransaction, ...someTransactions].forEach((trx) =>
        transactionPool.addUnconfirmedTransaction(trx)
      );
      expect(transactionPool.getUnconfirmedTransactionList()).to.have.lengthOf(
          1 + someTransactions.length
      );

      transactionPool.removeUnconfirmedTransaction(someTransactions[1].id);

      const remaining = transactionPool.getUnconfirmedTransactionList();
      expect(remaining).to.not.include(someTransactions[1]);
      expect(remaining).to.include(someTransactions[0]);
      expect(remaining).to.include(singleTransaction);
    });
  });

  describe('transactionInPool()', () => {
    it('should return false when the pool is empty', () => {
      expect(transactionPool.transactionInPool(singleTransaction.id)).to.be
          .false;
    });

    it('should return true for unconfirmed transactions in the pool', () => {
      transactionPool.addUnconfirmedTransaction(singleTransaction);
      expect(transactionPool.transactionInPool(singleTransaction.id)).to.be
          .true;
    });

    it('should return true for bundled transactions in the pool', () => {
      transactionPool.addBundledTransaction(singleTransaction);
      expect(transactionPool.transactionInPool(singleTransaction.id)).to.be
          .true;
    });

    it('should return true for queued transactions in the pool', () => {
      transactionPool.addQueuedTransaction(singleTransaction);
      expect(transactionPool.transactionInPool(singleTransaction.id)).to.be
          .true;
    });

    it('should return true for multisignature transactions in the pool', () => {
      transactionPool.addMultisignatureTransaction(singleTransaction);
      expect(transactionPool.transactionInPool(singleTransaction.id)).to.be
          .true;
    });
  });

  describe('Bundled transactions', () => {
    describe('addBundledTransaction()', () => {
      it('should add a bundled transaction', () => {
        expect(transactionPool.countBundled()).to.equal(0);
        transactionPool.addBundledTransaction(singleTransaction);
        expect(transactionPool.countBundled()).to.equal(1);
        expect(transactionPool.getBundledTransactionList()).to.eql([
          singleTransaction
        ]);
      });

      it('should not add the same bundled transaction twice', () => {
        transactionPool.addBundledTransaction(singleTransaction);
        transactionPool.addBundledTransaction(singleTransaction);
        expect(transactionPool.countBundled()).to.equal(1);
      });
    });

    describe('removeBundledTransaction()', () => {
      it('should remove an existing bundled transaction by ID', () => {
        transactionPool.addBundledTransaction(singleTransaction);
        expect(transactionPool.countBundled()).to.equal(1);

        transactionPool.removeBundledTransaction(singleTransaction.id);
        expect(transactionPool.countBundled()).to.equal(0);
        expect(transactionPool.getBundledTransactionList()).to.eql([]);
      });
    });

    describe('getBundledTransactionList()', () => {
      it('should return an empty list if none are bundled', () => {
        expect(transactionPool.getBundledTransactionList()).to.be.empty;
      });

      it('should retrieve a reversed sub-list', () => {
        someTransactions.forEach((tx) =>
          transactionPool.addBundledTransaction(tx)
        );

        const normalOrder = transactionPool.getBundledTransactionList(false);
        expect(normalOrder).to.eql(someTransactions);

        const reversed = transactionPool.getBundledTransactionList(true);
        expect(reversed).to.eql([...someTransactions].reverse());

        const limited = transactionPool.getBundledTransactionList(false, 2);
        expect(limited).to.have.lengthOf(2);
        expect(limited).to.eql(someTransactions.slice(0, 2));
      });
    });
  });

  describe('Queued transactions', () => {
    describe('addQueuedTransaction()', () => {
      it('should add a queued transaction', () => {
        expect(transactionPool.countQueued()).to.equal(0);
        transactionPool.addQueuedTransaction(singleTransaction);
        expect(transactionPool.countQueued()).to.equal(1);
        expect(transactionPool.getQueuedTransactionList()).to.eql([
          singleTransaction
        ]);
      });

      it('should not add the same queued transaction twice', () => {
        transactionPool.addQueuedTransaction(singleTransaction);
        transactionPool.addQueuedTransaction(singleTransaction);
        expect(transactionPool.countQueued()).to.equal(1);
      });
    });

    describe('removeQueuedTransaction()', () => {
      it('should remove the queued transaction by ID', () => {
        transactionPool.addQueuedTransaction(singleTransaction);
        expect(transactionPool.countQueued()).to.equal(1);

        transactionPool.removeQueuedTransaction(singleTransaction.id);
        expect(transactionPool.countQueued()).to.equal(0);
      });
    });

    describe('getQueuedTransactionList()', () => {
      it('should return an empty list if none are queued', () => {
        expect(transactionPool.getQueuedTransactionList()).to.be.empty;
      });

      it('should retrieve a reversed sub-list', () => {
        someTransactions.forEach((tx) =>
          transactionPool.addQueuedTransaction(tx)
        );

        const normalOrder = transactionPool.getQueuedTransactionList(false);
        expect(normalOrder).to.eql(someTransactions);

        const reversed = transactionPool.getQueuedTransactionList(true);
        expect(reversed).to.eql([...someTransactions].reverse());

        const limited = transactionPool.getQueuedTransactionList(false, 2);
        expect(limited).to.have.lengthOf(2);
        expect(limited).to.eql(someTransactions.slice(0, 2));
      });
    });
  });

  describe('Multisignature transactions', () => {
    describe('addMultisignatureTransaction()', () => {
      it('should add a multisignature transaction', () => {
        expect(transactionPool.countMultisignature()).to.equal(0);
        transactionPool.addMultisignatureTransaction(singleTransaction);
        expect(transactionPool.countMultisignature()).to.equal(1);
      });

      it('should not add the same multisignature transaction twice', () => {
        transactionPool.addMultisignatureTransaction(singleTransaction);
        transactionPool.addMultisignatureTransaction(singleTransaction);
        expect(transactionPool.countMultisignature()).to.equal(1);
      });
    });

    describe('removeMultisignatureTransaction()', () => {
      it('should remove the multisignature transaction by ID', () => {
        transactionPool.addMultisignatureTransaction(singleTransaction);
        expect(transactionPool.countMultisignature()).to.equal(1);

        transactionPool.removeMultisignatureTransaction(singleTransaction.id);
        expect(transactionPool.countMultisignature()).to.equal(0);
      });
    });

    describe('getMultisignatureTransactionList()', () => {
      it('should return an empty list if none are multisignature', () => {
        expect(transactionPool.getMultisignatureTransactionList(false, false))
            .to.be.empty;
      });

      it('should retrieve a reversed sub-list', () => {
        someTransactions.forEach((tx) =>
          transactionPool.addMultisignatureTransaction(tx)
        );

        const normalOrder = transactionPool.getMultisignatureTransactionList(
            false,
            false
        );
        expect(normalOrder).to.eql(someTransactions);

        const reversed = transactionPool.getMultisignatureTransactionList(
            true,
            false
        );
        expect(reversed).to.eql([...someTransactions].reverse());
      });

      it('should filter out only `ready` multisignature transactions', () => {
        const multiTxs = [
          { id: someTransactions[0].id, ready: false },
          { id: someTransactions[1].id, ready: true },
          { id: someTransactions[2].id, ready: true }
        ];
        multiTxs.forEach((tx) =>
          transactionPool.addMultisignatureTransaction(tx)
        );

        const readyOnly = transactionPool.getMultisignatureTransactionList(
            false,
            true
        );
        expect(readyOnly).to.have.lengthOf(2);
        expect(readyOnly.map((t) => t.id)).to.eql([
          someTransactions[1].id,
          someTransactions[2].id
        ]);
      });
    });
  });

  describe('countUnconfirmed()', () => {
    it('should return 0 when there are no unconfirmed transactions', () => {
      expect(transactionPool.countUnconfirmed()).to.equal(0);
    });

    it('should return correct count for unconfirmed transactions', () => {
      someTransactions.forEach((tx) =>
        transactionPool.addUnconfirmedTransaction(tx)
      );
      expect(transactionPool.countUnconfirmed()).to.equal(
          someTransactions.length
      );
    });
  });

  // The pool's unconfirmed entries carry u_* effects in mem_accounts. These tests
  // model that state as a per-sender u_balance ledger and check that undo/apply
  // never run twice for one transaction, and that leaving the pool undoes it.
  describe('unconfirmed state bookkeeping', () => {
    const SENDER = 'sender-public-key';
    let ledger;
    let calls;

    const tx = (id, amount, receivedAt) => ({
      id,
      senderPublicKey: SENDER,
      amount,
      receivedAt: receivedAt || new Date()
    });

    beforeEach(() => {
      ledger = 1000;
      calls = { apply: 0, undo: 0 };

      // The outer beforeEach already built a pool and registered its jobs.
      removeQueuedJobs();

      transactionPool = new TransactionPool(
          1000,
          10,
          1000,
          {
            process: (transaction, sender, requester, cb) => setImmediate(cb),
            objectNormalize: (transaction) => transaction,
            verify: (transaction, sender, cb) => setImmediate(cb),
            ready: (transaction) => transaction.signatures.length === 1
          },
          { message: () => {} },
          { info: () => {}, error: () => {}, debug: () => {}, log: () => {} }
      );
      transactionPool.bind(
          { setAccountAndGet: (data, cb) => setImmediate(cb, null, { publicKey: SENDER }) },
          {
            applyUnconfirmed: (transaction, sender, cb) => {
              calls.apply++;
              ledger -= transaction.amount;
              setImmediate(cb);
            },
            undoUnconfirmed: (transaction, cb) => {
              calls.undo++;
              ledger += transaction.amount;
              setImmediate(cb);
            }
          },
          { syncing: () => false }
      );
      // jobsQueue.register runs each job once right away. Stop the timers and let
      // that first (empty) expiry/bundle pass finish so it cannot race a test.
      removeQueuedJobs();
      return new Promise((resolve) => setTimeout(resolve, 20));
    });

    function fill (transactions, cb) {
      transactions.forEach((t) => transactionPool.addQueuedTransaction(t));
      transactionPool.fillPool(cb);
    }

    it('should make a verified multisignature registration with all member signatures ready', (done) => {
      const registration = { ...tx('a', 10), type: 4, signatures: ['a'.repeat(128)] };
      transactionPool.processUnconfirmedTransaction(registration, false, (err) => {
        expect(err).to.not.exist;
        expect(transactionPool.getMultisignatureTransactionList(false, true)).to.deep.equal([registration]);
        done();
      });
    });

    it('should keep inclusion metadata out of the transaction pool', (done) => {
      const submission = { ...tx('a', 10), blockId: '123' };
      transactionPool.processUnconfirmedTransaction(submission, false, (err) => {
        expect(err).to.not.exist;
        expect(transactionPool.getQueuedTransaction('a')).to.not.have.property('blockId');
        done();
      });
    });

    it('should apply a pooled transaction only once', (done) => {
      fill([tx('a', 10)], () => {
        expect(ledger).to.equal(990);
        expect(transactionPool.isUnconfirmedApplied('a')).to.equal(true);

        transactionPool.applyUnconfirmedList(() => {
          expect(calls.apply).to.equal(1);
          expect(ledger).to.equal(990);
          done();
        });
      });
    });

    it('should undo a pooled transaction only once when the list is undone twice', (done) => {
      fill([tx('a', 10)], () => {
        transactionPool.undoUnconfirmedList((err, firstIds, firstRewound) => {
          expect(err).to.not.exist;
          transactionPool.undoUnconfirmedList((err, secondIds, secondRewound) => {
            expect(err).to.not.exist;
            expect(calls.undo).to.equal(1);
            expect(ledger).to.equal(1000);
            // Both calls report every pooled id so the caller re-applies them.
            expect(firstIds).to.eql(['a']);
            expect(secondIds).to.eql(['a']);
            expect(firstRewound).to.eql(['a']);
            expect(secondRewound).to.eql([]);
            done();
          });
        });
      });
    });

    it('should keep u_balance consistent across a sync that applies a block', (done) => {
      // Sync undoes the pool, every applied block undoes it again and re-applies
      // the ids, and sync re-applies the list at the end.
      fill([tx('a', 10), tx('b', 20)], () => {
        expect(ledger).to.equal(970);
        transactionPool.undoUnconfirmedList(() => { // loader: before sync
          transactionPool.undoUnconfirmedList((err, ids) => { // applyBlock
            expect(ledger).to.equal(1000);
            transactionPool.applyUnconfirmedIds(ids, () => { // applyBlock
              expect(ledger).to.equal(970);
              transactionPool.applyUnconfirmedList(() => { // loader: after sync
                expect(ledger).to.equal(970);
                expect(calls).to.eql({ apply: 4, undo: 2 });
                done();
              });
            });
          });
        });
      });
    });

    it('should undo an applied unconfirmed transaction when it expires', (done) => {
      const old = new Date(Date.now() - 24 * 3600 * 1000);

      fill([tx('a', 10, old)], () => {
        expect(ledger).to.equal(990);
        transactionPool.expireTransactions((err, ids) => {
          expect(err).to.not.exist;
          expect(ids).to.include('a');
          expect(transactionPool.getUnconfirmedTransaction('a')).to.equal(undefined);
          expect(transactionPool.isUnconfirmedApplied('a')).to.equal(false);
          expect(ledger).to.equal(1000);
          done();
        });
      });
    });

    it('should not undo an expired transaction that was never applied', (done) => {
      const old = new Date(Date.now() - 24 * 3600 * 1000);
      const queued = tx('q', 10);

      transactionPool.addQueuedTransaction(queued);
      queued.receivedAt = old;

      transactionPool.expireTransactions((err, ids) => {
        expect(err).to.not.exist;
        expect(ids).to.include('q');
        expect(transactionPool.transactionInPool('q')).to.equal(false);
        expect(calls.undo).to.equal(0);
        expect(ledger).to.equal(1000);
        done();
      });
    });

    it('should not undo an expired unconfirmed transaction that sync left undone', (done) => {
      const old = new Date(Date.now() - 24 * 3600 * 1000);

      fill([tx('a', 10, old)], () => {
        transactionPool.undoUnconfirmedList(() => {
          transactionPool.expireTransactions(() => {
            expect(calls.undo).to.equal(1);
            expect(ledger).to.equal(1000);
            done();
          });
        });
      });
    });

    describe('pending delegate registrations', () => {
      // u_isDelegate as the stubbed modules see it.
      let uIsDelegate;

      beforeEach(() => {
        uIsDelegate = 0;
        transactionPool.bind(
            { setAccountAndGet: (data, cb) => setImmediate(cb, null, { publicKey: SENDER, u_isDelegate: uIsDelegate }) },
            {
              applyUnconfirmed: (transaction, sender, cb) => {
                calls.apply++;
                uIsDelegate = 1;
                setImmediate(cb);
              },
              undoUnconfirmed: (transaction, cb) => {
                calls.undo++;
                uIsDelegate = 0;
                setImmediate(cb);
              }
            },
            { syncing: () => false }
        );
      });

      const registration = (id, receivedAt) => Object.assign(tx(id, 0, receivedAt), { type: 2 });

      it('should apply only one registration per sender', (done) => {
        fill([registration('d1'), registration('d2')], () => {
          expect(calls.apply).to.equal(1);
          expect(transactionPool.getUnconfirmedTransactionList().map((t) => t.id)).to.have.lengthOf(1);
          done();
        });
      });

      it('should leave no stale u_isDelegate when the only registration expires', (done) => {
        const old = new Date(Date.now() - 24 * 3600 * 1000);

        fill([registration('d1', old), registration('d2', old)], () => {
          transactionPool.expireTransactions(() => {
            expect(transactionPool.countUnconfirmed()).to.equal(0);
            expect(uIsDelegate).to.equal(0);
            done();
          });
        });
      });
    });

    describe('undo failures', () => {
      it('should request recovery and retain a transaction after an uncertain undo', (done) => {
        const failure = new UnconfirmedWriteError('Storage error');
        let recovery;
        fill([tx('a', 10)], () => {
          transactionPool.bind(
              {},
              {
                undoUnconfirmed: (transaction, cb) => setImmediate(cb, failure),
                recoverUnconfirmedState: (err) => { recovery = err; }
              },
              { syncing: () => false }
          );
          transactionPool.dropUnconfirmedTransaction({ id: 'a' }, (err) => {
            expect(err).to.equal(failure);
            expect(recovery).to.equal(failure);
            expect(transactionPool.isUnconfirmedApplied('a')).to.equal(true);
            done();
          });
        });
      });

      it('should keep an applied transaction whose undo fails on drop', (done) => {
        fill([tx('a', 10)], () => {
          transactionPool.bind(
              { setAccountAndGet: (data, cb) => setImmediate(cb, null, { publicKey: SENDER }) },
              { undoUnconfirmed: (transaction, cb) => setImmediate(cb, 'db down') },
              { syncing: () => false }
          );

          transactionPool.dropUnconfirmedTransaction({ id: 'a' }, (err) => {
            expect(err).to.equal('db down');
            expect(transactionPool.getUnconfirmedTransaction('a')).to.exist;
            expect(transactionPool.isUnconfirmedApplied('a')).to.equal(true);
            done();
          });
        });
      });

      it('should stop and report when undoing the list fails', (done) => {
        fill([tx('a', 10), tx('b', 20)], () => {
          transactionPool.bind(
              { setAccountAndGet: (data, cb) => setImmediate(cb, null, { publicKey: SENDER }) },
              {
                applyUnconfirmed: (transaction, sender, cb) => {
                  ledger -= transaction.amount;
                  setImmediate(cb);
                },
                undoUnconfirmed: (transaction, cb) => {
                  if (transaction.id === 'a') {
                    return setImmediate(cb, 'db down');
                  }
                  ledger += transaction.amount;
                  return setImmediate(cb);
                }
              },
              { syncing: () => false }
          );

          transactionPool.undoUnconfirmedList((err) => {
            expect(err).to.equal('db down');
            expect(transactionPool.isUnconfirmedApplied('a')).to.equal(true);
            expect(transactionPool.isUnconfirmedApplied('b')).to.equal(true);
            expect(ledger).to.equal(970);
            done();
          });
        });
      });
    });

    describe('dropUnconfirmedTransaction()', () => {
      it('should undo and remove an applied transaction', (done) => {
        fill([tx('a', 10)], () => {
          transactionPool.dropUnconfirmedTransaction({ id: 'a' }, (err) => {
            expect(err).to.not.exist;
            expect(transactionPool.transactionInPool('a')).to.equal(false);
            expect(ledger).to.equal(1000);
            done();
          });
        });
      });

      it('should not undo a transaction that is not in the pool', (done) => {
        transactionPool.dropUnconfirmedTransaction(tx('x', 10), (err) => {
          expect(err).to.not.exist;
          expect(calls.undo).to.equal(0);
          expect(ledger).to.equal(1000);
          done();
        });
      });
    });
  });

  // The scheduled bundle and expiry jobs mutate the pool, so they take the
  // same balancesSequence lock as block application (Chain.applyBlock).
  describe('scheduled jobs', () => {
    const Sequence = require('../../../helpers/sequence.js');

    it('should run the bundle and expiry jobs only after balancesSequence is free', async () => {
      removeQueuedJobs();

      const balancesSequence = new Sequence({});
      const events = [];
      let release;

      // Stands for a block being applied.
      balancesSequence.add((cb) => {
        events.push('block:start');
        release = () => {
          events.push('block:end');
          cb();
        };
      });

      const pool = new TransactionPool(
          1000,
          10,
          1000,
          {},
          { message: () => {} },
          { info: () => {}, error: () => {}, debug: () => {}, log: () => {} },
          balancesSequence
      );
      // jobsQueue.register ran both jobs once; they are waiting for the lock.
      pool.processBundled = (cb) => {
        events.push('bundle');
        setImmediate(cb);
      };
      pool.expireTransactions = (cb) => {
        events.push('expiry');
        setImmediate(cb, null, []);
      };
      removeQueuedJobs();

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).to.eql(['block:start']);

      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).to.eql(['block:start', 'block:end', 'bundle', 'expiry']);
    });
  });
});
