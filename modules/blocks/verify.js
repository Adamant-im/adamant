'use strict';

var async = require('async');
var BlockReward = require('../../logic/blockReward.js');
var constants = require('../../helpers/constants.js');
var crypto = require('crypto');
var slots = require('../../helpers/slots.js');
var sql = require('../../sql/blocks.js');
var exceptions = require('../../helpers/exceptions.js');

var modules, library, self, __private = {};

__private.blockReward = new BlockReward();
__private.CLOCK_SYNC_HINT = 'Verify local system time is synchronized with world time (NTP).';

function Verify (logger, block, transaction, db) {
  library = {
    logger: logger,
    db: db,
    logic: {
      block: block,
      transaction: transaction
    }
  };
  self = this;

  library.logger.trace('blocks', 'Blocks->Verify: Submodule initialized.');
  return self;
}

/**
 * Check transaction - perform transaction validation when processing block
 * FIXME: Some checks are probably redundant, see: logic.transactionPool
 *
 * @private
 * @async
 * @method checkTransaction
 * @param  {object}   block Block object
 * @param  {object}   transaction Transaction object
 * @param  {Function} cb Callback function
 * @param  {Function} [shouldStop] Optional predicate; when it returns true the
 *   fork-2 unconfirmed-pool write is skipped so an aborted sync run performs no
 *   pre-apply state mutation.
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
__private.checkTransaction = function (block, transaction, cb, shouldStop) {
  async.waterfall([
    function (waterCb) {
      try {
        // Calculate transaction ID
        // FIXME: Can have poor performance, because of hash calculation
        transaction.id = library.logic.transaction.getId(transaction);
      } catch (e) {
        return setImmediate(waterCb, e.toString());
      }
      // Apply block ID to transaction
      transaction.blockId = block.id;
      return setImmediate(waterCb);
    },
    function (waterCb) {
      // Check if transaction is already in database, otherwise fork 2.
      // DATABASE: read only
      library.logic.transaction.checkConfirmed(transaction, function (err) {
        if (err) {
          // Fork: Transaction already confirmed.
          modules.delegates.fork(block, 2);

          if (shouldStop && shouldStop()) {
            // Sync aborted: do not mutate the volatile unconfirmed pool. The
            // block is rejected anyway and the pool is rebuilt on the next run.
            library.logger.debug('blocks', 'Skipping unconfirmed undo: sync aborted', { id: transaction.id });
            return setImmediate(waterCb, err);
          }

          // Drop the offending transaction from the pool. Its unconfirmed effects
          // are undone only if this node applied it: the block's copy is usually
          // not in the pool at all (the pool rejects confirmed transactions), and
          // undoing it unconditionally credited u_balance and cleared u_* fields
          // that this node had never set.
          // DATABASE: write
          modules.transactions.dropUnconfirmedTransaction(transaction, function (err2) {
            return setImmediate(waterCb, err2 || err);
          }, shouldStop);
        } else {
          return setImmediate(waterCb);
        }
      });
    },
    function (waterCb) {
      // Get account from database if any (otherwise cold wallet).
      // DATABASE: read only
      modules.accounts.getAccount({ publicKey: transaction.senderPublicKey }, waterCb);
    },
    function (sender, waterCb) {
      // Check if transaction id valid against database state (mem_* tables).
      // DATABASE: read only
      library.logic.transaction.verify(transaction, sender, waterCb);
    }
  ], function (err) {
    return setImmediate(cb, err);
  });
};

/**
 * Set height according to the given last block
 *
 * @private
 * @method verifyBlock
 * @method verifyReceipt
 * @param  {object}  block Target block
 * @param  {object}  lastBlock Last block
 * @return {object}  block Target block
 */
__private.setHeight = function (block, lastBlock) {
  block.height = lastBlock.height + 1;

  return block;
};

/**
 * Verify block signature
 *
 * @private
 * @method verifyBlock
 * @method verifyReceipt
 * @param  {object}  block Target block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifySignature = function (block, result) {
  var valid;

  try {
    valid = library.logic.block.verifySignature(block);
  } catch (e) {
    result.errors.push(e.toString());
  }

  if (!valid) {
    result.errors.push('Failed to verify block signature');
  }

  return result;
};

/**
 * Verify previous block
 *
 * @private
 * @method verifyBlock
 * @method verifyReceipt
 * @param  {object}  block Target block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifyPreviousBlock = function (block, result) {
  if (!block.previousBlock && block.height !== 1) {
    result.errors.push('Invalid previous block');
  }

  return result;
};

/**
 * Verify block version
 *
 * @private
 * @method verifyBlock
 * @method verifyReceipt
 * @param  {object}  block Target block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifyVersion = function (block, result) {
  if (block.version > 0) {
    result.errors.push('Invalid block version');
  }

  return result;
};

/**
 * Verify block reward
 *
 * @private
 * @method verifyBlock
 * @method verifyReceipt
 * @param  {object}  block Target block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifyReward = function (block, result) {
  var expectedReward = __private.blockReward.calcReward(block.height);

  if (block.height !== 1 && expectedReward !== block.reward && exceptions.blockRewards.indexOf(block.id) === -1) {
    result.errors.push(['Invalid block reward:', block.reward, 'expected:', expectedReward].join(' '));
  }

  return result;
};

/**
 * Verify block id
 *
 * @private
 * @method verifyBlock
 * @method verifyReceipt
 * @param  {object}  block Target block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifyId = function (block, result) {
  try {
    // Get block ID
    // FIXME: Why we don't have it?
    block.id = library.logic.block.getId(block);
  } catch (e) {
    result.errors.push(e.toString());
  }

  return result;
};

/**
 * Verify block payload (transactions)
 *
 * @private
 * @method verifyBlock
 * @method verifyReceipt
 * @param  {object}  block Target block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifyPayload = function (block, result) {
  if (block.payloadLength > constants.maxPayloadLength) {
    result.errors.push('Payload length is too long');
  }

  if (block.transactions.length !== block.numberOfTransactions) {
    result.errors.push('Included transactions do not match block transactions count');
  }

  if (block.transactions.length > constants.maxTxsPerBlock) {
    result.errors.push('Number of transactions exceeds maximum per block');
  }

  var totalAmount = 0;
  var totalFee = 0;
  var payloadHash = crypto.createHash('sha256');
  var appliedTransactions = {};

  for (var i in block.transactions) {
    var transaction = block.transactions[i];
    var bytes;

    try {
      bytes = library.logic.transaction.getBytes(transaction);
    } catch (e) {
      result.errors.push(e.toString());
    }

    if (appliedTransactions[transaction.id]) {
      result.errors.push('Encountered duplicate transaction: ' + transaction.id);
    }

    appliedTransactions[transaction.id] = transaction;
    if (bytes) { payloadHash.update(bytes); }
    totalAmount += transaction.amount;
    totalFee += transaction.fee;
  }

  if (payloadHash.digest().toString('hex') !== block.payloadHash) {
    result.errors.push('Invalid payload hash');
  }

  if (totalAmount !== block.totalAmount) {
    result.errors.push('Invalid total amount');
  }

  if (totalFee !== block.totalFee) {
    result.errors.push('Invalid total fee');
  }

  return result;
};

/**
 * Verify block for fork cause one
 *
 * @private
 * @method verifyBlock
 * @param  {object}  block Target block
 * @param  {object}  lastBlock Last block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifyForkOne = function (block, lastBlock, result) {
  if (block.previousBlock && block.previousBlock !== lastBlock.id) {
    modules.delegates.fork(block, 1);
    result.errors.push(['Invalid previous block:', block.previousBlock, 'expected:', lastBlock.id].join(' '));
  }

  return result;
};

/**
 * Verify block slot according to timestamp
 *
 * @private
 * @method verifyBlock
 * @param  {object}  block Target block
 * @param  {object}  lastBlock Last block
 * @param  {object}  result Verification results
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
__private.verifyBlockSlot = function (block, lastBlock, result) {
  var blockSlotNumber = slots.getSlotNumber(block.timestamp);
  var lastBlockSlotNumber = slots.getSlotNumber(lastBlock.timestamp);
  var currentSlotNumber = slots.getSlotNumber();

  if (blockSlotNumber > currentSlotNumber) {
    result.errors.push([
      'Invalid block timestamp: block slot is in the future',
      '(block slot', blockSlotNumber + ', current slot', currentSlotNumber + ').',
      __private.CLOCK_SYNC_HINT
    ].join(' '));
  }

  if (blockSlotNumber <= lastBlockSlotNumber) {
    result.errors.push([
      'Invalid block timestamp: block slot is in the past relative to the chain tip',
      '(block slot', blockSlotNumber + ', last block slot', lastBlockSlotNumber + ').',
      __private.CLOCK_SYNC_HINT
    ].join(' '));
  }

  return result;
};

/**
 * Logs block verification failure at warn level only when every error is a
 * slot/timestamp issue (typically a local clock skew), otherwise at error level.
 * A block that mixes a timestamp error with signature/id/reward/payload failures
 * stays at error level so security and peer-abuse signals are not softened.
 * @private
 * @param {string} loggerModule
 * @param {object} block
 * @param {object} check
 */
__private.logBlockVerificationFailure = function (loggerModule, block, check) {
  var message = ['Block', block.id, 'verification failed'].join(' ');
  var details = check.errors.join(', ');
  var onlyTimestampIssues = check.errors.length > 0 && check.errors.every(function (error) {
    return String(error).indexOf('Invalid block timestamp:') === 0;
  });

  if (onlyTimestampIssues) {
    library.logger.warn(loggerModule, message + ' ' + details);
  } else {
    library.logger.error(loggerModule, message, details);
  }
};

/**
 * Verify block before fork detection and return all possible errors related to block
 *
 * @public
 * @method verifyReceipt
 * @param  {object}  block Full block
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
Verify.prototype.verifyReceipt = function (block) {
  var lastBlock = modules.blocks.lastBlock.get();

  block = __private.setHeight(block, lastBlock);

  var result = { verified: false, errors: [] };

  result = __private.verifySignature(block, result);
  result = __private.verifyPreviousBlock(block, result);
  result = __private.verifyVersion(block, result);
  result = __private.verifyReward(block, result);
  result = __private.verifyId(block, result);
  result = __private.verifyPayload(block, result);

  result.verified = result.errors.length === 0;
  result.errors.reverse();

  return result;
};

/**
 * Logs block verification failure at warn level for slot/timestamp issues,
 * otherwise at error level.
 * @public
 * @param {string} loggerModule
 * @param {object} block
 * @param {object} check
 */
Verify.prototype.logVerificationFailure = function (loggerModule, block, check) {
  __private.logBlockVerificationFailure(loggerModule, block, check);
};

/**
 * Verify block before processing and return all possible errors related to block
 *
 * @public
 * @method verifyBlock
 * @param  {object}  block Full block
 * @return {object}  result Verification results
 * @return {boolean} result.verified Indicator that verification passed
 * @return {Array}   result.errors Array of validation errors
 */
Verify.prototype.verifyBlock = function (block) {
  var lastBlock = modules.blocks.lastBlock.get();

  block = __private.setHeight(block, lastBlock);

  var result = { verified: false, errors: [] };

  result = __private.verifySignature(block, result);
  result = __private.verifyPreviousBlock(block, result);
  result = __private.verifyVersion(block, result);
  result = __private.verifyReward(block, result);
  result = __private.verifyId(block, result);
  result = __private.verifyPayload(block, result);

  result = __private.verifyForkOne(block, lastBlock, result);
  result = __private.verifyBlockSlot(block, lastBlock, result);

  result.verified = result.errors.length === 0;
  result.errors.reverse();

  return result;
};

/**
 * Main function to process a block
 * - Verify the block looks ok
 * - Verify the block is compatible with database state (DATABASE readonly)
 * - Apply the block to database if both verifications are ok
 *
 * @async
 * @public
 * @method processBlock
 * @param  {object}   block Full block
 * @param  {boolean}  broadcast Indicator that block needs to be broadcasted
 * @param  {Function} cb Callback function
 * @param  {boolean}  saveBlock Indicator that block needs to be saved to database
 * @param  {Function} [shouldStop] Optional predicate; when it returns true the
 *   block is verified but not applied. Used by the loader so a sync run that was
 *   aborted (e.g. by the stall watchdog) can never apply a block, regardless of
 *   where it was parked when the abort happened.
 * @return {Function} cb Callback function from params (through setImmediate)
 * @return {object}   cb.err Error if occurred
 */
Verify.prototype.processBlock = function (block, broadcast, cb, saveBlock, shouldStop) {
  if (modules.blocks.isCleaning.get()) {
    // Break processing if node shutdown requested
    return setImmediate(cb, 'Cleaning up');
  } else if (!__private.loaded) {
    // Break processing if blockchain is not loaded
    return setImmediate(cb, 'Blockchain is loading');
  }

  async.series({
    normalizeBlock: function (seriesCb) {
      try {
        block = library.logic.block.objectNormalize(block);
      } catch (err) {
        return setImmediate(seriesCb, err);
      }

      return setImmediate(seriesCb);
    },
    verifyBlock: function (seriesCb) {
      // Sanity check of the block, if values are coherent
      // No access to database
      var check = self.verifyBlock(block);

      if (!check.verified) {
        __private.logBlockVerificationFailure('blocks', block, check);
        return setImmediate(seriesCb, check.errors[0]);
      }

      return setImmediate(seriesCb);
    },
    checkExists: function (seriesCb) {
      // Check if block id is already in the database (very low probability of hash collision)
      // TODO: In case of hash-collision, to me it would be a special auto-fork...
      // DATABASE: read only
      library.db.query(sql.getBlockId, { id: block.id }).then(function (rows) {
        if (rows.length > 0) {
          return setImmediate(seriesCb, ['Block', block.id, 'already exists'].join(' '));
        } else {
          return setImmediate(seriesCb);
        }
      }).catch(function (err) {
        // Without this handler a rejected query never resolves the series step,
        // which silently stalls block processing (and can wedge the sync loader).
        library.logger.error('blocks', `Failed to check block existence for ${block.id}: ${err?.message || err}`, err && err.stack);
        return setImmediate(seriesCb, 'Blocks#checkExists error');
      });
    },
    validateBlockSlot: function (seriesCb) {
      // Check if block was generated by the right active delegate. Otherwise, fork 3
      // DATABASE: Read only to mem_accounts to extract active delegate list
      modules.delegates.validateBlockSlot(block, function (err) {
        if (err) {
          // Fork: Delegate does not match calculated slot
          modules.delegates.fork(block, 3);
          return setImmediate(seriesCb, err);
        } else {
          return setImmediate(seriesCb);
        }
      });
    },
    checkTransactions: function (seriesCb) {
      // Check against the mem_* tables that we can perform the transactions included in the block
      async.eachSeries(block.transactions, function (transaction, eachSeriesCb) {
        __private.checkTransaction(block, transaction, eachSeriesCb, shouldStop);
      }, function (err) {
        return setImmediate(seriesCb, err);
      });
    }
  }, function (err) {
    if (err) {
      return setImmediate(cb, err);
    } else if (shouldStop && shouldStop()) {
      // The sync run owning this block was aborted (e.g. by the loader stall
      // watchdog) while the block was being verified. Stop here, before the only
      // state mutation: applyBlock() writes mem/account/round state outside
      // library.sequence, so applying now could race a freshly started run.
      library.logger.debug('blocks', 'Skipping block application: sync aborted before apply', { id: block.id });
      return setImmediate(cb, 'Sync aborted before applying block');
    } else {
      // The block and the transactions are OK i.e:
      // * Block and transactions have valid values (signatures, block slots, etc...)
      // * The check against database state passed (for instance sender has enough ADM, votes are under 101, etc...)
      // We thus update the database with the transactions values, save the block and tick it
      modules.blocks.chain.applyBlock(block, broadcast, cb, saveBlock);
    }
  });
};

/**
 * Handle modules initialization
 * - accounts
 * - blocks
 * - delegates
 * - transactions
 * @param {modules} scope Exposed modules
 */
Verify.prototype.onBind = function (scope) {
  library.logger.trace('blocks', 'Blocks->Verify: Shared modules bind.');
  modules = {
    accounts: scope.accounts,
    blocks: scope.blocks,
    delegates: scope.delegates,
    transactions: scope.transactions
  };


  // Set module as loaded
  __private.loaded = true;
};

module.exports = Verify;
