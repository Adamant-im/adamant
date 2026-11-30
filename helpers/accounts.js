'use strict';

var crypto = require('crypto');

var bignum = require('./bignum.js');
var ed = require('./ed.js');
const { isPublicKey } = require('./publicKey.js');

var accounts = {};

/**
 * Gets address by public key
 * @private
 * @implements {crypto.createHash}
 * @implements {bignum.fromBuffer}
 * @param {string} publicKey
 * @return {string} The address matching the public key, or an empty string if an invalid public key was provided
 */
accounts.getAddressByPublicKey = function (publicKey) {
  if (!isPublicKey(publicKey)) {
    return '';
  }

  var publicKeyHash = crypto.createHash('sha256').update(publicKey, 'hex').digest();
  var temp = Buffer.alloc(8);

  for (var i = 0; i < 8; i++) {
    temp[i] = publicKeyHash[7 - i];
  }

  return 'U' + bignum.fromBuffer(temp).toString();
};

// Key derivation lives in helpers/ed.js only; these aliases keep the existing callers.
accounts.makeKeypair = function (hash) {
  return ed.makeKeypair(hash);
};

accounts.createPassPhraseHash = function (passPhrase) {
  return ed.createPassPhraseHash(passPhrase);
};

module.exports = accounts;
