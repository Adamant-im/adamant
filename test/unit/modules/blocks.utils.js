'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const Utils = require('../../../modules/blocks/utils.js');

// Focused test for the missing `.catch` on the inner loadBlocksData query: a
// rejected query must call back with an error instead of stalling the
// dbSequence task that owns it.
describe('blocks utils - loadBlocksData query rejection', function () {
  let utils;
  let logger;
  let db;
  let dbSequence;

  beforeEach(function () {
    logger = { trace: sinon.spy(), debug: sinon.spy(), error: sinon.spy(), info: sinon.spy() };
    db = { query: sinon.stub() };
    // getHeightByLastId resolves, the inner loadBlocksData query rejects.
    db.query.onFirstCall().resolves([{ height: 5 }]);
    db.query.onSecondCall().rejects(new Error('db connection lost'));

    dbSequence = { add: function (task, cb) { task(cb); } };

    utils = new Utils(logger, {}, {}, db, dbSequence, {});
  });

  it('calls back with an error when the blocks-data query rejects', function (done) {
    utils.loadBlocksData({ limit: 1 }, function (err, rows) {
      expect(err).to.equal('Blocks#loadBlockData error');
      expect(rows).to.equal(undefined);
      expect(db.query.calledTwice).to.equal(true);
      done();
    });
  });
});

describe('blocks utils - loadBlockById', function () {
  let utils;
  let logger;
  let db;
  let dbSequence;
  let blockLogic;

  beforeEach(function () {
    logger = { trace: sinon.spy(), debug: sinon.spy(), error: sinon.spy(), info: sinon.spy() };
    db = { query: sinon.stub() };
    dbSequence = {
      add: sinon.spy(function () {
        throw new Error('parent lookup must not use dbSequence');
      })
    };
    blockLogic = {
      dbRead: sinon.spy(function (row) {
        return row && row.b_id ? { id: row.b_id, height: row.b_height, transactions: [] } : null;
      })
    };
    utils = new Utils(logger, blockLogic, { dbRead: function () { return null; } }, db, dbSequence, { block: { id: 'genesis' } });
  });

  afterEach(function () {
    sinon.restore();
  });

  it('loads the parent without waiting for dbSequence', function (done) {
    db.query.resolves([{ b_id: 'parent', b_height: 4 }]);

    utils.loadBlockById('parent', function (err, block) {
      expect(err).to.equal(null);
      expect(block.id).to.equal('parent');
      expect(dbSequence.add.called).to.equal(false);
      done();
    });
  });

  it('calls back when the parent query throws synchronously', function (done) {
    db.query.throws(new Error('pool is closed'));

    utils.loadBlockById('parent', function (err, block) {
      expect(err).to.equal('Blocks#loadBlockById error');
      expect(block).to.equal(undefined);
      done();
    });
  });

  it('ignores a late completion after the read timed out', function (done) {
    this.timeout(5000);
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let resolveQuery;
    db.query.returns(new Promise(function (resolve) {
      resolveQuery = resolve;
    }));

    utils.loadBlockById('parent', function (err, block) {
      expect(err).to.equal('Parent block read timed out');
      expect(block).to.equal(undefined);
      resolveQuery([{ b_id: 'parent', b_height: 4 }]);
      setImmediate(function () {
        expect(blockLogic.dbRead.called).to.equal(false);
        clock.restore();
        done();
      });
    });

    clock.tick(Utils.PARENT_READ_TIMEOUT_MS);
  });

  it('does not log a late rejection after the read timed out', function (done) {
    this.timeout(5000);
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let rejectQuery;
    db.query.returns(new Promise(function (resolve, reject) {
      rejectQuery = reject;
    }));

    utils.loadBlockById('parent', function (err) {
      expect(err).to.equal('Parent block read timed out');
      rejectQuery(new Error('late failure'));
      setImmediate(function () {
        expect(logger.error.called).to.equal(false);
        clock.restore();
        done();
      });
    });

    clock.tick(Utils.PARENT_READ_TIMEOUT_MS);
  });
});
