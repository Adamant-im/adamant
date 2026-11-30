'use strict';

var extend = require('extend');
var util = require('util');

/**
 * Creates a FIFO sequence array and default settings with config values.
 * Calls __tick with 3
 * @memberof module:helpers
 * @constructor
 * @param {string} config
 */
function Sequence (config) {
  var _default = {
    onWarning: null,
    warningLimit: 50
  };
  _default = extend(_default, config);
  var self = this;
  this.sequence = [];
  this.isTicking = false;

  this.nextSequenceTick = function () {
    if (_default.onWarning && self.sequence.length >= _default.warningLimit) {
      _default.onWarning(self.sequence.length, _default.warningLimit);
    }

    self.__tick(self.nextSequenceTick);
  };
}

/**
 * Removes the first task from sequence and execute it with args.
 * @param {function} cb
 * @return {setImmediateCallback} With cb or task.done
 */
Sequence.prototype.__tick = function (cb) {
  var task = this.sequence.shift();
  if (!task) {
    this.isTicking = false;

    // don't continue ticking
    return;
  }
  if (this.closedError) {
    if (task.done) {
      setImmediate(task.done, this.closedError);
    }
    return setImmediate(cb);
  }
  var args = [function (err, res) {
    if (task.done) {
      setImmediate(task.done, err, res);
    }
    setImmediate(cb);
  }];
  if (task.args) {
    args = args.concat(task.args);
  }

  try {
    task.worker.apply(task.worker, args);
  } catch (err) {
    if (task.done) {
      setImmediate(task.done, err);
    }
    setImmediate(cb);
  }
};

/**
 * Adds a new task to sequence.
 * @param {function} worker
 * @param {Array} args
 * @param {function} done
 */
Sequence.prototype.add = function (worker, args, done) {
  if (!done && args && typeof(args) === 'function') {
    done = args;
    args = undefined;
  }
  if (this.closedError) {
    if (done) {
      setImmediate(done, this.closedError);
    }
    return;
  }
  if (worker && typeof(worker) === 'function') {
    var task = { worker: worker, done: done };
    if (Array.isArray(args)) {
      task.args = args;
    }
    this.sequence.push(task);

    if (!this.isTicking) {
      this.isTicking = true;
      setImmediate(this.nextSequenceTick);
    }
  }
};

/**
 * Rejects queued and future work while the current worker drains.
 * @param {Error} err Reason the sequence can no longer run safely.
 * @return {boolean} Whether this call closed the sequence.
 */
Sequence.prototype.close = function (err) {
  if (this.closedError) {
    return false;
  }
  this.closedError = err;
  return true;
};

/**
 * Gets pending task in sequence.
 * @return {number} sequence length.
 */
Sequence.prototype.count = function () {
  return this.sequence.length;
};

module.exports = Sequence;
