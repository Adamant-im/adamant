'use strict';

var LoaderSql = {
  countBlocks: 'SELECT COUNT("rowId")::int FROM blocks',

  getGenesisBlock: 'SELECT "id", "payloadHash", "blockSignature" FROM blocks WHERE "height" = 1',

  countMemAccounts: 'SELECT COUNT(*)::int FROM mem_accounts WHERE "blockId" = (SELECT "id" FROM "blocks" ORDER BY "height" DESC LIMIT 1)',

  getMemRounds: 'SELECT "round" FROM mem_round GROUP BY "round"',

  updateMemAccounts: `UPDATE mem_accounts SET
    "u_isDelegate" = "isDelegate", "u_secondSignature" = "secondSignature",
    "u_username" = "username", "u_balance" = "balance", "u_delegates" = "delegates",
    "u_multisignatures" = "multisignatures", "u_multimin" = "multimin", "u_multilifetime" = "multilifetime"
    WHERE ("u_isDelegate", "u_secondSignature", "u_username", "u_balance", "u_delegates",
      "u_multisignatures", "u_multimin", "u_multilifetime") IS DISTINCT FROM
      ("isDelegate", "secondSignature", "username", "balance", "delegates",
      "multisignatures", "multimin", "multilifetime");`,

  // Unconfirmed votes and multisignature members live in relation tables that
  // updateMemAccounts does not touch. Run both whenever the pool is empty or
  // fully rewound to make the whole u_* mirror equal the confirmed state.
  resetUnconfirmedRelations: [
    'DELETE FROM "mem_accounts2u_delegates";',
    'INSERT INTO "mem_accounts2u_delegates" ("accountId", "dependentId") SELECT "accountId", "dependentId" FROM "mem_accounts2delegates";',
    'DELETE FROM "mem_accounts2u_multisignatures";',
    'INSERT INTO "mem_accounts2u_multisignatures" ("accountId", "dependentId") SELECT "accountId", "dependentId" FROM "mem_accounts2multisignatures";'
  ],

  getOrphanedMemAccounts: 'SELECT a."blockId", b."id" FROM mem_accounts a LEFT OUTER JOIN blocks b ON b."id" = a."blockId" WHERE a."blockId" IS NOT NULL AND a."blockId" != \'0\' AND b."id" IS NULL',

  getDelegates: 'SELECT ENCODE("publicKey", \'hex\') FROM mem_accounts WHERE "isDelegate" = 1',

  countDuplicatedDelegates: 'WITH duplicates AS (SELECT COUNT(1) FROM delegates GROUP BY "transactionId" HAVING COUNT(1) > 1) SELECT count(1) FROM duplicates'
};

module.exports = LoaderSql;
