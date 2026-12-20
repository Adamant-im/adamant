'use strict';

var _ = require('lodash');
var async = require('async');
var crypto = require('crypto');
var Inserts = require('../../helpers/inserts.js');
var sql = require('../../sql/blocks.js');
var transactionTypes = require('../../helpers/transactionTypes.js');
const UnconfirmedWriteError = require('../../helpers/unconfirmedWriteError.js');

var modules, library, self, __private = {};

var ROLLBACK_STALL_LOG_MS = 10000;
var ROLLBACK_WAIT_TIMEOUT_MS = 30000;

/**
 * Initializes library.
 * @memberof module:blocks
 * @constructor
 * @classdesc Main Chain logic.
 * Allows set information.
 * @param {object} logger
 * @param {Block} block
 * @param {Transaction} transaction
 * @param {Database} db
 * @param {object} genesisblock
 * @param {bus} bus
 * @param {Sequence} balancesSequence
 * @param {ClientWs} clientWs - Client WebSocket event publisher
 */
function Chain (logger, block, transaction, db, genesisblock, bus, balancesSequence, clientWs) {
  library = {
    logger: logger,
    db: db,
    genesisblock: genesisblock,
    bus: bus,
    balancesSequence: balancesSequence,
    clientWs: clientWs,
    logic: {
      block: block,
      transaction: transaction
    }
  };
  self = this;

  library.logger.trace('blocks', 'Blocks->Chain: Submodule initialized.');
  return self;
}

/**
 * Save genesis block to database
 *
 * @async
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
Chain.prototype.saveGenesisBlock = function (cb) {
  // Check if genesis block ID already exists in the database
  // FIXME: Duplicated, there is another SQL query that we can use for that
  library.db.query(sql.getGenesisBlockId, { id: library.genesisblock.block.id }).then(function (rows) {
    var blockId = rows.length && rows[0].id;

    if (!blockId) {
      // If there is no block with genesis ID - save to database
      // WARNING: DB_WRITE
      self.saveBlock(library.genesisblock.block, function (err) {
        return setImmediate(cb, err);
      });
    } else {
      return setImmediate(cb);
    }
  }).catch(function (err) {
    library.logger.error('blocks', `An error occurred while trying to get genesis block id: ${err?.message || err}`, err.stack);
    return setImmediate(cb, 'Blocks#saveGenesisBlock error');
  });
};

/**
 * Save block with transactions to database
 *
 * @async
 * @param  {object}   block Full normalized block
 * @param  {Function} cb Callback function
 * @return {Function|afterSave} cb If SQL transaction was OK - returns afterSave execution,
 *                                 if not returns callback function from params (through setImmediate)
 * @return {string}   cb.err Error if occurred
 */
Chain.prototype.saveBlock = function (block, cb) {
  // Prepare and execute SQL transaction
  // WARNING: DB_WRITE
  library.db.tx(function (t) {
    // Create byte fields (buffers), and returns pseudo-row object promise-like
    var promise = library.logic.block.dbSave(block);
    // Initialize insert helper
    var inserts = new Inserts(promise, promise.values);

    return t.none(inserts.template(), promise.values).then(function () {
      return __private.promiseTransactions(t, block);
    });
  }).then(function () {
    // Execute afterSave for transactions
    return __private.afterSave(block, cb);
  }).catch(function (err) {
    library.logger.error('blocks', `An error occurred while trying to save block ${block?.id || block}: ${err?.message || err}`, err.stack);
    return setImmediate(cb, 'Blocks#saveBlock error');
  });
};

/**
 * Execute afterSave callback for transactions depends on transaction type
 *
 * @private
 * @async
 * @method afterSave
 * @param  {object}   block Full normalized block
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
__private.afterSave = function (block, cb) {
  library.bus.message('transactionsSaved', block.transactions);
  // Execute afterSave callbacks for each transaction, depends on tx type
  // see: logic.outTransfer.afterSave, logic.dapp.afterSave
  async.eachSeries(block.transactions, function (transaction, cb) {
    return library.logic.transaction.afterSave(transaction, cb);
  }, function (err) {
    return setImmediate(cb, err);
  });
};

/**
 * Build a sequence of transaction queries
 * // FIXME: Processing here is not clean
 *
 * @private
 * @method promiseTransactions
 * @param  {object} t SQL connection object
 * @param  {object} block Full normalized block
 * @return {Promise<void>}
 * @throws Will throw 'Invalid promise' when no promise, promise.values or promise.table
 */
__private.promiseTransactions = function (t, block) {
  if (_.isEmpty(block.transactions)) {
    return Promise.resolve();
  }

  var transactionIterator = function (transaction) {
    // Apply block ID to transaction
    transaction.blockId = block.id;
    transaction.height = block.height;
    transaction.block_timestamp = block.timestamp;
    // Create byte fields (buffers), and returns pseudo-row promise-like object
    return library.logic.transaction.dbSave(transaction);
  };

  var promiseGrouper = function (promise) {
    if (promise && promise.table) {
      return promise.table;
    } else {
      throw 'Invalid promise';
    }
  };

  var typeIterator = function (type) {
    var values = [];

    _.each(type, function (promise) {
      if (promise && promise.values) {
        values = values.concat(promise.values);
      } else {
        throw 'Invalid promise';
      }
    });

    // Initialize insert helper
    var inserts = new Inserts(type[0], values, true);
    // Prepare insert SQL query sequentially on the same pg client.
    return t.none(inserts.template(), inserts);
  };

  var promises = _.flatMap(block.transactions, transactionIterator);

  return _.toArray(_.groupBy(promises, promiseGrouper)).reduce(function (chain, type) {
    return chain.then(function () {
      return typeIterator(type);
    });
  }, Promise.resolve());
};

/**
 * Deletes block from blocks table
 *
 * @private
 * @async
 * @method deleteBlock
 * @param  {number}   blockId ID of block to delete
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err String if SQL error occurred, null if success
 */
Chain.prototype.deleteBlock = function (blockId, cb) {
  // Delete block with ID from blocks table
  // WARNING: DB_WRITE
  library.db.none(sql.deleteBlock, { id: blockId }).then(function () {
    return setImmediate(cb);
  }).catch(function (err) {
    library.logger.error('blocks', `An error occurred while trying to delete block ${blockId}: ${err?.message || err}`, err.stack);
    return setImmediate(cb, 'Blocks#deleteBlock error');
  });
};

/**
 * Deletes all blocks with height >= supplied block ID
 *
 * @public
 * @async
 * @method deleteAfterBlock
 * @param  {number}   blockId ID of block to begin with
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err SQL error
 * @return {object}   cb.res SQL response
 */
Chain.prototype.deleteAfterBlock = function (blockId, cb) {
  library.db.query(sql.deleteAfterBlock, { id: blockId }).then(function (res) {
    return setImmediate(cb, null, res);
  }).catch(function (err) {
    library.logger.error('blocks', `An error occurred while trying to delete all blocks with height greater than ${blockId}: ${err?.message || err}`, err.stack);
    return setImmediate(cb, 'Blocks#deleteAfterBlock error');
  });
};


/**
 * Apply genesis block's transactions to blockchain
 *
 * @private
 * @async
 * @method applyGenesisBlock
 * @param  {object}   block Full normalized genesis block
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
Chain.prototype.applyGenesisBlock = function (block, cb) {
  // Sort transactions included in block
  block.transactions = block.transactions.sort(function (a, b) {
    if (a.type === transactionTypes.VOTE) {
      return 1;
    } else {
      return 0;
    }
  });
  // Initialize block progress tracker
  var tracker = modules.blocks.utils.getBlockProgressLogger(block.transactions.length, block.transactions.length / 100, 'Genesis block loading');
  async.eachSeries(block.transactions, function (transaction, cb) {
    // Apply transactions through setAccountAndGet, bypassing unconfirmed/confirmed states
    // FIXME: Poor performance - every transaction cause SQL query to be executed
    // WARNING: DB_WRITE
    modules.accounts.setAccountAndGet({ publicKey: transaction.senderPublicKey }, function (err, sender) {
      if (err) {
        return setImmediate(cb, {
          message: err,
          transaction: transaction,
          block: block
        });
      }
      // Apply transaction to confirmed & unconfirmed balances
      // WARNING: DB_WRITE
      __private.applyTransaction(block, transaction, sender, cb);
      // Update block progress tracker
      tracker.applyNext();
    });
  }, function (err) {
    if (err) {
      // If genesis block is invalid, kill the node...
      return process.exit(0);
    } else {
      // Set genesis block as last block
      modules.blocks.lastBlock.set(block);
      // Tick round
      // WARNING: DB_WRITE
      modules.rounds.tick(block, cb);
    }
  });
};

/**
 * Apply transaction to unconfirmed and confirmed
 *
 * @private
 * @async
 * @method applyTransaction
 * @param  {object}   block Block object
 * @param  {object}   transaction Transaction object
 * @param  {object}   sender Sender account
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
__private.applyTransaction = function (block, transaction, sender, cb) {
  // FIXME: Not sure about flow here, when nodes have different transactions - 'applyUnconfirmed' can fail but 'apply' can be ok
  modules.transactions.applyUnconfirmed(transaction, sender, function (err) {
    if (err) {
      return setImmediate(cb, {
        message: err,
        transaction: transaction,
        block: block
      });
    }

    modules.transactions.apply(transaction, block, sender, function (err) {
      if (err) {
        return setImmediate(cb, {
          message: 'Failed to apply transaction: ' + transaction.id,
          transaction: transaction,
          block: block
        });
      }
      return setImmediate(cb);
    });
  });
};

/**
 * Apply verified block
 *
 * @private
 * @async
 * @method applyBlock
 * @emits  SIGTERM
 * @param  {object}   block Full normalized block
 * @param  {boolean}  broadcast Indicator that block needs to be broadcasted
 * @param  {Function} cb Callback function
 * @param  {boolean}  saveBlock Indicator that block needs to be saved to database
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
Chain.prototype.applyBlock = function (block, broadcast, cb, saveBlock) {
  // Block application mutates the confirmed and unconfirmed mem_accounts state and
  // rewinds/re-applies the transaction pool. It must not interleave with other pool
  // mutations (fillPool, received transactions, sync undo/apply phases), which run
  // in balancesSequence; popLastBlock uses the same sequence for the reverse path.
  // Mark block application as active while it waits for the lock too, so graceful
  // shutdown and the loader stall watchdog keep waiting for a queued apply.
  var released = false;
  var balanceBatchStarted = false;

  function releaseActive () {
    if (!released) {
      released = true;
      modules.blocks.isActive.set(false);
    }
  }

  function closeBalanceBatch (emitChanges) {
    if (!balanceBatchStarted) {
      return;
    }

    balanceBatchStarted = false;
    try {
      library.clientWs.endBalanceBatch(emitChanges);
    } catch (batchErr) {
      library.logger.debug(
          'ws-client-server',
          `Unable to finish balance event batch: ${batchErr?.message || batchErr}`,
          batchErr?.stack
      );
    }
  }

  function markBalanceBatchStarted () {
    balanceBatchStarted = true;
  }

  modules.blocks.isActive.set(true);
  library.balancesSequence.add(function (sequenceCb) {
    __private.applyBlock(
        block,
        broadcast,
        sequenceCb,
        saveBlock,
        releaseActive,
        closeBalanceBatch,
        markBalanceBatchStarted
    );
  }, function (err) {
    // A synchronous throw skips finalize. Close the batch and release isActive
    // here so later balance events and shutdown are not blocked.
    closeBalanceBatch(false);
    releaseActive();
    return setImmediate(cb, err);
  });
};

/**
 * Applies a block. Must run inside library.balancesSequence (see applyBlock).
 * @private
 * @param {object}   block Full block
 * @param {boolean}  broadcast Indicator that block needs to be broadcasted
 * @param {Function} cb Callback function
 * @param {boolean}  saveBlock Indicator that block needs to be saved to database
 * @param {Function} releaseActive Clears this apply's isActive count once.
 * @param {Function} closeBalanceBatch Ends this apply's balance batch once.
 * @param {Function} markBalanceBatchStarted Records that the batch was opened.
 */
__private.applyBlock = function (block, broadcast, cb, saveBlock, releaseActive, closeBalanceBatch, markBalanceBatchStarted) {
  if (
    library.clientWs &&
    typeof library.clientWs.beginBalanceBatch === 'function' &&
    typeof library.clientWs.endBalanceBatch === 'function'
  ) {
    try {
      library.clientWs.beginBalanceBatch();
      markBalanceBatchStarted();
    } catch (batchErr) {
      library.logger.debug(
          'ws-client-server',
          `Unable to begin balance event batch: ${batchErr?.message || batchErr}`,
          batchErr?.stack
      );
    }
  }

  // Transactions to rewind in case of error.
  var appliedTransactions = [];

  // List of unconfirmed transactions ids.
  var unconfirmedTransactionIds;
  // Set when a transaction of this block failed its unconfirmed apply.
  let unconfirmedStageFailed = false;

  async.series({
    // Rewind any unconfirmed transactions before applying block.
    // TODO: It should be possible to remove this call if we can guarantee that only this function is processing transactions atomically. Then speed should be improved further.
    // TODO: Other possibility, when we rebuild from block chain this action should be moved out of the rebuild function.
    undoUnconfirmedList: function (seriesCb) {
      modules.transactions.undoUnconfirmedList(function (err, ids) {
        if (err) {
          library.logger.error('transactions', 'Failed to undo unconfirmed list', err);
          return setImmediate(seriesCb, err);
        }
        unconfirmedTransactionIds = ids;
        return setImmediate(seriesCb);
      });
    },
    // Apply transactions to unconfirmed mem_accounts fields.
    applyUnconfirmed: function (seriesCb) {
      async.eachSeries(block.transactions, function (transaction, eachSeriesCb) {
        // DATABASE write
        modules.accounts.setAccountAndGet({ publicKey: transaction.senderPublicKey }, function (err, sender) {
          if (err) {
            return setImmediate(eachSeriesCb, err);
          }
          // DATABASE: write
          modules.transactions.applyUnconfirmed(transaction, sender, function (err) {
            if (err) {
              library.logger.error('transactions', 'Failed to apply unconfirmed transaction: ' + transaction.id, err);
              return setImmediate(eachSeriesCb, err);
            }

            appliedTransactions.push(transaction);
            return setImmediate(eachSeriesCb);
          });
        });
      }, function (applyErr) {
        if (!applyErr) {
          return setImmediate(seriesCb);
        }
        if (applyErr instanceof UnconfirmedWriteError) {
          modules.transactions.recoverUnconfirmedState(applyErr);
          return setImmediate(seriesCb, applyErr);
        }

        // Consensus rule: a failed unconfirmed apply does not reject the
        // block. Earlier versions unwind the staged transactions and then still
        // apply and save the block (their unwind callback drops the original
        // error); only a failed confirmed apply stops them. Rejecting here
        // would fork this node off on blocks the rest of the network accepts,
        // for example two registrations of one DApp name or two type-1
        // transactions from one sender. Unwind, continue, and rebuild the u_*
        // mirror from the confirmed state once the block is applied.
        unconfirmedStageFailed = true;
        library.logger.warn('blocks', 'Unconfirmed apply failed for a transaction in the block; applying the block confirmed and resetting the unconfirmed state', {
          id: block.id,
          height: block.height,
          error: applyErr
        });

        async.eachSeries(appliedTransactions.reverse(), (transaction, next) => {
          modules.transactions.undoUnconfirmed(transaction, next);
        }, function (undoErr) {
          if (undoErr) {
            const recoveryError = new UnconfirmedWriteError(undoErr);
            modules.transactions.recoverUnconfirmedState(recoveryError);
            return setImmediate(seriesCb, recoveryError);
          }

          return setImmediate(seriesCb);
        });
      });
    },
    // Block and transactions are ok.
    // Apply transactions to confirmed mem_accounts fields.
    applyConfirmed: function (seriesCb) {
      async.eachSeries(block.transactions, function (transaction, eachSeriesCb) {
        modules.accounts.getAccount({ publicKey: transaction.senderPublicKey }, function (err, sender) {
          if (err) {
            // Fatal error, memory tables will be inconsistent
            err = ['Failed to apply transaction:', transaction.id, '-', err].join(' ');
            library.logger.error('transactions', err, transaction);

            return process.exit(0);
          }
          // DATABASE: write
          modules.transactions.apply(transaction, block, sender, function (err) {
            if (err) {
              // Fatal error, memory tables will be inconsistent
              err = ['Failed to apply transaction:', transaction.id, '-', err].join(' ');
              library.logger.error('transactions', err, transaction);

              return process.exit(0);
            }
            // Transaction applied, removed from the unconfirmed list.
            modules.transactions.removeUnconfirmedTransaction(transaction.id);
            return setImmediate(eachSeriesCb);
          });
        });
      }, function (err) {
        return setImmediate(seriesCb, err);
      });
    },
    // After a failed unconfirmed apply the block's unconfirmed effects are
    // missing. The pool is fully rewound at this point, so the whole u_*
    // mirror must equal the confirmed state: reset it before the pool is
    // re-applied.
    resetUnconfirmedState: function (seriesCb) {
      if (!unconfirmedStageFailed) {
        return setImmediate(seriesCb);
      }

      modules.transactions.resetUnconfirmedState(function (err) {
        if (err) {
          const recoveryError = new UnconfirmedWriteError(err);
          modules.transactions.recoverUnconfirmedState(recoveryError);
          return setImmediate(seriesCb, recoveryError);
        }

        return setImmediate(seriesCb);
      });
    },
    // Optionally save the block to the database.
    saveBlock: function (seriesCb) {
      modules.blocks.lastBlock.set(block);

      if (saveBlock) {
        // DATABASE: write
        self.saveBlock(block, function (err) {
          if (err) {
            // Fatal error, memory tables will be inconsistent
            library.logger.error('blocks', 'Failed to save a block.', block);

            return process.exit(0);
          }

          library.logger.debug('blocks', 'Block applied correctly', {
            id: block.id,
            height: block.height,
            round: modules.rounds.calc(block.height),
            transactions: block.transactions.length
          });
          library.bus.message('newBlock', block, broadcast);

          // DATABASE write. Update delegates accounts
          modules.rounds.tick(block, seriesCb);
        });
      } else {
        library.bus.message('newBlock', block, broadcast);

        // DATABASE write. Update delegates accounts
        modules.rounds.tick(block, seriesCb);
      }
    },
    // Push back unconfirmed transactions list (minus the one that were on the block if applied correctly).
    // TODO: See undoUnconfirmedList discussion above.
    applyUnconfirmedIds: function (seriesCb) {
      // DATABASE write
      modules.transactions.applyUnconfirmedIds(unconfirmedTransactionIds, function (err) {
        return setImmediate(seriesCb, err);
      });
    }
  }, function (err) {
    function finalize (err) {
      closeBalanceBatch(!err && Boolean(saveBlock));

      if (
        !err &&
        saveBlock &&
        library.clientWs &&
        typeof library.clientWs.emitBlock === 'function'
      ) {
        try {
          library.clientWs.emitBlock(block);
        } catch (emitErr) {
          library.logger.debug(
              'ws-client-server',
              `Unable to publish block ${block.id}: ${emitErr?.message || emitErr}`,
              emitErr?.stack
          );
        }
      }

      // Allow shutdown, database writes are finished.
      releaseActive();

      // Nullify large objects.
      // Prevents memory leak during synchronization.
      appliedTransactions = unconfirmedTransactionIds = block = null;

      // Finish here if snapshotting.
      // FIXME: Not the best place to do that
      if (err === 'Snapshot finished') {
        library.logger.info('snapshot', err);
        process.emit('SIGTERM');
      }

      return setImmediate(cb, err);
    }

    if (!err && saveBlock && modules.memCheckpoints) {
      // Checkpoint on completed round boundaries, after the full applyBlock pipeline.
      // onBlockApplied holds the block-processing critical section only until the
      // checkpoint transaction has pinned its MVCC snapshot to this block; the table
      // copy then runs in the background against that frozen (REPEATABLE READ)
      // snapshot, so it can neither capture a later block nor stall block production.
      return modules.memCheckpoints.onBlockApplied(block, true, function () {
        return finalize(err);
      });
    }

    return finalize(err);
  });
};


/**
 * Records whether a rollback is waiting, reading, or mutating.
 * The timer lives outside the block and balance queues so a stuck worker is visible.
 * @param {object|null} state - Active rollback, or null when it has finished.
 * @return {void}
 */
__private.trackRollback = function (state) {
  if (__private.rollbackWatch && __private.rollbackWatch.timer) {
    clearInterval(__private.rollbackWatch.timer);
  }

  if (!state) {
    __private.rollbackWatch = null;
    return;
  }

  state.startedAt = Date.now();
  state.phaseStartedAt = state.startedAt;
  state.timer = setInterval(function () {
    library.logger.error('blocks', 'Rollback has not finished', {
      phase: state.phase,
      blockId: state.blockId,
      phaseElapsedMs: Date.now() - state.phaseStartedAt,
      elapsedMs: Date.now() - state.startedAt,
      balanceQueue: library.balancesSequence && typeof library.balancesSequence.count === 'function' ?
        library.balancesSequence.count() :
        null
    });
  }, ROLLBACK_STALL_LOG_MS);

  if (state.timer.unref) {
    state.timer.unref();
  }

  __private.rollbackWatch = state;
};

/**
 * Stops the rollback watchdog only when it still belongs to this rollback.
 * @param {object} state - Rollback that is finishing.
 * @return {void}
 */
__private.clearRollbackWatch = function (state) {
  if (__private.rollbackWatch === state) {
    __private.trackRollback(null);
  }
};

/**
 * @param {object} state - Rollback that owns the watchdog.
 * @param {string} phase - `reading`, `waiting`, or `mutating`.
 * @return {void}
 */
__private.setRollbackPhase = function (state, phase) {
  if (__private.rollbackWatch === state && state.phase !== phase) {
    state.phase = phase;
    state.phaseStartedAt = Date.now();
  }
};

/**
 * Deletes last block, undo transactions, recalculate round.
 * The parent block is already loaded. Balance writes stay on balancesSequence.
 *
 * @private
 * @async
 * @method popLastBlock
 * @param {block} oldLastBlock - Tip being removed.
 * @param {block} previousBlock - Parent that becomes the new tip.
 * @param {object} rollbackState - Watchdog state for this rollback.
 * @param {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error
 * @return {object}   cb.obj New last block
 */
__private.popLastBlock = function (oldLastBlock, previousBlock, rollbackState, cb) {
  // The parent was already loaded. Keep balance serialization for the writes.
  // Waiting has written nothing yet, so shutdown or a wait deadline can cancel it.
  modules.blocks.isActive.set(true);
  __private.setRollbackPhase(rollbackState, 'waiting');

  var settled = false;
  var cancelled = false;
  var mutating = false;
  var balanceBatchStarted = false;
  var waitTimer;
  var cleaningPoll;

  function closeBalanceBatch (emitChanges) {
    if (!balanceBatchStarted) {
      return;
    }

    balanceBatchStarted = false;
    try {
      library.clientWs.endBalanceBatch(emitChanges);
    } catch (batchErr) {
      library.logger.debug(
          'ws-client-server',
          `Unable to finish rollback balance event batch: ${batchErr?.message || batchErr}`,
          batchErr?.stack
      );
    }
  }

  function stopWaiting () {
    if (waitTimer) {
      clearTimeout(waitTimer);
      waitTimer = null;
    }
    if (cleaningPoll) {
      clearInterval(cleaningPoll);
      cleaningPoll = null;
    }
  }

  function finish (err, newLastBlock) {
    if (settled) {
      return;
    }

    settled = true;
    stopWaiting();
    modules.blocks.isActive.set(false);
    return setImmediate(cb, err, newLastBlock);
  }

  function cancelWait (reason) {
    if (settled || mutating) {
      return;
    }

    cancelled = true;
    finish(reason);
  }

  waitTimer = setTimeout(function () {
    cancelWait('Rollback timed out waiting for the balance queue');
  }, ROLLBACK_WAIT_TIMEOUT_MS);

  if (waitTimer.unref) {
    waitTimer.unref();
  }

  cleaningPoll = setInterval(function () {
    if (
      modules.blocks.isCleaning &&
      typeof modules.blocks.isCleaning.get === 'function' &&
      modules.blocks.isCleaning.get()
    ) {
      cancelWait('Cleaning up');
    }
  }, 250);

  if (cleaningPoll.unref) {
    cleaningPoll.unref();
  }

  library.balancesSequence.add(function (cb) {
    if (cancelled || settled) {
      return setImmediate(cb, 'Rollback cancelled before mutation');
    }

    var currentTip = modules.blocks.lastBlock.get();

    if (!currentTip || currentTip.id !== oldLastBlock.id) {
      return setImmediate(cb, 'Rollback tip changed before mutation');
    }

    if (
      modules.blocks.isCleaning &&
      typeof modules.blocks.isCleaning.get === 'function' &&
      modules.blocks.isCleaning.get()
    ) {
      return setImmediate(cb, 'Cleaning up');
    }

    mutating = true;
    stopWaiting();
    __private.setRollbackPhase(rollbackState, 'mutating');

    // Start the balance batch only after this rollback owns the write path.
    // A cancelled wait must not open or discard another operation's batch.
    if (
      library.clientWs &&
      typeof library.clientWs.beginBalanceBatch === 'function' &&
      typeof library.clientWs.endBalanceBatch === 'function'
    ) {
      try {
        library.clientWs.beginBalanceBatch();
        balanceBatchStarted = true;
      } catch (batchErr) {
        library.logger.debug(
            'ws-client-server',
            `Unable to begin rollback balance event batch: ${batchErr?.message || batchErr}`,
            batchErr?.stack
        );
      }
    }

    function finishMutation (err, newLastBlock) {
      closeBalanceBatch(!err);
      return setImmediate(cb, err, newLastBlock);
    }

    // Reverse order of transactions in last blocks...
    async.eachSeries((oldLastBlock.transactions || []).slice().reverse(), function (transaction, cb) {
      async.series([
        function (cb) {
          // Retrieve sender by public key
          modules.accounts.getAccount({ publicKey: transaction.senderPublicKey }, function (err, sender) {
            if (err) {
              return setImmediate(cb, err);
            }
            // Undoing confirmed tx - refresh confirmed balance (see: logic.transaction.undo, logic.transfer.undo)
            // WARNING: DB_WRITE
            modules.transactions.undo(transaction, oldLastBlock, sender, cb);
          });
        }, function (cb) {
          // Undoing unconfirmed tx - refresh unconfirmed balance (see: logic.transaction.undoUnconfirmed)
          // WARNING: DB_WRITE
          modules.transactions.undoUnconfirmed(transaction, cb);
        }, function (cb) {
          return setImmediate(cb);
        }
      ], cb);
    }, function (err) {
      if (err) {
        // Fatal error, memory tables will be inconsistent
        library.logger.error('transactions', 'Failed to undo transactions', err);

        return process.exit(0);
      }

      // Perform backward tick on rounds
      // WARNING: DB_WRITE
      modules.rounds.backwardTick(oldLastBlock, previousBlock, function (err) {
        if (err) {
          // Fatal error, memory tables will be inconsistent
          library.logger.error('transactions', 'Failed to perform backwards tick', err);

          return process.exit(0);
        }

        // Delete last block from blockchain
        // WARNING: Db_WRITE
        self.deleteBlock(oldLastBlock.id, function (err) {
          if (err) {
            // Fatal error, memory tables will be inconsistent
            library.logger.error('blocks', 'Failed to delete block', err);

            return process.exit(0);
          }

          // Publish the parent before this worker releases balancesSequence.
          modules.blocks.lastBlock.set(previousBlock);
          return finishMutation(null, previousBlock);
        });
      });
    });
  }, function (err, newLastBlock) {
    // A synchronous throw skips finishMutation. Close the batch here so later
    // balance events are not queued forever.
    closeBalanceBatch(false);
    finish(err, newLastBlock);
  });
};

/**
 * Deletes last block
 *
 * @public
 * @async
 * @method deleteLastBlock
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 * @return {object}   cb.obj New last block
 */
Chain.prototype.deleteLastBlock = function (cb) {
  var lastBlock = modules.blocks.lastBlock.get();
  library.logger.warn('blocks', 'Deleting last block', lastBlock);

  if (lastBlock.height === 1) {
    return setImmediate(cb, 'Cannot delete genesis block');
  }

  if (
    modules.blocks.isCleaning &&
    typeof modules.blocks.isCleaning.get === 'function' &&
    modules.blocks.isCleaning.get()
  ) {
    return setImmediate(cb, 'Cleaning up');
  }

  var rollbackState = {
    phase: 'reading',
    blockId: lastBlock.id
  };

  modules.blocks.isActive.set(true);
  __private.trackRollback(rollbackState);

  modules.blocks.utils.loadBlockById(lastBlock.previousBlock, function (readErr, previousBlock) {
    if (readErr || !previousBlock) {
      modules.blocks.isActive.set(false);
      __private.clearRollbackWatch(rollbackState);
      library.logger.error('blocks', 'Rollback stopped before the first write', readErr || 'previousBlock is null');
      return setImmediate(cb, readErr || 'previousBlock is null');
    }

    var currentTip = modules.blocks.lastBlock.get();

    if (!currentTip || currentTip.id !== lastBlock.id) {
      modules.blocks.isActive.set(false);
      __private.clearRollbackWatch(rollbackState);
      return setImmediate(cb, 'Rollback tip changed before mutation');
    }

    if (
      modules.blocks.isCleaning &&
      typeof modules.blocks.isCleaning.get === 'function' &&
      modules.blocks.isCleaning.get()
    ) {
      modules.blocks.isActive.set(false);
      __private.clearRollbackWatch(rollbackState);
      return setImmediate(cb, 'Cleaning up');
    }

    __private.deleteLoadedTip(lastBlock, previousBlock, rollbackState, cb);
  });
};

/**
 * Undoes a tip whose parent has already been loaded.
 * @param {object} lastBlock - Tip being removed.
 * @param {object} previousBlock - Parent that becomes the new tip.
 * @param {object} rollbackState - Watchdog state for this rollback.
 * @param {Function} cb - Callback.
 * @return {void}
 */
__private.deleteLoadedTip = function (lastBlock, previousBlock, rollbackState, cb) {
  // Delete last block, replace last block with previous block, undo things
  __private.popLastBlock(lastBlock, previousBlock, rollbackState, function (err, newLastBlock) {
    if (err) {
      library.logger.error('blocks', 'An error occurred while deleting last block', lastBlock);
    } else {
      // The worker already published the parent. Do not write lastBlock again:
      // balancesSequence may already have applied a newer tip.
      lastBlock = newLastBlock;
    }
    modules.blocks.isActive.set(false);
    __private.clearRollbackWatch(rollbackState);
    return setImmediate(cb, err, lastBlock);
  });
};

/**
 * Recover chain - wrapper for deleteLastBlock.
 * Logs the removed and replacement blocks so recovery decisions can be audited.
 *
 * @private
 * @async
 * @method recoverChain
 * @param  {Function} cb Callback function
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
Chain.prototype.recoverChain = function (cb) {
  var lastBlock = modules.blocks.lastBlock.get();

  library.logger.warn('blocks', 'Chain comparison failed, deleting last block', {
    lastBlockId: lastBlock.id,
    lastBlockHeight: lastBlock.height
  });
  self.deleteLastBlock(function (err, newLastBlock) {
    if (err) {
      library.logger.error('blocks', 'Recovery failed', err);
    } else {
      library.logger.info('blocks', 'Last block deleted, new last block', {
        id: newLastBlock.id,
        height: newLastBlock.height
      });
    }
    return setImmediate(cb, err);
  });
};

/**
 * Handle modules initialization:
 * - accounts
 * - blocks
 * - rounds
 * - transactions
 * @param {modules} scope Exposed modules
 */
Chain.prototype.onBind = function (scope) {
  library.logger.trace('blocks', 'Blocks->Chain: Shared modules bind.');
  modules = {
    accounts: scope.accounts,
    blocks: scope.blocks,
    rounds: scope.rounds,
    transactions: scope.transactions,
    memCheckpoints: scope.memCheckpoints
  };

  // Set module as loaded
  __private.loaded = true;
};

module.exports = Chain;
