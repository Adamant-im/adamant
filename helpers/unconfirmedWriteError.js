'use strict';

/**
 * A failed write or read-back that may have left unconfirmed state partially applied.
 */
class UnconfirmedWriteError extends Error {
  /**
   * @param {string|Error} cause Underlying storage error.
   */
  constructor (cause) {
    super('Unconfirmed transaction state requires recovery', { cause });
  }
}

module.exports = UnconfirmedWriteError;
