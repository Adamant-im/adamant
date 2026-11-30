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

  it('resets the unconfirmed vote and multisignature relation tables to the confirmed ones', async () => {
    await db.tx(async (t) => {
      for (const table of ['mem_accounts2delegates', 'mem_accounts2u_delegates', 'mem_accounts2multisignatures', 'mem_accounts2u_multisignatures']) {
        await t.none(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS) ON COMMIT DROP`);
      }
      // Confirmed: U1 votes for d1. Unconfirmed: a stale pending vote for d2
      // and a missing d1; a stale pending multisignature member for U2.
      await t.none(`INSERT INTO mem_accounts2delegates ("accountId", "dependentId") VALUES ('U1', 'd1')`);
      await t.none(`INSERT INTO mem_accounts2u_delegates ("accountId", "dependentId") VALUES ('U1', 'd2')`);
      await t.none(`INSERT INTO mem_accounts2u_multisignatures ("accountId", "dependentId") VALUES ('U2', 'm1')`);

      for (const statement of sql.resetUnconfirmedRelations) {
        await t.none(statement);
      }

      expect(await t.any('SELECT "accountId", "dependentId" FROM mem_accounts2u_delegates')).to.deep.equal([
        { accountId: 'U1', dependentId: 'd1' }
      ]);
      expect(await t.any('SELECT "accountId", "dependentId" FROM mem_accounts2u_multisignatures')).to.deep.equal([]);
    });
  });
});
