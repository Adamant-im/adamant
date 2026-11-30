'use strict';

const { expect } = require('chai');
const sql = require('../../../sql/loader.js');
const { modulesLoader } = require('../../common/initModule.js');

describe('Loader account recovery SQL', () => {
  let db;

  before((done) => {
    modulesLoader.getDbConnection((err, connection) => {
      db = connection;
      done(err);
    });
  });

  it('restores unconfirmed fields even when only one side is null', async () => {
    await db.tx(async (t) => {
      await t.none('CREATE TEMP TABLE mem_accounts (LIKE public.mem_accounts INCLUDING DEFAULTS) ON COMMIT DROP');
      await t.none(`INSERT INTO mem_accounts ("address", "username", "u_username", "balance", "u_balance")
        VALUES ('U1', NULL, 'pending', 10, 10), ('U2', 'confirmed', NULL, 20, 20)`);
      await t.none(sql.updateMemAccounts);
      const rows = await t.any('SELECT "u_username" FROM mem_accounts ORDER BY "address"');
      expect(rows).to.deep.equal([{ u_username: null }, { u_username: 'confirmed' }]);
    });
  });
});
