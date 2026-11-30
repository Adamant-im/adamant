var async = require('async');
var constants = require('../helpers/constants.js');
var crypto = require('crypto');
var Chat = require('../logic/chat.js');
var extend = require('extend');
var ip = require('neoip');
var OrderBy = require('../helpers/orderBy.js');
var path = require('path');
var Router = require('../helpers/router.js');
var schema = require('../schema/chats.js');
var sql = require('../sql/chats.js');
var TransactionPool = require('../logic/transactionPool.js');
var transactionTypes = require('../helpers/transactionTypes.js');
const { preparePaging } = require('../helpers/pagination.js');
const { hasNodeSigningField, NODE_SIGNING_ERROR } = require('../helpers/clientSigning.js');
const {
  CHATS_QUERY_FIELDS,
  normalizeAndOnlyFilters
} = require('../helpers/andOnlyQuery.js');
var Transfer = require('../logic/transfer.js');

// Private fields
var modules, library, self, __private = {}, shared = {};

__private.assetTypes = {};


/**
 * Initializes library with scope content and generates instances for:
 * - Chats
 * Calls logic.transaction.attachAssetType().
 *
 * Listens `exit` signal.
 * Checks 'public/chat' folder and created it if doesn't exists.
 * @memberof module:chats
 * @constructor
 * @classdesc Main chats methods.
 * @param {function} cb - Callback function.
 * @param {scope} scope - App instance.
 * @return {setImmediateCallback} Callback function with `self` as data.
 * @todo apply node pattern for callbacks: callback always at the end.
 * @todo add 'use strict';
 */
// Constructor
function Chats (cb, scope) {
  library = {
    logger: scope.logger,
    db: scope.db,
    public: scope.public,
    network: scope.network,
    schema: scope.schema,
    balancesSequence: scope.balancesSequence,
    logic: {
      transaction: scope.logic.transaction,
      chat: scope.logic.chat,
      transactionPool: scope.logic.transactionPool
    }
  };
  self = this;

  __private.assetTypes[transactionTypes.CHAT_MESSAGE] = library.logic.transaction.attachAssetType(
      transactionTypes.CHAT_MESSAGE,
      new Chat(
          scope.db,
          scope.logger,
          scope.schema,
          scope.network
      )
  );
  __private.assetTypes[transactionTypes.SEND] = library.logic.transaction.attachAssetType(
      transactionTypes.SEND, new Transfer()
  );
  setImmediate(cb, null, self);
}

// Private methods
/**
 * Gets record from `dapps` table based on id
 * @private
 * @implements {library.db.query}
 * @param {string} id
 * @param {function} cb
 * @return {setImmediateCallback} error description | row data
 */
__private.get = function (id, cb) {
  library.db.query(sql.get, { id: id }).then(function (rows) {
    if (rows.length === 0) {
      return setImmediate(cb, 'Message not found');
    } else {
      return setImmediate(cb, null, rows[0]);
    }
  }).catch(function (err) {
    library.logger.error('api-chats', `An error occurred while getting a message ${id}: ${err?.message || err}`, err.stack);
    return setImmediate(cb, 'CHAT#get error');
  });
};

/**
 * Gets records from `dapps` table based on id list
 * @private
 * @implements {library.db.query}
 * @param {string[]} ids
 * @param {function} cb
 * @return {setImmediateCallback} error description | rows data
 */
__private.getByIds = function (ids, cb) {
  library.db.query(sql.getByIds, [ids]).then(function (rows) {
    return setImmediate(cb, null, rows);
  }).catch(function (err) {
    library.logger.error('api-chats', `An error occurred while getting messages ${ids.join(', ')}: ${err?.message || err}`, err.stack);
    return setImmediate(cb, 'CHAT#getByIds error');
  });
};

/**
 * Gets records from `chats` table based on filter
 * @private
 * @implements {library.db.query}
 * @param {object} filter - Could contains type, name, category, link, limit,
 * offset, orderBy
 * @param {function} cb
 * @return {setImmediateCallback} error description | rows data
 */
__private.list = function (filter, cb) {
  var params = {}, where = [];

  if (filter.type >= 0) {
    where.push('"c_type" = ${type}');
    params.type = filter.type;
  } else {
    // message type=3 is reserved for system messages, and shouldn't be retrieved without a filter
    where.push(`(NOT("c_type" = ${transactionTypes.CHAT_MESSAGE_TYPES.SIGNAL_MESSAGE}) OR c_type IS NULL)`);
  }

  let includeDirectTransfers = false;

  if (typeof filter.includeDirectTransfers !== 'undefined') {
    includeDirectTransfers = Boolean(filter.includeDirectTransfers);
  }

  if (typeof filter.withoutDirectTransfers !== 'undefined') {
    includeDirectTransfers = !filter.withoutDirectTransfers;
  }

  where.push(
    includeDirectTransfers ?
      `("t_type" = ${transactionTypes.CHAT_MESSAGE} OR "t_type" = ${transactionTypes.SEND})` :
      `"t_type" = ${transactionTypes.CHAT_MESSAGE}`
  );

  if (filter.senderId) {
    where.push('"t_senderId" = ${senderId}');
    params.senderId = filter.senderId;
  }
  if (filter.recipientId) {
    where.push('"t_recipientId" = ${recipientId}');
    params.recipientId = filter.recipientId;
  }
  if (filter.isIn || filter.inId) {
    where.push('("t_recipientId" = ${inId} OR "t_senderId" = ${inId})');
    params.inId = filter.isIn || filter.inId;
  }
  if (filter.fromHeight) {
    where.push('"b_height" > ${fromHeight}');
    params.fromHeight = filter.fromHeight;
  }
  if (filter.toHeight) {
    where.push('"b_height" <= ${toHeight}');
    params.toHeight = filter.toHeight;
  }
  if (!filter.limit) {
    params.limit = 100;
  } else {
    params.limit = Math.abs(filter.limit);
  }

  if (!filter.offset) {
    params.offset = 0;
  } else {
    params.offset = Math.abs(filter.offset);
  }

  if (params.limit > 100) {
    return setImmediate(cb, 'Invalid limit. Maximum is 100');
  }

  var orderBy = OrderBy(
      filter.orderBy, {
        sortFields: sql.sortFields,
        sortField: 'timestamp',
        sortMethod: 'DESC'
      }
  );

  if (orderBy.error) {
    return setImmediate(cb, orderBy.error);
  }

  let unconfirmedTransactions = [];

  if (filter.returnUnconfirmed) {
    unconfirmedTransactions = modules.transactions.getUnconfirmedTransactions(filter, {
      allowedFilters: [
        'fromHeight',
        'toHeight',
        'senderId',
        'recipientId',
        'inId',
        'isIn',
        'type'
      ],
      aliases: {
        type: 'assetChatType'
      },
      important: {
        type: transactionTypes.CHAT_MESSAGE
      }
    });

    const paging = preparePaging(params, unconfirmedTransactions.length);

    params.offset = paging.db.offset;
    params.limit = paging.db.limit;

    params.mergingOffset = paging.merge.offset;
    params.mergingLimit = paging.merge.limit;
  }

  library.db.query(sql.countList({
    where: where
  }), params).then(function (rows) {
    const count = rows.length ? rows[0].count : 0;
    library.db.query(sql.list({
      where: where,
      originalField: orderBy.originalField,
      sortField: orderBy.sortField,
      sortMethod: orderBy.sortMethod
    }), params).then(function (rows) {
      let transactions = [];

      for (var i = 0; i < rows.length; i++) {
        transactions.push(library.logic.transaction.dbRead(rows[i]));
      }

      if (filter.returnUnconfirmed) {
        transactions = modules.transactions.mergeUnconfirmedTransactions(
            transactions,
            unconfirmedTransactions,
            {
              orderBy,
              includeDirectTransfers,
              limit: params.mergingLimit,
              offset: params.mergingOffset
            }
        );
      }

      var data = {
        transactions: transactions,
        count: count + unconfirmedTransactions.length
      };

      return setImmediate(cb, null, data);
    }).catch(function (err) {
      library.logger.error('api-chats', `An error occurred while getting messages: ${err?.message || err}`, err.stack);
      return setImmediate(cb, err);
    });
  }).catch(function (err) {
    library.logger.error('api-chats', `An error occurred while getting messages count: ${err?.message || err}`, err.stack);
    return setImmediate(cb, err);
  });
};


Chats.prototype.onBind = function (scope) {
  modules = {
    transactions: scope.transactions,
    accounts: scope.accounts,
    peers: scope.peers,
    sql: scope.sql
  };
  __private.assetTypes[transactionTypes.CHAT_MESSAGE].bind(
      scope.accounts,
      scope.rounds
  );
};

/**
 * Checks if `modules` is loaded.
 * @return {boolean} True if `modules` is loaded.
 */
Chats.prototype.isLoaded = function () {
  return !!modules;
};

/**
 * Internal & Shared
 * - DApps.prototype.internal
 * - shared.
 * @todo implement API comments with apidoc.
 * @see {@link http://apidocjs.com/}
 */
Chats.prototype.internal = {
  getTransactions: function (req, cb) {
    async.waterfall([
      function (waterCb) {
        const normalized = normalizeAndOnlyFilters(req.body, {
          supportedFields: CHATS_QUERY_FIELDS
        });

        if (normalized.error) {
          return setImmediate(waterCb, normalized.error);
        }

        library.schema.validate(normalized.filter, schema.getTransactions, function (err) {
          if (err) {
            return setImmediate(waterCb, err[0].message);
          } else {
            return setImmediate(waterCb, null, normalized.filter);
          }
        });
      },
      function (filter, waterCb) {
        __private.list(filter, function (err, data) {
          if (err) {
            return setImmediate(waterCb, 'Failed to get transactions: ' + err);
          } else {
            return setImmediate(waterCb, null, { transactions: data.transactions, count: data.count });
          }
        });
      }
    ], function (err, res) {
      return setImmediate(cb, err, res);
    });
  },
  process: function (req, cb) {
    if (hasNodeSigningField(req.body)) {
      return setImmediate(cb, NODE_SIGNING_ERROR);
    }

    library.schema.validate(req.body.transaction, schema.process, function (err) {
      if (err) {
        return setImmediate(cb, err[0].message);
      }

      modules.transactions.publishClientTransaction(req.body.transaction, function (err, transaction) {
        if (err) {
          return setImmediate(cb, err);
        }

        return setImmediate(cb, null, { transactionId: transaction.id });
      });
    });
  },
  get: function (query, cb) {
    __private.get(query.id, function (err, dapp) {
      if (err) {
        return setImmediate(cb, null, { success: false, error: err });
      } else {
        return setImmediate(cb, null, { success: true, dapp: dapp });
      }
    });
  },

  list: function (query, cb) {
    __private.list(query, function (err, dapps) {
      if (err) {
        return setImmediate(cb, 'Application not found');
      } else {
        return setImmediate(cb, null, { success: true, dapps: dapps });
      }
    });
  }
};

// Export
module.exports = Chats;
