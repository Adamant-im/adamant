'use strict';

const { promisify } = require('node:util');
const { expect } = require('chai');
const DApp = require('../../../logic/dapp.js');

describe('DApp unconfirmed reservations', () => {
  const dapp = Object.create(DApp.prototype);
  const apply = promisify(dapp.applyUnconfirmed.bind(dapp));
  const undo = promisify(dapp.undoUnconfirmed.bind(dapp));

  // The sets are module-wide, so every test uses its own names and links and
  // undoes what it applied.
  const registration = (name, link, blockId) => {
    const trs = { asset: { dapp: { name, link } } };
    if (blockId) {
      trs.blockId = blockId;
    }
    return trs;
  };

  it('keeps block staging and undo independent of pending reservations', async () => {
    const pending = registration('reservation-test', 'https://example.com/dapp.zip');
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

  // These check the unconfirmed reservation only. Block validity does not
  // depend on it: Chain.applyBlock applies the block even when the second
  // staged registration fails here, as earlier versions do.
  it('rejects a second registration of the same name in one block', async () => {
    const first = registration('same-name-in-block', 'https://example.com/first.zip', '200');
    const second = registration('same-name-in-block', 'https://example.com/second.zip', '200');

    await apply(first, null);
    try {
      const error = await apply(second, null).catch((err) => err);
      expect(error).to.equal('Application name already exists');
    } finally {
      await undo(first, null);
    }
  });

  it('rejects a second registration of the same link in one block', async () => {
    const first = registration('same-link-first', 'https://example.com/shared.zip', '201');
    const second = registration('same-link-second', 'https://example.com/shared.zip', '201');

    await apply(first, null);
    try {
      const error = await apply(second, null).catch((err) => err);
      expect(error).to.equal('Application link already exists');
    } finally {
      await undo(first, null);
    }
  });

  it('keeps a staged registration reserved for later blocks until it is undone', async () => {
    // Like the single set before the split, a staged name stays reserved
    // until its transaction is undone.
    const earlier = registration('across-blocks', 'https://example.com/a.zip', '300');
    const later = registration('across-blocks', 'https://example.com/b.zip', '301');

    await apply(earlier, null);
    try {
      expect(await apply(later, null).catch((err) => err)).to.equal('Application name already exists');
    } finally {
      await undo(earlier, null);
    }

    // After the earlier block is popped, the name is free again.
    await apply(later, null);
    await undo(later, null);
  });

  it('does not let a pending reservation block a staged registration', async () => {
    const pending = registration('pending-vs-block', 'https://example.com/p.zip');
    const staged = registration('pending-vs-block', 'https://example.com/p.zip', '400');

    await apply(pending, null);
    try {
      await apply(staged, null);
      await undo(staged, null);
      // The staged undo left the pending reservation in place.
      expect(await apply(pending, null).catch((err) => err)).to.equal('Application name already exists');
    } finally {
      await undo(pending, null);
    }
  });
});
