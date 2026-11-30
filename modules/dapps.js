'use strict';

var DApp = require('../logic/dapp.js');
var fs = require('fs');
var InTransfer = require('../logic/inTransfer.js');
var OutTransfer = require('../logic/outTransfer.js');
var path = require('path');
var sql = require('../sql/dapps.js');
var transactionTypes = require('../helpers/transactionTypes.js');

var library, self, __private = {}, shared = {};

__private.assetTypes = {};
__private.loaded = false;

/**
 * Initializes the DApp transaction types and removes stale public runtime links.
 * @param {Function} cb - Callback function.
 * @param {scope} scope - App instance.
 * @constructor
 */
function DApps (cb, scope) {
  library = {
    logger: scope.logger,
    db: scope.db,
    network: scope.network,
    logic: {
      transaction: scope.logic.transaction
    }
  };
  self = this;

  __private.assetTypes[transactionTypes.DAPP] = library.logic.transaction.attachAssetType(
      transactionTypes.DAPP,
      new DApp(
          scope.db,
          scope.logger,
          scope.schema,
          scope.network
      )
  );

  __private.assetTypes[transactionTypes.IN_TRANSFER] = library.logic.transaction.attachAssetType(
      transactionTypes.IN_TRANSFER,
      new InTransfer(
          scope.db,
          scope.schema
      )
  );

  __private.assetTypes[transactionTypes.OUT_TRANSFER] = library.logic.transaction.attachAssetType(
      transactionTypes.OUT_TRANSFER,
      new OutTransfer(
          scope.db,
          scope.schema,
          scope.logger
      )
  );

  var publicPath = path.isAbsolute(scope.public) ?
    scope.public :
    path.join(__dirname, '..', 'public');

  var retiredPublicPath = path.join(publicPath, 'dapps');

  fs.rm(retiredPublicPath, {
    recursive: true,
    force: true
  }, function (err) {
    if (err) {
      library.logger.warn(
          'dapps',
          'Failed to remove retired public DApp content; remove it manually',
          {
            path: retiredPublicPath,
            error: err.code || err.message
          }
      );
    }

    return setImmediate(cb, null, self);
  });
}

/**
 * Keeps the transaction callback contract without a DApp sandbox runtime.
 * @param {string} dappid - DApp transaction id.
 * @param {object} body - Runtime message body.
 * @param {Function} cb - Callback function.
 */
DApps.prototype.message = function (dappid, body, cb) {
  return setImmediate(cb, 'Application sandbox not found');
};

/**
 * Binds consensus modules to DApp transaction types.
 * @param {modules} scope - Loaded modules.
 */
DApps.prototype.onBind = function (scope) {
  __private.assetTypes[transactionTypes.IN_TRANSFER].bind(
      scope.accounts,
      scope.rounds,
      shared
  );

  __private.assetTypes[transactionTypes.OUT_TRANSFER].bind(
      scope.accounts,
      scope.rounds,
      self
  );

  __private.loaded = true;
};

/**
 * Checks whether the module has completed binding.
 * @return {boolean} True after onBind.
 */
DApps.prototype.isLoaded = function () {
  return __private.loaded;
};

/**
 * Resolves the genesis author needed by DApp in-transfer apply and undo.
 * @param {object} req - Request containing dappid.
 * @param {Function} cb - Callback function.
 */
shared.getGenesis = function (req, cb) {
  library.db.query(sql.getGenesis, { id: req.dappid }).then(function (rows) {
    if (rows.length === 0) {
      return setImmediate(cb, 'Application genesis block not found');
    }

    var row = rows[0];

    return setImmediate(cb, null, {
      pointId: row.id,
      pointHeight: row.height,
      authorId: row.authorId,
      dappid: req.dappid
    });
  }).catch(function (err) {
    library.logger.error('api-dapps', err.stack);
    return setImmediate(cb, 'DApp#getGenesis error');
  });
};

module.exports = DApps;
