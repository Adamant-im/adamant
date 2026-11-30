'use strict';

/**
 * Request fields that once let the node sign or co-sign a transaction with a
 * passphrase. The node no longer accepts them: every transaction must be
 * signed by the client before it is published.
 * @memberof module:helpers
 */
const NODE_SIGNING_FIELDS = Object.freeze(['secret', 'secondSecret', 'multisigAccountPublicKey']);

const NODE_SIGNING_ERROR = 'Transactions must be signed by the client; ' +
  'secret, secondSecret and multisigAccountPublicKey are not accepted';

function isObject (value) {
  return value !== null && typeof value === 'object';
}

/**
 * Whether a publish request carries a node-signing field, either at the top
 * level or inside its `transaction` object. Only the field names are checked;
 * the values are never read, so they cannot end up in errors or logs.
 * @param {object} body - Request body.
 * @return {boolean}
 */
function hasNodeSigningField (body) {
  const candidates = [body];

  if (isObject(body) && isObject(body.transaction)) {
    candidates.push(body.transaction);
  }

  return candidates.some((candidate) => isObject(candidate) &&
    NODE_SIGNING_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(candidate, field)));
}

module.exports = {
  NODE_SIGNING_FIELDS,
  NODE_SIGNING_ERROR,
  hasNodeSigningField
};
