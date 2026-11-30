'use strict';

const { promisify } = require('node:util');
const { expect } = require('chai');
const DApp = require('../../../logic/dapp.js');

describe('DApp unconfirmed reservations', () => {
  it('keeps block staging and undo independent of pending reservations', async () => {
    const dapp = Object.create(DApp.prototype);
    const apply = promisify(dapp.applyUnconfirmed.bind(dapp));
    const undo = promisify(dapp.undoUnconfirmed.bind(dapp));
    const pending = { asset: { dapp: { name: 'reservation-test', link: 'https://example.com/dapp.zip' } } };
    const staged = { ...pending, blockId: '123' };

    await apply(staged, null);
    await apply(pending, null);
    try {
      await undo(staged, null);
      const error = await apply(pending, null).catch((err) => err);
      expect(error).to.equal('Application name already exists');
    } finally {
      await undo(pending, null);
    }
  });
});
