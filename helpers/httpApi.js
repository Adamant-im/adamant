'use strict';

/**
 * Middleware functions to add cors, log errors and connections, send status
 * and setup router.
 * @memberof module:helpers
 * @module helpers/httpApi
 */

var extend = require('extend');
var checkIpInList = require('./checkIpInList');
var slots = require('./slots');

/**
 * @namespace middleware
 */
var middleware = {
  /**
   * Adds CORS header to all requests.
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  cors: function (req, res, next) {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Objected-With, Content-Type, Accept');
    return next();
  },

  /**
   * Logs all api errors.
   * @param {Logger} logger
   * @param {Error} err
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  errorLogger: function (logger, err, req, res, next) {
    if (!err) { return next(); }
    var message = safeErrorMessage(err);
    logger.error('http', 'API error ' + req.url, message);
    res.status(500).send({ success: false, error: 'API error: ' + message });
  },

  /**
   * Logs api client connections.
   * @param {Logger} logger
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  logClientConnections: function (logger, req, res, next) {
    // Log client connections
    logger.log('http', req.method + ' ' + req.url + ' from ' + req.ip);

    return next();
  },

  /**
   * Resends error msg when blockchain is not loaded.
   * @param {Function} isLoaded
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  blockchainReady: function (isLoaded, req, res, next) {
    if (isLoaded()) { return next(); }
    res.status(500).send({ success: false, error: 'Blockchain is loading' });
  },

  /**
   * Resends error if API endpoint doesn't exists.
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  notFound: function (req, res, next) {
    return res.status(500).send({ success: false, error: 'API endpoint not found' });
  },

  /**
   * Uses req.sanitize for particular endpoint.
   * @param {string} property
   * @param {object} schema
   * @param {Function} cb
   * @return {Function} Sanitize middleware.
   */
  sanitize: function (property, schema, cb) {
    return function (req, res, next) {
      req.sanitize(req[property], schema, function (err, report, sanitized) {
        if (!report.isValid) {
          return res.json({ success: false, error: report.issues });
        }
        return cb(sanitized, respond.bind(null, res));
      });
    };
  },

  /**
   * Attaches header to response.
   * @param {string} headerKey
   * @param {string} headerValue
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  attachResponseHeader: function (headerKey, headerValue, req, res, next) {
    res.setHeader(headerKey, headerValue);
    return next();
  },

  /**
   * Applies rules of public / internal API described in config.json.
   * @param {object} config
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  applyAPIAccessRules: function (config, req, res, next) {
    if (req.url.match(/^\/peer[\/]?.*/)) {
      var internalApiAllowed = config.peers.enabled && !checkIpInList(config.peers.access.blackList, req.ip, false);
      rejectDisallowed(internalApiAllowed, config.peers.enabled);
    } else {
      var publicApiAllowed = config.api.enabled && (config.api.access.public || checkIpInList(config.api.access.whiteList, req.ip, false));
      rejectDisallowed(publicApiAllowed, config.api.enabled);
    }

    function rejectDisallowed (apiAllowed, isEnabled) {
      return apiAllowed ? next() : isEnabled ?
        res.status(403).send({ success: false, error: 'API access denied' }) :
        res.status(500).send({ success: false, error: 'API access disabled' });
    }
  },

  /**
   * Passes getter for headers and assign then to response.
   * @param {Function} getHeaders
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  attachResponseHeaders: function (getHeaders, req, res, next) {
    res.set(getHeaders());
    return next();
  },

  /**
   * Lookup cache, and reply with cached response if it's a hit.
   * If it's a miss, forward the request but cache the response if it's a success.
   * @param {Logger} logger - Application logger.
   * @param {Cache} cache - API response cache.
   * @param {object} req
   * @param {object} res
   * @param {Function} next
   */
  useCache: function (logger, cache, req, res, next) {
    if (!cache.isReady()) {
      return next();
    }

    var key = req.originalUrl;
    cache.getJsonForKey(key, function (err, cachedValue) {
      // there was an error or value doesn't exist for key
      if (err || !cachedValue) {
        // Monkey patching res.json function only if we expect to cache response
        var expressSendJson = res.json;
        res.json = function (response) {
          if (response.success) {
            logger.debug('cache', 'Cached response for key: ', req.url);
            cache.setJsonForKey(key, response);
          }
          expressSendJson.call(res, response);
        };
        next();
      } else {
        logger.debug('cache', ['Serving response for url:', req.url, 'from cache'].join(' '));
        res.json(cachedValue);
      }
    });
  }
};

/**
 * Adds 'success' field to every response and attach error message if needed.
 * @param {object} res
 * @param {string} err
 * @param {object} response
 */
function respond (res, err, response) {
  if (err) {
    res.json({ 'success': false, 'nodeTimestamp': slots.getTime(), 'error': err });
  } else {
    return res.json(extend({}, { 'success': true, 'nodeTimestamp': slots.getTime() }, response));
  }
}

/**
 * Message of an API error that is safe to log and return. Request-body parser
 * errors (body-parser sets a string `type` such as `entity.parse.failed`)
 * can quote part of the raw body, which may hold a passphrase, so only their
 * type is reported. The raw body (`err.body`) is never used.
 * @param {Error} err
 * @return {string}
 */
function safeErrorMessage (err) {
  if (typeof err.type === 'string' && err.status >= 400 && err.status < 500) {
    return 'Invalid request body (' + err.type + ')';
  }

  return err.message;
}

/**
 * Register router in express app using default middleware.
 * @param {string} route
 * @param {object} app
 * @param {object} router
 * @param {Function} isLoaded
 */
function registerEndpoint (route, app, router, isLoaded) {
  router.use(middleware.notFound);
  router.use(middleware.blockchainReady.bind(null, isLoaded));
  app.use(route, router);
}

module.exports = {
  middleware: middleware,
  safeErrorMessage: safeErrorMessage,
  registerEndpoint: registerEndpoint,
  respond: respond
};
