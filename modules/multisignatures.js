'use strict';

var Multisignature = require('../logic/multisignature.js');
var transactionTypes = require('../helpers/transactionTypes.js');

// Private fields
var modules, library, self, __private = {};

__private.assetTypes = {};

/**
 * Initializes library with scope content and generates a Multisignature instance.
 * Calls logic.transaction.attachAssetType().
 * @param {Function} cb - Callback function.
 * @param {scope} scope - App instance.
 * @memberof module:multisignatures
 * @constructor
 * @classdesc Main multisignatures methods.
 * @return {setImmediateCallback} Callback function with `self` as data.
 */
// Constructor
function Multisignatures (cb, scope) {
  library = {
    logger: scope.logger,
    network: scope.network,
    bus: scope.bus,
    balancesSequence: scope.balancesSequence,
    logic: {
      transaction: scope.logic.transaction
    }
  };
  self = this;

  __private.assetTypes[transactionTypes.MULTI] = library.logic.transaction.attachAssetType(
      transactionTypes.MULTI,
      new Multisignature(
          scope.schema,
          scope.network,
          scope.logic.transaction,
          scope.logger
      )
  );

  setImmediate(cb, null, self);
}

// Public methods
/**
 * Gets transaction from transaction id and add it to sequence and bus.
 * @param {object} tx - Contains transaction and signature.
 * @param {Function} cb - Callback function.
 * @todo test function!.
 * @return {setImmediateCallback} err messages| cb
 */
Multisignatures.prototype.processSignature = function (tx, cb) {
  var transaction = modules.transactions.getMultisignatureTransaction(tx.transaction);

  function done (cb) {
    library.balancesSequence.add(function (cb) {
      var transaction = modules.transactions.getMultisignatureTransaction(tx.transaction);

      if (!transaction) {
        return setImmediate(cb, 'Transaction not found');
      }

      modules.accounts.getAccount({
        address: transaction.senderId
      }, function (err, sender) {
        if (err) {
          return setImmediate(cb, err);
        } else if (!sender) {
          return setImmediate(cb, 'Sender not found');
        } else {
          transaction.signatures = transaction.signatures || [];
          transaction.signatures.push(tx.signature);
          transaction.ready = Multisignature.prototype.ready(transaction, sender);

          library.bus.message('signature', { transaction: tx.transaction, signature: tx.signature }, true);
          return setImmediate(cb);
        }
      });
    }, cb);
  }

  if (!transaction) {
    return setImmediate(cb, 'Transaction not found');
  }

  if (transaction.type === transactionTypes.MULTI) {
    transaction.signatures = transaction.signatures || [];

    if (transaction.asset.multisignature.signatures || transaction.signatures.indexOf(tx.signature) !== -1) {
      return setImmediate(cb, 'Permission to sign transaction denied');
    }

    // Find public key
    var verify = false;

    try {
      for (var i = 0; i < transaction.asset.multisignature.keysgroup.length && !verify; i++) {
        var key = transaction.asset.multisignature.keysgroup[i].substring(1);
        verify = library.logic.transaction.verifySignature(transaction, key, tx.signature);
      }
    } catch (e) {
      library.logger.error('multisignatures', e.stack);
      return setImmediate(cb, 'Failed to verify signature');
    }

    if (!verify) {
      return setImmediate(cb, 'Failed to verify signature');
    }

    return done(cb);
  } else {
    modules.accounts.getAccount({
      address: transaction.senderId
    }, function (err, account) {
      if (err) {
        return setImmediate(cb, 'Multisignature account not found');
      }

      var verify = false;
      var multisignatures = account.multisignatures;

      if (transaction.requesterPublicKey) {
        multisignatures.push(transaction.senderPublicKey);
      }

      if (!account) {
        return setImmediate(cb, 'Account not found');
      }

      transaction.signatures = transaction.signatures || [];

      if (transaction.signatures.indexOf(tx.signature) >= 0) {
        return setImmediate(cb, 'Signature already exists');
      }

      try {
        for (var i = 0; i < multisignatures.length && !verify; i++) {
          verify = library.logic.transaction.verifySignature(transaction, multisignatures[i], tx.signature);
        }
      } catch (e) {
        library.logger.error('multisignatures', e.stack);
        return setImmediate(cb, 'Failed to verify signature');
      }

      if (!verify) {
        return setImmediate(cb, 'Failed to verify signature');
      }

      library.network.wsServer.emit('multisignatures/signature/change', transaction);
      return done(cb);
    });
  }
};

// Events
/**
 * Calls Multisignature.bind() with modules params.
 * @param {modules} scope - Loaded modules.
 *
 * @implements module:multisignatures#Multisignature~bind
 */
Multisignatures.prototype.onBind = function (scope) {
  modules = {
    transactions: scope.transactions,
    accounts: scope.accounts
  };

  __private.assetTypes[transactionTypes.MULTI].bind(
      scope.rounds,
      scope.accounts
  );
};

/**
 * Checks if `modules` is loaded.
 * @return {boolean} True if `modules` is loaded.
 */
Multisignatures.prototype.isLoaded = function () {
  return !!modules;
};

// Export
module.exports = Multisignatures;
