'use strict';

const { expect } = require('chai');

const Multisignature = require('../../../logic/multisignature.js');
const UnconfirmedWriteError = require('../../../helpers/unconfirmedWriteError.js');

// Multisignature.applyUnconfirmed used to drop the account.merge error and keep
// its pending flag. The pool then marked the transaction applied although the
// u_multi* write never happened, and the next undo subtracted values that were
// never added.
describe('Multisignature.applyUnconfirmed', () => {
  const trs = {
    asset: {
      multisignature: {
        keysgroup: ['+' + '11'.repeat(32)],
        min: 1,
        lifetime: 24
      }
    }
  };

  function applyWith (merge, sender, cb) {
    const logic = new Multisignature({}, {}, {}, {});
    Multisignature.prototype.applyUnconfirmed.call(
        { scope: { account: { merge } } },
        trs,
        sender,
        cb
    );
    return logic;
  }

  it('should report a failed write and release the pending slot', (done) => {
    const sender = { address: 'U100000000000000001' };

    applyWith((address, diff, cb) => setImmediate(cb, 'write failed'), sender, (err) => {
      expect(err).to.be.instanceOf(UnconfirmedWriteError);
      expect(err.cause).to.equal('write failed');

      // The slot is free again, so a retry is not refused as pending.
      applyWith((address, diff, cb) => setImmediate(cb), sender, (retryErr) => {
        expect(retryErr).to.not.exist;
        done();
      });
    });
  });

  it('should keep the slot after a successful write', (done) => {
    const sender = { address: 'U100000000000000002' };

    applyWith((address, diff, cb) => setImmediate(cb), sender, (err) => {
      expect(err).to.not.exist;

      applyWith((address, diff, cb) => setImmediate(cb), sender, (secondErr) => {
        expect(secondErr).to.equal('Signature on this account is pending confirmation');
        done();
      });
    });
  });
});
