'use strict';

var node = require('./../node.js');
var modulesLoader = require('./../common/initModule.js').modulesLoader;
var transactionSortFields = require('../../sql/transactions').sortFields;
var Transaction = require('../../logic/transaction.js');
var Rounds = require('../../modules/rounds.js');
var AccountLogic = require('../../logic/account.js');
var AccountModule = require('../../modules/accounts.js');
var Chat = require('../../logic/chat.js');
var State = require('../../logic/state.js');
var transactionTypes = require('../../helpers/transactionTypes');
var async = require('async');

var Transfer = require('../../logic/transfer.js');

const constants = require('../../helpers/constants.js');
const apiUtils = require('../common/api.js');

var account = node.randomTxAccount();
var account2 = node.randomTxAccount();

var transactionList = [];
var offsetTimestamp = 0;

function postTransaction (params, done) {
  node.post('/api/transactions', params, done);
}

function sendADM (account, amount, done) {
  var expectedFee = node.expectedFee(amount);

  apiUtils.sendADM({
    secret: node.iAccount.password,
    amount: amount,
    recipientId: account.address
  }, function (err, res) {
    node.expect(res.body).to.have.property('success').to.be.true;
    node.expect(res.body).to.have.property('transactionId').that.is.not.empty;
    transactionList.push({
      'sender': node.iAccount.address,
      'recipient': account.address,
      'grossSent': (amount + expectedFee) / node.normalizer,
      'fee': expectedFee / node.normalizer,
      'netSent': amount / node.normalizer,
      'txId': res.body.transactionId,
      'type': node.txTypes.SEND
    });
    done(err, res);
  });
}

function sendADM2voter (params, done) {
  return apiUtils.sendADM(params, done);
}

before(function (done) {
  setTimeout(function () {
    sendADM(account, node.randomADM(), done);
  }, 2000);
});

before(function (done) {
  setTimeout(function () {
    sendADM(account2, node.randomADM(), done);
  }, 2000);
});

before(function (done) {
  setTimeout(function () {
    sendADM(account2, 20 * 100000000, done);
  }, 2000);
});

before(function (done) {
  setTimeout(function () {
    sendADM(account2, 100 * 100000000, done);
  }, 2000);
});

before(function (done) {
  node.onNewBlock(function (err) {
    done();
  });
});

describe('GET /api/transactions (cache)', function () {
  var cache;

  before(function (done) {
    node.config.cacheEnabled = true;
    done();
  });

  before(function (done) {
    modulesLoader.initCache(function (err, __cache) {
      cache = __cache;
      node.expect(err).to.not.exist;
      node.expect(__cache).to.be.an('object');
      return done(err, __cache);
    });
  });

  after(function (done) {
    cache.quit(done);
  });

  afterEach(function (done) {
    cache.flushDb(function (err, status) {
      node.expect(err).to.not.exist;
      node.expect(status).to.equal('OK');
      done(err, status);
    });
  });

  it('cache transactions by the url and parameters when response is a success', function (done) {
    var url, params;

    url = '/api/transactions?';
    params = [
      'blockId=' + '1',
      'senderId=' + node.iAccount.address,
      'recipientId=' + account.address
    ];

    node.get(url + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      var response = res.body;
      cache.getJsonForKey(url + params.join('&'), function (err, res) {
        if (err) {
          return done(err);
        }

        node.expect(res).to.eql(response);
        done(err, res);
      });
    });
  });

  it('should not cache if response is not a success', function (done) {
    var url, params;
    url = '/api/transactions?';
    params = [
      'whatever:senderId=' + node.iAccount.address
    ];

    node.get(url + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      cache.getJsonForKey(url + params, function (err, res) {
        if (err) {
          return done(err);
        }

        node.expect(res).to.be.null;
        done(err, res);
      });
    });
  });
});

describe('GET /api/transactions', function () {
  before(function (done) {
    node.onNewBlock(done);
  });

  it('using valid parameters should be ok', function (done) {
    var limit = 10;
    var offset = 0;
    var orderBy = 'amount:asc';

    var params = [
      'blockId=' + '1',
      'senderId=' + node.iAccount.address,
      'recipientId=' + account.address,
      'limit=' + limit,
      'offset=' + offset,
      'orderBy=' + orderBy
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body.transactions).to.have.length.within(transactionList.length, limit);
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i + 1]) {
          node.expect(res.body.transactions[i].amount).to.be.at.most(res.body.transactions[i + 1].amount);
        }
      }
      done();
    });
  });

  it('using valid parameters with and/or should be ok', function (done) {
    var limit = 10;
    var offset = 0;
    var orderBy = 'amount:asc';

    var params = [
      'and:blockId=' + '1',
      'or:senderId=' + node.iAccount.address,
      'or:recipientId=' + account.address,
      'limit=' + limit,
      'offset=' + offset,
      'orderBy=' + orderBy
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body.transactions).to.have.length.within(transactionList.length, limit);
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i + 1]) {
          node.expect(res.body.transactions[i].amount).to.be.at.most(res.body.transactions[i + 1].amount);
        }
      }
      done();
    });
  });

  it('using minAmount with and:maxAmount ordered by amount and limited should be ok', function (done) {
    var limit = 10;
    var offset = 0;
    var orderBy = 'amount:asc';
    var minAmount = 20 * 100000000;
    var maxAmount = 100 * 100000000;

    var params = [
      'minAmount=' + minAmount,
      'and:maxAmount=' + maxAmount,
      'and:recipientId=' + account2.address,
      'limit=' + limit,
      'offset=' + offset,
      'orderBy=' + orderBy
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body.transactions).to.have.length.within(2, limit);
      node.expect(res.body.transactions[0].amount).to.be.equal(minAmount);
      node.expect(res.body.transactions[res.body.transactions.length - 1].amount).to.be.equal(maxAmount);
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i + 1]) {
          node.expect(res.body.transactions[i].amount).to.be.at.most(res.body.transactions[i + 1].amount);
        }
      }
      done();
    });
  });

  it('using minFee with and:maxFee ordered by fee and limited should be ok', function (done) {
    const limit = 10;
    const offset = 0;
    const orderBy = 'fee:asc';
    const minFee = constants.fees.send;
    const maxFee = constants.fees.send;

    var params = [
      'minFee=' + minFee,
      'and:maxFee=' + maxFee,
      'and:recipientId=' + account2.address,
      'limit=' + limit,
      'offset=' + offset,
      'orderBy=' + orderBy
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body.transactions).to.have.length.within(2, limit);
      node.expect(res.body.transactions[0].fee).to.be.equal(minFee);
      node.expect(res.body.transactions[res.body.transactions.length - 1].fee).to.be.equal(maxFee);
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i + 1]) {
          node.expect(res.body.transactions[i].fee).to.be.at.most(res.body.transactions[i + 1].fee);
        }
      }
      done();
    });
  });

  it('using valid parameters with/without and/or should be ok', function (done) {
    var limit = 10;
    var offset = 0;
    var orderBy = 'amount:asc';

    var params = [
      'and:blockId=' + '1',
      'or:senderId=' + node.iAccount.address,
      'or:recipientId=' + account.address,
      'fromHeight=' + 1,
      'toHeight=' + 666,
      'and:fromTimestamp=' + 0,
      'and:minAmount=' + 0,
      'limit=' + limit,
      'offset=' + offset,
      'orderBy=' + orderBy
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body.transactions).to.have.length.within(transactionList.length, limit);
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i + 1]) {
          node.expect(res.body.transactions[i].amount).to.be.at.most(res.body.transactions[i + 1].amount);
        }
      }
      done();
    });
  });

  it('using valid array-like parameters should be ok', function (done) {
    var limit = 10;
    var offset = 0;
    var orderBy = 'amount:asc';

    var params = [
      'blockId=' + '1',
      'or:senderIds=' + node.iAccount.address + ',' + account.address,
      'or:recipientIds=' + account.address + ',' + account2.address,
      'or:senderPublicKeys=' + node.iAccount.publicKey,
      'or:recipientPublicKeys=' + node.iAccount.publicKey,
      'limit=' + limit,
      'offset=' + offset,
      'orderBy=' + orderBy
    ];

    node.get(encodeURI('/api/transactions?' + params.join('&')), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body.transactions).to.have.length.within(transactionList.length, limit);
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i + 1]) {
          node.expect(res.body.transactions[i].amount).to.be.at.most(res.body.transactions[i + 1].amount);
        }
      }
      done();
    });
  });

  it('using one invalid field name with and/or should fail', function (done) {
    var limit = 10;
    var offset = 0;
    var orderBy = 'amount:asc';

    var params = [
      'and:blockId=' + '1',
      'or:senderId=' + node.iAccount.address,
      'or:whatever=' + account.address,
      'limit=' + limit,
      'offset=' + offset,
      'orderBy=' + orderBy
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using invalid condition should fail', function (done) {
    var params = [
      'whatever:senderId=' + node.iAccount.address
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using invalid field name (x:y:z) should fail', function (done) {
    var params = [
      'or:whatever:senderId=' + node.iAccount.address
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using empty parameter should fail', function (done) {
    var params = [
      'and:publicKey='
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using type should be ok', function (done) {
    var type = node.txTypes.SEND;
    var params = 'type=' + type;

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i]) {
          node.expect(res.body.transactions[i].type).to.equal(type);
        }
      }
      done();
    });
  });

  it('using array-like types should be ok', function (done) {
    const types = [node.txTypes.VOTE, node.txTypes.DELEGATE];
    const params = 'types=' + types.join(',');

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i]) {
          node.expect(res.body.transactions[i].type).to.be.oneOf(types);
        }
      }
      done();
    });
  });

  it('using bracket-style types should be ok', function (done) {
    const types = [node.txTypes.VOTE, node.txTypes.DELEGATE];
    const params = types.map((type) => 'types[]=' + type).join('&');

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i]) {
          node.expect(res.body.transactions[i].type).to.be.oneOf(types);
        }
      }
      done();
    });
  });

  it('using noClutter param should be ok', function (done) {
    node.get('/api/transactions?noClutter=1', function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i]) {
          try {
            node.expect(res.body.transactions[i].type).not.to.be.equal(8);
          } catch (e) {
            node.expect(res.body.transactions[i].amount).not.to.be.equal(0);
          }
        }
      }
      done();
    });
  });

  it('using no params should be ok', function (done) {
    node.get('/api/transactions', function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      const transactions = res.body.transactions.sort((x, y) => y.amount - x.amount);
      for (var i = 0; i < transactions.length; i++) {
        if (transactions[i + 1]) {
          node.expect(transactions[i].amount).to.be.at.least(transactions[i + 1].amount);
        }
      }
      done();
    });
  });

  it('using too small fromUnixTime should fail', function (done) {
    var params = 'fromUnixTime=1464109199';

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using too small toUnixTime should fail', function (done) {
    var params = 'toUnixTime=1464109200';

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using limit > 1000 should fail', function (done) {
    var limit = 1001;
    var params = 'limit=' + limit;

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('ordered by ascending timestamp should be ok', function (done) {
    var orderBy = 'timestamp:asc';
    var params = 'orderBy=' + orderBy;

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');

      var flag = 0;
      for (var i = 0; i < res.body.transactions.length; i++) {
        if (res.body.transactions[i + 1]) {
          node.expect(res.body.transactions[i].timestamp).to.be.at.most(res.body.transactions[i + 1].timestamp);
          if (flag === 0) {
            offsetTimestamp = res.body.transactions[i + 1].timestamp;
            flag = 1;
          }
        }
      }

      done();
    });
  });

  // it('using offset == 1 should be ok', function (done) {
  //   var offset = 1;
  //   var params = 'offset=' + offset;
  //
  //   node.get('/api/transactions?' + params, function (err, res) {
  //     node.expect(res.body).to.have.property('success').to.be.true;
  //     node.expect(res.body).to.have.property('transactions').that.is.an('array');
  //     if (res.body.transactions.length > 0) {
  //       const transactions = res.body.transactions;
  //       node.expect(transactions[0].timestamp).to.be.equal(offsetTimestamp);
  //     }
  //     done();
  //   });
  // });

  it('using offset == "one" should fail', function (done) {
    var offset = 'one';
    var params = 'offset=' + offset;

    node.get('/api/transactions?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using completely invalid fields should fail', function (done) {
    var params = [
      'blockId=invalid',
      'senderId=invalid',
      'recipientId=invalid',
      'limit=invalid',
      'offset=invalid',
      'orderBy=invalid'
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using partially invalid fields should fail', function (done) {
    var params = [
      'blockId=invalid',
      'senderId=invalid',
      'recipientId=' + account.address,
      'limit=invalid',
      'offset=invalid',
      'orderBy=blockId:asc'
    ];

    node.get('/api/transactions?' + params.join('&'), function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });

  it('using orderBy with any of sort fields should not place NULLs first', function (done) {
    node.async.each(transactionSortFields, function (sortField, cb) {
      node.get('/api/transactions?orderBy=' + sortField, function (err, res) {
        node.expect(res.body).to.have.property('success').to.be.true;
        node.expect(res.body).to.have.property('transactions').that.is.an('array');

        var dividedIndices = res.body.transactions.reduce(function (memo, peer, index) {
          memo[peer[sortField] === null ? 'nullIndices' : 'notNullIndices'].push(index);
          return memo;
        }, { notNullIndices: [], nullIndices: [] });

        if (dividedIndices.nullIndices.length && dividedIndices.notNullIndices.length) {
          var ascOrder = function (a, b) { return a - b; };
          dividedIndices.notNullIndices.sort(ascOrder);
          dividedIndices.nullIndices.sort(ascOrder);

          node.expect(dividedIndices.notNullIndices[dividedIndices.notNullIndices.length - 1])
              .to.be.at.most(dividedIndices.nullIndices[0]);
        }
        cb();
      });
    }, function () {
      done();
    });
  });
});

describe('GET /api/transactions/get?id=', function () {
  it('using valid id should be ok', function (done) {
    var transactionInCheck = transactionList[0];
    var params = 'id=' + transactionInCheck.txId;

    node.get('/api/transactions/get?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transaction').that.is.an('object');
      node.expect(res.body.transaction.id).to.equal(transactionInCheck.txId);
      node.expect(res.body.transaction.amount / node.normalizer).to.equal(transactionInCheck.netSent);
      node.expect(res.body.transaction.fee / node.normalizer).to.equal(transactionInCheck.fee);
      node.expect(res.body.transaction.recipientId).to.equal(transactionInCheck.recipient);
      node.expect(res.body.transaction.senderId).to.equal(transactionInCheck.sender);
      node.expect(res.body.transaction.type).to.equal(transactionInCheck.type);
      done();
    });
  });

  it('using invalid id should fail', function (done) {
    var params = 'id=invalid';

    node.get('/api/transactions/get?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error');
      done();
    });
  });
});

describe('GET /api/transactions/count', function () {
  it('should be ok', function (done) {
    node.get('/api/transactions/count', function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('confirmed').that.is.an('number');
      node.expect(res.body).to.have.property('queued').that.is.an('number');
      node.expect(res.body).to.have.property('multisignature').that.is.an('number');
      node.expect(res.body).to.have.property('unconfirmed').that.is.an('number');
      done();
    });
  });
});

describe('GET /api/transactions/queued/get?id=', function () {
  it('using unknown id should be ok', function (done) {
    var params = 'id=' + '1234';

    node.get('/api/transactions/queued/get?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error').that.is.equal('Transaction not found');
      done();
    });
  });
});

describe('GET /api/transactions/queued', function () {
  it('should be ok', function (done) {
    node.get('/api/transactions/queued', function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body).to.have.property('count').that.is.an('number');
      done();
    });
  });
});

describe('GET /api/transactions/unconfirmed/get?id=', function () {
  it('using valid id should be ok', function (done) {
    var params = 'id=' + transactionList[transactionList.length - 1].txId;

    node.get('/api/transactions/unconfirmed/get?' + params, function (err, res) {
      node.expect(res.body).to.have.property('success');
      if (res.body.success && res.body.transaction != null) {
        node.expect(res.body).to.have.property('transaction').that.is.an('object');
        node.expect(res.body.transaction.id).to.equal(transactionList[transactionList.length - 1].txId);
      } else {
        node.expect(res.body).to.have.property('error');
      }
      done();
    });
  });
});

describe('GET /api/transactions/unconfirmed', function () {
  it('should be ok', function (done) {
    node.get('/api/transactions/unconfirmed', function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactions').that.is.an('array');
      node.expect(res.body).to.have.property('count').that.is.an('number');
      done();
    });
  });
});

describe('POST /api/transactions', function () {
  var account4 = node.randomAccount();
  var transaction;

  var accountModule;

  var attachTransferAsset = function (transaction, accountLogic, rounds, done) {
    modulesLoader.initModuleWithDb(AccountModule, function (err, __accountModule) {
      var transfer = new Transfer();
      transfer.bind(__accountModule, rounds);
      transaction.attachAssetType(transactionTypes.SEND, transfer);
      accountModule = __accountModule;
      done();
    }, {
      logic: {
        account: accountLogic,
        transaction: transaction
      }
    });
  };

  before(function (done) {
    sendADM2voter({
      secret: node.iAccount.password,
      amount: 500000000000,
      recipientId: account4.address
    }, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactionId');
      node.expect(res.body.transactionId).not.to.be.empty;
    });
    async.auto({
      rounds: function (cb) {
        modulesLoader.initModule(Rounds, modulesLoader.scope, cb);
      },
      accountLogic: function (cb) {
        modulesLoader.initLogicWithDb(AccountLogic, cb);
      },
      transaction: ['accountLogic', function (result, cb) {
        modulesLoader.initLogicWithDb(Transaction, cb, {
          ed: require('../../helpers/ed'),
          account: result.accountLogic
        });
      }]
    }, function (err, result) {
      transaction = result.transaction;
      transaction.bindModules(result);
      attachTransferAsset(transaction, result.accountLogic, result.rounds, done);
      transaction.attachAssetType(transactionTypes.CHAT_MESSAGE, new Chat());
      transaction.attachAssetType(transactionTypes.STATE, new State());
    });
  });

  beforeEach(function (done) {
    node.onNewBlock(function (err) {
      done();
    });
  });

  it('should be OK for chat message transaction', function (done) {
    let recipient = node.randomAccount();
    let trs = {
      recipientId: recipient.address,
      senderPublicKey: account4.publicKey.toString('hex'),
      senderId: account4.address,
      type: node.txTypes.CHAT_MESSAGE,
      amount: 0,
      asset: {
        chat: {
          message: 'hello, world!',
          own_message: '',
          type: 1
        }
      },
      timestamp: Math.floor((Date.now() - constants.epochTime.getTime()) / 1000)
    };
    trs.signature = transaction.sign(account4.keypair, trs);

    postTransaction({ transaction: trs }, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactionId');
      done();
    });
  });

  it('should be OK for state transaction', function (done) {
    let recipient = node.randomAccount();
    let trs = {
      recipientId: recipient.address,
      senderPublicKey: account4.publicKey.toString('hex'),
      senderId: account4.address,
      type: node.txTypes.STATE,
      amount: 0,
      asset: {
        state: {
          key: 'testkey',
          value: 'testValue',
          type: 0
        }
      },
      timestamp: Math.floor((Date.now() - constants.epochTime.getTime()) / 1000)
    };
    trs.signature = transaction.sign(account4.keypair, trs);
    postTransaction({ transaction: trs }, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactionId');
      done();
    });
  });
});

// The publish endpoints accept only transactions the client has signed. A
// passphrase is never sent to the node, including the second passphrase of an
// account with a second signature: its transactions carry signSignature, which
// consensus verification requires.
describe('Client-signed publishing', function () {
  var NODE_SIGNING_ERROR = require('../../helpers/clientSigning.js').NODE_SIGNING_ERROR;
  var Signature = require('../../logic/signature.js');

  var holder = node.randomAccount();
  var secondKey = node.randomAccount();
  var recipient = node.randomAccount();
  var transaction;

  function nowTimestamp () {
    return Math.floor((Date.now() - constants.epochTime.getTime()) / 1000);
  }

  function waitForConfirmation (id, done) {
    if (!id) {
      return done();
    }

    var deadline = Date.now() + 110000;

    (function poll () {
      node.get('/api/transactions/get?id=' + id, function (err, res) {
        if (!err && res.body.success && res.body.transaction && res.body.transaction.height) {
          return done();
        }

        if (Date.now() > deadline) {
          return done(new Error('Transaction ' + id + ' was not confirmed in time'));
        }

        setTimeout(poll, 1000);
      });
    })();
  }

  function signedTransfer (sender, options) {
    var trs = {
      type: transactionTypes.SEND,
      amount: 100000,
      senderPublicKey: sender.publicKeyHex,
      senderId: sender.address,
      recipientId: recipient.address,
      timestamp: nowTimestamp(),
      asset: {}
    };

    trs.signature = transaction.sign(sender.keypair, trs);

    if (options && options.secondKeypair) {
      trs.signSignature = transaction.sign(options.secondKeypair, trs);
    }

    return trs;
  }

  before(function (done) {
    async.auto({
      rounds: function (cb) {
        modulesLoader.initModule(Rounds, modulesLoader.scope, cb);
      },
      accountLogic: function (cb) {
        modulesLoader.initLogicWithDb(AccountLogic, cb);
      },
      transaction: ['accountLogic', function (result, cb) {
        modulesLoader.initLogicWithDb(Transaction, cb, {
          ed: require('../../helpers/ed'),
          account: result.accountLogic
        });
      }]
    }, function (err, result) {
      if (err) {
        return done(err);
      }

      transaction = result.transaction;
      transaction.bindModules(result);
      transaction.attachAssetType(transactionTypes.SEND, new Transfer());
      transaction.attachAssetType(transactionTypes.SIGNATURE, new Signature());

      sendADM2voter({
        secret: node.iAccount.password,
        amount: 100 * node.normalizer,
        recipientId: holder.address
      }, function (err, res) {
        node.expect(res.body).to.have.property('success').to.be.true;
        node.onNewBlock(done);
      });
    });
  });

  var endpoints = [
    { path: '/api/transactions', body: function (trs, extra) { return Object.assign({ transaction: trs }, extra); } },
    { path: '/api/transactions/process', body: function (trs, extra) { return Object.assign({ transaction: trs }, extra); } },
    { path: '/api/chats/process', body: function (trs, extra) { return Object.assign({ transaction: trs }, extra); } },
    { path: '/api/states/store', body: function (trs, extra) { return Object.assign({ transaction: trs }, extra); } },
    { path: '/api/accounts/delegates', body: function (trs, extra) { return Object.assign({}, trs, extra); } },
    { path: '/api/delegates', body: function (trs, extra) { return Object.assign({}, trs, extra); } }
  ];

  ['secret', 'secondSecret', 'multisigAccountPublicKey'].forEach(function (field) {
    endpoints.forEach(function (endpoint) {
      it('POST ' + endpoint.path + ' should reject a request carrying ' + field, function (done) {
        var extra = {};
        extra[field] = field === 'multisigAccountPublicKey' ? holder.publicKeyHex : holder.password;

        node.post(endpoint.path, endpoint.body(signedTransfer(holder), extra), function (err, res) {
          node.expect(res.body).to.have.property('success').to.be.false;
          node.expect(res.body).to.have.property('error').to.equal(NODE_SIGNING_ERROR);
          node.expect(JSON.stringify(res.body)).to.not.include(holder.password);
          done();
        });
      });
    });
  });

  it('POST /api/transactions should accept a client-signed transfer', function (done) {
    postTransaction({ transaction: signedTransfer(holder) }, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.true;
      node.expect(res.body).to.have.property('transactionId').that.is.a('string');
      done();
    });
  });

  it('POST /api/transactions should answer a request with an unknown type', function (done) {
    var trs = signedTransfer(holder);
    trs.type = 42;

    postTransaction({ transaction: trs }, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error').to.equal('Unknown transaction type 42');
      done();
    });
  });

  it('POST /api/transactions should answer a request without a transaction', function (done) {
    postTransaction({ type: 0 }, function (err, res) {
      node.expect(res.body).to.have.property('success').to.be.false;
      node.expect(res.body).to.have.property('error').to.equal('Missing transaction');
      done();
    });
  });

  describe('account with a second signature', function () {
    var acceptedTransferId;

    // Leave no pending transfer behind: the next suite checks that its own
    // unconfirmed transaction is listed first.
    after(function (done) {
      this.timeout(120000);
      waitForConfirmation(acceptedTransferId, done);
    });

    before(function (done) {
      var trs = {
        type: transactionTypes.SIGNATURE,
        amount: 0,
        senderPublicKey: holder.publicKeyHex,
        senderId: holder.address,
        recipientId: null,
        timestamp: nowTimestamp(),
        asset: { signature: { publicKey: secondKey.publicKeyHex } }
      };
      trs.signature = transaction.sign(holder.keypair, trs);

      node.post('/api/transactions/process', { transaction: trs }, function (err, res) {
        node.expect(res.body).to.have.property('success').to.be.true;
        node.waitForBlocks(2, done);
      });
    });

    it('should accept a pre-signed transfer without secondSecret', function (done) {
      node.post('/api/transactions/process', {
        transaction: signedTransfer(holder, { secondKeypair: secondKey.keypair })
      }, function (err, res) {
        node.expect(res.body).to.have.property('success').to.be.true;
        node.expect(res.body).to.have.property('transactionId').that.is.a('string');
        acceptedTransferId = res.body.transactionId;
        done();
      });
    });

    it('should still reject a transfer without signSignature', function (done) {
      node.post('/api/transactions/process', {
        transaction: signedTransfer(holder)
      }, function (err, res) {
        node.expect(res.body).to.have.property('success').to.be.false;
        node.expect(res.body).to.have.property('error').to.match(/second signature/i);
        done();
      });
    });
  });
});
