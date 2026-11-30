const Mnemonic = require('bitcore-mnemonic');
const crypto = require('crypto');
const accounts = require('../../helpers/accounts.js');
const ed = require('../../helpers/ed.js');

// Member signature of a multisignature transaction, as a wallet computes it:
// the transaction bytes without signature and second signature, hashed and
// signed by the member key. The node itself no longer signs for members.
exports.multisign = function (transactionLogic, keypair, trs) {
  const bytes = transactionLogic.getBytes(trs, true, true);
  const hash = crypto.createHash('sha256').update(bytes).digest();
  return ed.sign(hash, keypair).toString('hex');
};

exports.randomPassphrase = function () {
  return new Mnemonic(Mnemonic.Words.ENGLISH).toString();
};

exports.randomAccount = function () {
  const account = {
    balance: '1000'
  };

  const passphrase = new Mnemonic(Mnemonic.Words.ENGLISH).toString();
  const keypair = accounts.makeKeypair(accounts.createPassPhraseHash(account.password));

  account.password = passphrase;
  account.publicKey = keypair.publicKey;
  account.publicKeyHex = keypair.publicKey.toString('hex');
  account.address = accounts.getAddressByPublicKey(account.publicKey);
  account.keypair = keypair;

  return account;
};
