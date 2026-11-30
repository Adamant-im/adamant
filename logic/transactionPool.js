'use strict';

var async = require('async');
var constants = require('../helpers/constants.js');
var jobsQueue = require('../helpers/jobsQueue.js');
var transactionTypes = require('../helpers/transactionTypes.js');
const UnconfirmedWriteError = require('../helpers/unconfirmedWriteError.js');

// Private fields
var modules, library, self, __private = {};

/**
 * Initializes variables, sets bundled transaction timer and
 * transaction expiry timer.
 * @memberof module:transactions
 * @constructor
 * @classdesc Main transactionPool logic.
 * @implements {processBundled}
 * @implements {expireTransactions}
 * @param {number} broadcastInterval
 * @param {number} releaseLimit
 * @param {number} maxTxsPerQueue
 * @param {Transaction} transaction - Logic instance
 * @param {bus} bus
 * @param {object} logger
 * @param {Sequence} [balancesSequence] - Lock shared with block application; the
 *   expiry job mutates the unconfirmed state and must run inside it.
 */
// Constructor
function TransactionPool (broadcastInterval, releaseLimit, maxTxsPerQueue, transaction, bus, logger, balancesSequence) {
  library = {
    logger: logger,
    bus: bus,
    balancesSequence: balancesSequence,
    logic: {
      transaction: transaction
    },
    config: {
      broadcasts: {
        broadcastInterval: broadcastInterval,
        releaseLimit: releaseLimit
      },
      transactions: {
        maxTxsPerQueue: maxTxsPerQueue
      }
    }
  };
  self = this;

  self.unconfirmed = new Map();
  // Ids of unconfirmed transactions whose effects are currently applied to the
  // u_* mirror in mem_accounts. An entry of `unconfirmed` is not always applied:
  // sync undoes the whole pool and re-applies it only when it finishes, and a
  // failed block application leaves it undone until the next one. Undo and apply
  // consult this set so that neither runs twice for the same transaction.
  self.appliedUnconfirmed = new Set();
  self.bundled = new Map();
  self.queued = new Map();
  self.multisignature = new Map();

  self.expiryInterval = 30000;
  self.bundledInterval = library.config.broadcasts.broadcastInterval;
  self.bundleLimit = library.config.broadcasts.releaseLimit;

  // Runs a scheduled pool job inside balancesSequence, the lock shared with
  // block application and every other pool mutation (see Chain.applyBlock).
  function runLocked (work, cb) {
    if (library.balancesSequence) {
      return library.balancesSequence.add(work, function () {
        return setImmediate(cb);
      });
    }

    return work(cb);
  }

  // Bundled transaction timer. It verifies bundled transactions against the
  // confirmed state and queues them; a block applied between the check and the
  // enqueue could otherwise queue a transaction that block just confirmed.
  function nextBundle (cb) {
    runLocked(function (bundleCb) {
      self.processBundled(function (err) {
        if (err) {
          library.logger.log('transaction-pool', 'Bundled transaction timer', err);
        }
        return setImmediate(bundleCb);
      });
    }, cb);
  }

  jobsQueue.register('transactionPoolNextBundle', nextBundle, self.bundledInterval);

  // Transaction expiry timer. Expiring an applied unconfirmed transaction
  // undoes it, so it runs in the same lock.
  function nextExpiry (cb) {
    runLocked(function (expireCb) {
      self.expireTransactions(function (err) {
        if (err) {
          library.logger.log('transaction-pool', 'Transaction expiry timer', err);
        }
        return setImmediate(expireCb);
      });
    }, cb);
  }

  jobsQueue.register('transactionPoolNextExpiry', nextExpiry, self.expiryInterval);
}

// Public methods
/**
 * Bounds input parameters to private variable modules.
 * @param {Accounts} accounts
 * @param {Transactions} transactions
 * @param {Loader} loader
 */
TransactionPool.prototype.bind = function (accounts, transactions, loader) {
  modules = {
    accounts: accounts,
    transactions: transactions,
    loader: loader
  };
};

/**
 * Returns true if at least one of the index values are rather than 0.
 * Index values: unconfirmed, bundled, queued, multisignature.
 * @param {string} id
 * @return {boolean}
 */
TransactionPool.prototype.transactionInPool = function (id) {
  return [
    self.unconfirmed,
    self.bundled,
    self.queued,
    self.multisignature
  ].some((queue) => queue.has(id));
};

/**
 * Gets unconfirmed transactions based on transaction id.
 * @param {string} id
 * @return {transaction[]}
 */
TransactionPool.prototype.getUnconfirmedTransaction = function (id) {
  return self.unconfirmed.get(id);
};

/**
 * Gets bundled transactions based on transaction id.
 * @param {string} id
 * @return {transaction[]}
 * @todo This function is never called
 */
TransactionPool.prototype.getBundledTransaction = function (id) {
  return self.bundled.get(id);
};

/**
 * Gets queued transactions based on transaction id.
 * @param {string} id
 * @return {transaction[]}
 */
TransactionPool.prototype.getQueuedTransaction = function (id) {
  return self.queued.get(id);
};

/**
 * Gets multisignature transactions based on transaction id.
 * @param {string} id
 * @return {transaction[]}
 */
TransactionPool.prototype.getMultisignatureTransaction = function (id) {
  return self.multisignature.get(id);
};

/**
 * Gets unconfirmed transactions based on limit and reverse option.
 * @param {boolean} reverse
 * @param {number} [limit]
 * @return {getTransactionList} Calls getTransactionList
 */
TransactionPool.prototype.getUnconfirmedTransactionList = function (reverse, limit) {
  return __private.getTransactionList(self.unconfirmed, reverse, limit);
};

/**
 * Gets bundled transactions based on limit and reverse option.
 * @param {boolean} reverse
 * @param {number} [limit]
 * @return {getTransactionList} Calls getTransactionList
 */
TransactionPool.prototype.getBundledTransactionList = function (reverse, limit) {
  return __private.getTransactionList(self.bundled, reverse, limit);
};

/**
 * Gets queued transactions based on limit and reverse option.
 * @param {boolean} reverse
 * @param {number} [limit]
 * @return {getTransactionList} Calls getTransactionList
 */
TransactionPool.prototype.getQueuedTransactionList = function (reverse, limit) {
  return __private.getTransactionList(self.queued, reverse, limit);
};

/**
 * Gets multisignature transactions based on limit and reverse option.
 * @param {boolean} reverse
 * @param {boolean} ready
 * @param {number} [limit]
 * @return {getTransactionList} Calls getTransactionList
 * @todo Avoid mix sync/async implementations of the same function
 * @todo Change order extra parameter 'ready', move it to the end
 */
TransactionPool.prototype.getMultisignatureTransactionList = function (reverse, ready, limit) {
  if (ready) {
    return __private.getTransactionList(self.multisignature, reverse).filter(function (transaction) {
      return transaction.ready;
    });
  } else {
    return __private.getTransactionList(self.multisignature, reverse, limit);
  }
};

/**
 * Gets unconfirmed, multisignature and queued transactions based on limit and reverse option.
 * @implements {modules.transactions.getUnconfirmedTransactionList}
 * @implements {modules.transactions.getMultisignatureTransactionList}
 * @implements {modules.transactions.getQueuedTransactionList}
 * @param {boolean} reverse
 * @param {number} [limit]
 * @return {transaction[]} unconfirmed + multisignatures + queued
 * @todo limit is only implemented with queued.
 */
TransactionPool.prototype.getMergedTransactionList = function (reverse, limit) {
  var minLimit = (constants.maxTxsPerBlock + 2);

  if (limit <= minLimit || limit > constants.maxSharedTxs) {
    limit = minLimit;
  }

  var unconfirmed = modules.transactions.getUnconfirmedTransactionList(false, constants.maxTxsPerBlock);
  limit -= unconfirmed.length;

  var multisignatures = modules.transactions.getMultisignatureTransactionList(false, false, constants.maxTxsPerBlock);
  limit -= multisignatures.length;

  var queued = modules.transactions.getQueuedTransactionList(false, limit);
  limit -= queued.length;

  return unconfirmed.concat(multisignatures).concat(queued);
};

/**
 * Removes transaction from multisignature or queued and add it to unconfirmed.
 * @param {transaction} transaction
 * @implements {removeMultisignatureTransaction}
 * @implements {removeQueuedTransaction}
 */
TransactionPool.prototype.addUnconfirmedTransaction = function (transaction) {
  if (transaction.type === transactionTypes.MULTI || Array.isArray(transaction.signatures)) {
    self.removeMultisignatureTransaction(transaction.id);
  } else {
    self.removeQueuedTransaction(transaction.id);
  }

  if (self.unconfirmed.get(transaction.id) === undefined) {
    self.unconfirmed.set(transaction.id, transaction);
  }
};
/**
 * Removes id from unconfirmed index and transactions.
 * Also removes id from queued and multisignature.
 * @implements {removeQueuedTransaction}
 * @implements {removeMultisignatureTransaction}
 * @param {string} id
 */
TransactionPool.prototype.removeUnconfirmedTransaction = function (id) {
  self.unconfirmed.delete(id);
  self.appliedUnconfirmed.delete(id);

  self.removeQueuedTransaction(id);
  self.removeMultisignatureTransaction(id);
};

/**
 * Removes a transaction from every pool list. If its unconfirmed effects are
 * applied, undoes them first. Must run inside balancesSequence.
 * @implements {modules.transactions.undoUnconfirmed}
 * @param {transaction} transaction - Transaction, or an object with its id.
 * @param {function} cb - Callback function.
 * @return {setImmediateCallback} error | cb
 */
TransactionPool.prototype.dropUnconfirmedTransaction = function (transaction, cb) {
  var id = transaction.id;
  var pooled = self.unconfirmed.get(id);

  if (!pooled || !self.appliedUnconfirmed.has(id)) {
    self.removeUnconfirmedTransaction(id);
    return setImmediate(cb);
  }

  modules.transactions.undoUnconfirmed(pooled, function (err) {
    if (err) {
      // Keep the entry on a retryable read failure. An uncertain write closes
      // balancesSequence and drains the node before any retry can run.
      if (err instanceof UnconfirmedWriteError) {
        modules.transactions.recoverUnconfirmedState(err);
      }
      return setImmediate(cb, err);
    }

    self.removeUnconfirmedTransaction(id);
    return setImmediate(cb);
  });
};

/**
 * Whether the unconfirmed effects of a pooled transaction are applied.
 * @param {string} id
 * @return {boolean}
 */
TransactionPool.prototype.isUnconfirmedApplied = function (id) {
  return self.appliedUnconfirmed.has(id);
};

/**
 * Counts unconfirmed list index.
 * @return {number} unconfirmed length
 */
TransactionPool.prototype.countUnconfirmed = function () {
  return self.unconfirmed.size;
};

/**
 * Adds transaction to bundled list (index + transactions).
 * @param {transaction} transaction
 */
TransactionPool.prototype.addBundledTransaction = function (transaction) {
  if (self.bundled.get(transaction.id) === undefined) {
    self.bundled.set(transaction.id, transaction);
  }
};

/**
 * Deletes id from bundled list index.
 * @param {string} id
 */
TransactionPool.prototype.removeBundledTransaction = function (id) {
  self.bundled.delete(id);
};

/**
 * Counts bundled index list.
 * @return {number} total bundled index
 */
TransactionPool.prototype.countBundled = function () {
  return self.bundled.size;
};

/**
 * Adds transaction to queued list (index + transactions).
 * @param {transaction} transaction
 */
TransactionPool.prototype.addQueuedTransaction = function (transaction) {
  if (self.queued.get(transaction.id) === undefined) {
    self.queued.set(transaction.id, transaction);
  }
};

/**
 * Removes id from queued index and transactions.
 * @param {string} id
 */
TransactionPool.prototype.removeQueuedTransaction = function (id) {
  self.queued.delete(id);
};

/**
 * Counts queued index list.
 * @return {number} total queued index
 */
TransactionPool.prototype.countQueued = function () {
  return self.queued.size;
};

/**
 * Adds transaction to multisignature list (index + transactions).
 * @param {transaction} transaction
 */
TransactionPool.prototype.addMultisignatureTransaction = function (transaction) {
  if (self.multisignature.get(transaction.id) === undefined) {
    self.multisignature.set(transaction.id, transaction);
  }
};

/**
 * Removes id from multisignature index and transactions.
 * @param {string} id
 */
TransactionPool.prototype.removeMultisignatureTransaction = function (id) {
  self.multisignature.delete(id);
};

/**
 * Counts multisignature index list.
 * @return {number} total multisignature index
 */
TransactionPool.prototype.countMultisignature = function () {
  return self.multisignature.size;
};

/**
 * Calls processUnconfirmedTransaction for each transaction.
 * @implements {processUnconfirmedTransaction}
 * @param {transaction[]} transactions
 * @param {object} broadcast
 * @param {function} cb - Callback function.
 * @return {setImmediateCallback} err, transactions
 */
TransactionPool.prototype.receiveTransactions = function (transactions, broadcast, cb) {
  async.eachSeries(transactions, function (transaction, cb) {
    self.processUnconfirmedTransaction(transaction, broadcast, cb);
  }, function (err) {
    return setImmediate(cb, err, transactions);
  });
};

/**
 * Gets bundled transactions based on bundled limit.
 * Removes each transaction from bundled and process it.
 * @implements {getBundledTransactionList}
 * @implements {removeBundledTransaction}
 * @implements {processVerifyTransaction}
 * @implements {removeUnconfirmedTransaction}
 * @implements {queueTransaction}
 * @param {function} cb
 * @return {setImmediateCallback} err | cb
 */
TransactionPool.prototype.processBundled = function (cb) {
  var bundled = self.getBundledTransactionList(true, self.bundleLimit);

  async.eachSeries(bundled, function (transaction, eachSeriesCb) {
    if (!transaction) {
      return setImmediate(eachSeriesCb);
    }

    self.removeBundledTransaction(transaction.id);
    delete transaction.bundled;

    __private.processVerifyTransaction(transaction, true, function (err, sender) {
      if (err) {
        library.logger.debug('transaction-pool', 'Failed to process / verify bundled transaction: ' + transaction.id, err);
        self.removeUnconfirmedTransaction(transaction);
        return setImmediate(eachSeriesCb);
      } else {
        self.queueTransaction(transaction, function (err) {
          if (err) {
            library.logger.debug('transaction-pool', 'Failed to queue bundled transaction: ' + transaction.id, err);
          }
          return setImmediate(eachSeriesCb);
        });
      }
    });
  }, function (err) {
    return setImmediate(cb, err);
  });
};

/**
 * If transaction bundled, calls queue transaction.
 * Calls processVerifyTransaction.
 * @implements {transactionInPool}
 * @implements {queueTransaction}
 * @implements {processVerifyTransaction}
 * @param {transaction} transaction
 * @param {object} broadcast
 * @param {function} cb - Callback function.
 * @return {setImmediateCallback|queueTransaction} error | queueTransaction
 */
TransactionPool.prototype.processUnconfirmedTransaction = function (transaction, broadcast, cb) {
  if (self.transactionInPool(transaction.id)) {
    return setImmediate(cb, 'Transaction is already processed: ' + transaction.id);
  }

  // Inclusion metadata belongs to the block pipeline, not to pool submissions.
  delete transaction.blockId;

  if (transaction.bundled) {
    return self.queueTransaction(transaction, cb);
  }

  __private.processVerifyTransaction(transaction, broadcast, function (err) {
    if (!err) {
      return self.queueTransaction(transaction, cb);
    } else {
      return setImmediate(cb, err);
    }
  });
};

/**
 * Based on transaction bundled, type and signatures queues transaction into:
 * bundle, multisignature or queue.
 * @implements {countBundled}
 * @implements {addBundledTransaction}
 * @implements {countMultisignature}
 * @implements {addMultisignatureTransaction}
 * @implements {countQueued}
 * @implements {addQueuedTransaction}
 * @param {transaction} transaction
 * @param {function} cb - Callback function.
 * @return {setImmediateCallback} error | cb
 */
TransactionPool.prototype.queueTransaction = function (transaction, cb) {
  transaction.receivedAt = new Date();

  const { maxTxsPerQueue } = library.config.transactions;

  if (transaction.bundled) {
    if (self.countBundled() >= maxTxsPerQueue) {
      return setImmediate(cb, 'Transaction pool is full');
    } else {
      self.addBundledTransaction(transaction);
    }
  } else if (transaction.type === transactionTypes.MULTI || Array.isArray(transaction.signatures)) {
    if (self.countMultisignature() >= maxTxsPerQueue) {
      return setImmediate(cb, 'Transaction pool is full');
    } else {
      self.addMultisignatureTransaction(transaction);
    }
  } else {
    if (self.countQueued() >= maxTxsPerQueue) {
      return setImmediate(cb, 'Transaction pool is full');
    } else {
      self.addQueuedTransaction(transaction);
    }
  }

  return setImmediate(cb);
};

/**
 * Applies unconfirmed list to unconfirmed transactions list.
 * @implements {getUnconfirmedTransactionList}
 * @param {function} cb - Callback function.
 * @return {applyUnconfirmedList}
 */
TransactionPool.prototype.applyUnconfirmedList = function (cb) {
  return __private.applyUnconfirmedList(self.getUnconfirmedTransactionList(true), cb);
};

/**
 * Applies unconfirmed list to unconfirmed Ids.
 * @param {string[]} ids
 * @param {function} cb - Callback function.
 * @return {applyUnconfirmedList}
 */
TransactionPool.prototype.applyUnconfirmedIds = function (ids, cb) {
  return __private.applyUnconfirmedList(ids, cb);
};

/**
 * Undoes unconfirmed transactions.
 * @implements {getUnconfirmedTransactionList}
 * @implements {modules.transactions.undoUnconfirmed}
 * @implements {removeUnconfirmedTransaction}
 * @param {function} cb - Callback function.
 * @return {setImmediateCallback} Error, all pooled IDs and IDs actually rewound.
 */
TransactionPool.prototype.undoUnconfirmedList = function (cb) {
  var ids = [];
  const rewoundIds = [];

  async.eachSeries(self.getUnconfirmedTransactionList(false), function (transaction, eachSeriesCb) {
    if (transaction) {
      ids.push(transaction.id);

      if (!self.appliedUnconfirmed.has(transaction.id)) {
        // Already undone, for example by the sync phase that runs before the
        // blocks it applies. Undoing it again would credit u_balance twice.
        return setImmediate(eachSeriesCb);
      }

      modules.transactions.undoUnconfirmed(transaction, function (err) {
        if (err) {
          // Keep the entry and stop before applying a block over the pool.
          library.logger.error('transaction-pool', 'Failed to undo unconfirmed transaction: ' + transaction.id, err);
          if (err instanceof UnconfirmedWriteError) {
            modules.transactions.recoverUnconfirmedState(err);
          }
          return setImmediate(eachSeriesCb, err);
        }

        self.appliedUnconfirmed.delete(transaction.id);
        rewoundIds.push(transaction.id);
        return setImmediate(eachSeriesCb);
      });
    } else {
      return setImmediate(eachSeriesCb);
    }
  }, function (err) {
    if (err && !(err instanceof UnconfirmedWriteError)) {
      return self.applyUnconfirmedIds(rewoundIds, function (restoreErr) {
        return setImmediate(cb, restoreErr || err);
      });
    }
    return setImmediate(cb, err, ids, rewoundIds);
  });
};

/**
 * expires transactions.
 * @implements {__private.expireTransactions}
 * @implements {getUnconfirmedTransactionList}
 * @implements {getQueuedTransactionList}
 * @implements {getMultisignatureTransactionList}
 * @param {function} cb - Callback function.
 * @return {setImmediateCallback} error | ids[]
 */
TransactionPool.prototype.expireTransactions = function (cb) {
  var ids = [];

  async.waterfall([
    function (seriesCb) {
      __private.expireTransactions(self.getUnconfirmedTransactionList(true), ids, seriesCb);
    },
    function (res, seriesCb) {
      __private.expireTransactions(self.getQueuedTransactionList(true), res, seriesCb);
    },
    function (res, seriesCb) {
      __private.expireTransactions(self.getMultisignatureTransactionList(true, false), res, seriesCb);
    }
  ], function (err, ids) {
    return setImmediate(cb, err, ids);
  });
};

/**
 * Gets multisignatures and queued transactions based on pool size.
 * Adds unconfirmed transactions and returns unconfirmed list.
 * @implements {modules.loader.syncing}
 * @implements {countUnconfirmed}
 * @implements {getMultisignatureTransactionList}
 * @implements {getQueuedTransactionList}
 * @implements {addUnconfirmedTransaction}
 * @implements {applyUnconfirmedList}
 * @param {function} cb - Callback function
 * @return {setImmediateCallback|applyUnconfirmedList} for errors | with transactions
 */
TransactionPool.prototype.fillPool = function (cb) {
  if (modules.loader.syncing()) { return setImmediate(cb); }

  var unconfirmedCount = self.countUnconfirmed();
  library.logger.debug('transaction-pool', 'Transaction pool size: ' + unconfirmedCount);

  if (unconfirmedCount >= constants.maxTxsPerBlock) {
    return setImmediate(cb);
  } else {
    var spare = 0, spareMulti;
    var multisignatures;
    var multisignaturesLimit = 5;
    var transactions;

    spare = (constants.maxTxsPerBlock - unconfirmedCount);
    spareMulti = (spare >= multisignaturesLimit) ? multisignaturesLimit : 0;
    multisignatures = self.getMultisignatureTransactionList(true, true, multisignaturesLimit).slice(0, spareMulti);
    spare = Math.abs(spare - multisignatures.length);
    transactions = self.getQueuedTransactionList(true, constants.maxTxsPerBlock).slice(0, spare);
    transactions = multisignatures.concat(transactions);

    transactions.forEach(function (transaction) {
      self.addUnconfirmedTransaction(transaction);
    });

    return __private.applyUnconfirmedList(transactions, cb);
  }
};

// Private
/**
 * Gets reversed or limited transactions from input parameter.
 * @private
 * @param {transaction[]} transactions
 * @param {boolean} reverse
 * @param {number} [limit]
 * @return {transaction[]}
 */
__private.getTransactionList = function (transactions, reverse, limit) {
  let a = Array.from(transactions.values());

  a = reverse ? a.reverse() : a;

  if (limit) {
    a.splice(limit);
  }

  return a;
};

/**
 * Gets sender account, verifies multisignatures, gets requester,
 * process transaction and verifies.
 * @private
 * @implements {accounts.setAccountAndGet}
 * @implements {accounts.getAccount}
 * @implements {logic.transaction.process}
 * @implements {logic.transaction.verify}
 * @param {transaction} transaction
 * @param {object} broadcast
 * @param {function} cb - Callback function
 * @return {setImmediateCallback} errors | sender
 */
__private.processVerifyTransaction = function (transaction, broadcast, cb) {
  if (!transaction) {
    return setImmediate(cb, 'Missing transaction');
  }

  const signatures = transaction.signatures;
  if (signatures != null && (
    !Array.isArray(signatures) ||
    signatures.length > constants.multisigConstraints.keysgroup.maxItems + 1 ||
    signatures.some((signature) => typeof signature !== 'string' || !/^[0-9a-f]{128}$/i.test(signature))
  )) {
    return setImmediate(cb, 'Invalid transaction signatures');
  }

  async.waterfall([
    function setAccountAndGet (waterCb) {
      modules.accounts.setAccountAndGet({ publicKey: transaction.senderPublicKey }, waterCb);
    },
    function getRequester (sender, waterCb) {
      if (!sender) {
        return setImmediate(waterCb, 'Missing sender');
      }
      var multisignatures = Array.isArray(sender.multisignatures) && sender.multisignatures.length;

      if (multisignatures) {
        transaction.signatures = transaction.signatures || [];
      }

      if (transaction.requesterPublicKey && multisignatures) {
        modules.accounts.getAccount({ publicKey: transaction.requesterPublicKey }, function (err, requester) {
          if (!requester) {
            return setImmediate(waterCb, 'Requester not found');
          } else {
            return setImmediate(waterCb, null, sender, requester);
          }
        });
      } else {
        return setImmediate(waterCb, null, sender, null);
      }
    },
    function processTransaction (sender, requester, waterCb) {
      library.logic.transaction.process(transaction, sender, requester, function (err) {
        if (err) {
          return setImmediate(waterCb, err);
        } else {
          return setImmediate(waterCb, null, sender);
        }
      });
    },
    function normalizeTransaction (sender, waterCb) {
      try {
        transaction = library.logic.transaction.objectNormalize(transaction);
        return setImmediate(waterCb, null, sender);
      } catch (err) {
        return setImmediate(waterCb, err);
      }
    },
    function verifyTransaction (sender, waterCb) {
      try {
        library.logic.transaction.verify(transaction, sender, function (err) {
          return setImmediate(waterCb, err, sender);
        });
      } catch (err) {
        return setImmediate(waterCb, 'Failed to verify transaction');
      }
    },
    function checkPendingDelegateRegistration (sender, waterCb) {
      // Pool-only rule; block validation is unchanged. Delegate.verify checks
      // the confirmed isDelegate, so two registrations from one sender could
      // both be applied and share u_isDelegate/u_username: undoing one (on
      // expiry, for example) would clear the fields the other one set.
      if (transaction.type === transactionTypes.DELEGATE && sender.u_isDelegate) {
        return setImmediate(waterCb, 'Account already has a pending delegate registration');
      }

      return setImmediate(waterCb, null, sender);
    }
  ], function (err, sender) {
    if (!err) {
      if (transaction.type === transactionTypes.MULTI) {
        transaction.ready = library.logic.transaction.ready(transaction, sender);
      }
      library.bus.message('unconfirmedTransaction', transaction, broadcast);
    }

    return setImmediate(cb, err, sender);
  });
};

/**
 * Calls processVerifyTransaction for each transaction and applies
 * unconfirmed transaction.
 * @private
 * @implements {getUnconfirmedTransaction}
 * @implements {__private.processVerifyTransaction}
 * @implements {removeUnconfirmedTransaction}
 * @implements {modules.transactions.applyUnconfirmed}
 * @param {transaction[]} transactions
 * @param {function} cb - Callback function
 * @return {setImmediateCallback} error | cb
 */
__private.applyUnconfirmedList = function (transactions, cb) {
  async.eachSeries(transactions, function (transaction, eachSeriesCb) {
    if (typeof transaction === 'string') {
      transaction = self.getUnconfirmedTransaction(transaction);
    }
    if (!transaction) {
      return setImmediate(eachSeriesCb);
    }
    if (self.appliedUnconfirmed.has(transaction.id)) {
      // Already applied; applying it again would debit u_balance twice.
      return setImmediate(eachSeriesCb);
    }
    __private.processVerifyTransaction(transaction, false, function (err, sender) {
      if (err) {
        library.logger.error('transaction-pool', 'Failed to process / verify unconfirmed transaction: ' + transaction.id, err);
        self.removeUnconfirmedTransaction(transaction.id);
        return setImmediate(eachSeriesCb);
      }
      modules.transactions.applyUnconfirmed(transaction, sender, function (err) {
        if (err instanceof UnconfirmedWriteError) {
          modules.transactions.recoverUnconfirmedState(err);
          return setImmediate(eachSeriesCb, err);
        }
        if (err) {
          library.logger.error('transaction-pool', 'Failed to apply unconfirmed transaction: ' + transaction.id, err);
          self.removeUnconfirmedTransaction(transaction.id);
        } else if (self.unconfirmed.has(transaction.id)) {
          self.appliedUnconfirmed.add(transaction.id);
        }
        return setImmediate(eachSeriesCb);
      });
    });
  }, cb);
};

/**
 * Calculates timeout based on transaction.
 * @private
 * @param {transaction} transaction
 * @return {number} timeOut
 */
__private.transactionTimeOut = function (transaction) {
  if (transaction.type === transactionTypes.MULTI) {
    return (transaction.asset.multisignature.lifetime * 3600);
  } else if (Array.isArray(transaction.signatures)) {
    return (constants.unconfirmedTransactionTimeOut * 8);
  } else {
    return (constants.unconfirmedTransactionTimeOut);
  }
};

/**
 * Removes unconfirmed transactions if expired.
 * @private
 * @implements {__private.transactionTimeOut}
 * @implements {removeUnconfirmedTransaction}
 * @param {transaction[]} transactions
 * @param {string[]} parentIds
 * @param {function} cb - Callback function
 * @return {setImmediateCallback} error | ids[]
 */
__private.expireTransactions = function (transactions, parentIds, cb) {
  var ids = [];

  async.eachSeries(transactions, function (transaction, eachSeriesCb) {
    if (!transaction) {
      return setImmediate(eachSeriesCb);
    }

    var timeNow = Math.floor(Date.now() / 1000);
    var timeOut = __private.transactionTimeOut(transaction);
    // transaction.receivedAt is instance of Date
    var seconds = timeNow - Math.floor(transaction.receivedAt.getTime() / 1000);

    if (seconds > timeOut) {
      // An applied unconfirmed transaction must be undone before it leaves the
      // pool, or its u_* effects (u_balance debit, u_username, u_delegates…)
      // stay in mem_accounts until the next restart.
      return self.dropUnconfirmedTransaction(transaction, function (err) {
        if (err) {
          library.logger.error('transaction-pool', 'Failed to undo expired transaction: ' + transaction.id, err);
          return setImmediate(eachSeriesCb, err instanceof UnconfirmedWriteError ? err : null);
        }
        ids.push(transaction.id);
        library.logger.info('transaction-pool', 'Expired transaction: ' + transaction.id + ' received at: ' + transaction.receivedAt.toUTCString());
        return setImmediate(eachSeriesCb);
      });
    } else {
      return setImmediate(eachSeriesCb);
    }
  }, function (err) {
    return setImmediate(cb, err, ids.concat(parentIds));
  });
};

// Export
module.exports = TransactionPool;
