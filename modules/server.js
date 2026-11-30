'use strict';

var async = require('async');
var path = require('path');

// Private fields
var modules, self, __private = {};

__private.loaded = false;

/**
 * Initializes Server.
 * @memberof module:server
 * @constructor
 * @classdesc Main server methods.
 * @param {function} cb - Callback function.
 * @param {scope} scope - App instance.
 * @return {setImmediateCallback} Callback function with `self` as data.
 */
// Constructor
function Server (cb, scope) {
  self = this;

  setImmediate(cb, null, self);
}

// Public methods

// Events
/**
 * Modules are not required in this file.
 * @param {modules} scope - Loaded modules.
 */
Server.prototype.onBind = function (scope) {
  modules = true;
};

/**
 * Sets private variable loaded to true.
 */
Server.prototype.onBlockchainReady = function () {
  __private.loaded = true;
};

/**
 * Sets private variable loaded to false.
 * @param {function} cb
 * @return {setImmediateCallback} cb
 */
Server.prototype.cleanup = function (cb) {
  __private.loaded = false;
  return setImmediate(cb);
};

/**
 * Returns private loaded value
 * @return {boolean} loaded
 */
Server.prototype.isLoaded = function () {
  return __private.loaded;
};

/**
 * Returns true if modules are loaded.
 * @return {boolean} modules loaded
 */
Server.prototype.areModulesReady = function () {
  return !!modules;
};

// Export
module.exports = Server;
