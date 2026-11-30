'use strict';

const { expect } = require('chai');

const {
  NODE_SIGNING_FIELDS,
  NODE_SIGNING_ERROR,
  hasNodeSigningField
} = require('../../../helpers/clientSigning.js');

describe('helpers/clientSigning', () => {
  it('should list the fields that made the node sign', () => {
    expect(NODE_SIGNING_FIELDS).to.eql(['secret', 'secondSecret', 'multisigAccountPublicKey']);
    expect(NODE_SIGNING_ERROR).to.be.a('string');
  });

  NODE_SIGNING_FIELDS.forEach((field) => {
    it(`should detect ${field} at the top level`, () => {
      expect(hasNodeSigningField({ transaction: { type: 0 }, [field]: 'x' })).to.equal(true);
    });

    it(`should detect ${field} inside the transaction object`, () => {
      expect(hasNodeSigningField({ transaction: { type: 0, [field]: 'x' } })).to.equal(true);
    });

    it(`should detect ${field} even when it is empty`, () => {
      expect(hasNodeSigningField({ [field]: '' })).to.equal(true);
    });
  });

  it('should accept a client-signed request', () => {
    expect(hasNodeSigningField({ transaction: { type: 0, signature: 'ab', signSignature: 'cd' } })).to.equal(false);
    expect(hasNodeSigningField({ type: 3, signature: 'ab', asset: { votes: [] } })).to.equal(false);
  });

  it('should not throw on missing or non-object bodies', () => {
    expect(hasNodeSigningField(undefined)).to.equal(false);
    expect(hasNodeSigningField(null)).to.equal(false);
    expect(hasNodeSigningField('secret')).to.equal(false);
    expect(hasNodeSigningField({ transaction: null })).to.equal(false);
  });

  it('should not report the field value', () => {
    // The helper only answers yes/no, so callers cannot leak the value.
    expect(hasNodeSigningField({ secret: 'word '.repeat(12) })).to.equal(true);
  });
});
