'use strict';

var crypto = require('crypto');
var fs = require('fs');
var node = require('./../node.js');
var path = require('path');

// Legacy routes that signed on the node with a passphrase, or that served
// unused DApp and multisignature listings. They must answer exactly like any
// other unknown route, whatever the request carries.
var removedRoutes = [
  // DApp runtime routes removed earlier
  { method: 'put', path: '/api/dapps' },
  { method: 'put', path: '/api/dapps/transaction' },
  { method: 'put', path: '/api/dapps/withdrawal' },
  { method: 'post', path: '/api/dapps/install' },
  { method: 'post', path: '/api/dapps/launch' },
  { method: 'post', path: '/api/dapps/stop' },
  { method: 'post', path: '/api/dapps/uninstall' },
  { method: 'get', path: '/api/dapps/installed' },
  { method: 'get', path: '/api/dapps/installedIds' },
  { method: 'get', path: '/api/dapps/installing' },
  { method: 'get', path: '/api/dapps/uninstalling' },
  { method: 'get', path: '/api/dapps/launched' },
  { method: 'get', path: '/api/dapps/ismasterpasswordenabled' },
  { method: 'get', path: '/api/dapps/1/api/status' },
  // DApp listings
  { method: 'get', path: '/api/dapps' },
  { method: 'get', path: '/api/dapps/get?id=1' },
  { method: 'get', path: '/api/dapps/search?q=live' },
  { method: 'get', path: '/api/dapps/categories' },
  // Node-side signing and unused multisignature listings
  { method: 'put', path: '/api/signatures' },
  { method: 'get', path: '/api/signatures/fee' },
  { method: 'put', path: '/api/multisignatures' },
  { method: 'post', path: '/api/multisignatures/sign' },
  { method: 'get', path: '/api/multisignatures/pending?publicKey=' + '00'.repeat(32) },
  { method: 'get', path: '/api/multisignatures/accounts?publicKey=' + '00'.repeat(32) },
  { method: 'get', path: '/api/transactions/multisignatures' },
  { method: 'get', path: '/api/transactions/multisignatures/get?id=1' },
  { method: 'get', path: '/api/accounts/getAllAccounts' }
];

// "Unknown route" has two shapes in this node: a path under no mounted API
// router gets the plain Express 404, and an unknown path under a mounted router
// (for example /api/accounts/*) gets that router's JSON "API endpoint not
// found" response, which has always used status 500. Each removed route must
// answer exactly like an unknown sibling under the same prefix.
function siblingUnknownRoute (path) {
  var mounted = ['/api/accounts/', '/api/transactions/'];

  for (var i = 0; i < mounted.length; i++) {
    if (path.indexOf(mounted[i]) === 0) {
      return mounted[i] + 'not-a-route';
    }
  }

  return '/api/not-a-route';
}

describe('Removed legacy HTTP routes', function () {
  var baselines = {};

  before(async function () {
    baselines['/api/not-a-route'] = await request('get', '/api/not-a-route');
    baselines['/api/accounts/not-a-route'] = await request('get', '/api/accounts/not-a-route');
    baselines['/api/transactions/not-a-route'] = await request('get', '/api/transactions/not-a-route');
  });

  it('should use the expected unknown-route responses as baselines', function () {
    node.expect(baselines['/api/not-a-route'].status).to.equal(404);

    ['/api/accounts/not-a-route', '/api/transactions/not-a-route'].forEach(function (path) {
      node.expect(baselines[path].status).to.equal(500);
      node.expect(baselines[path].body).to.deep.equal({
        success: false,
        error: 'API endpoint not found'
      });
    });
  });

  removedRoutes.forEach(function (route) {
    it('should treat ' + route.method.toUpperCase() + ' ' + route.path + ' as an unknown route', async function () {
      var baseline = baselines[siblingUnknownRoute(route.path)];
      var response = await request(route.method, route.path, {
        id: '1',
        secret: 'must-not-be-used',
        secondSecret: 'must-not-be-used',
        master: 'must-not-be-used'
      });

      node.expect(response.status).to.equal(baseline.status);
      node.expect(response.type).to.equal(baseline.type);
      node.expect(response.body).to.deep.equal(baseline.body);
      node.expect(JSON.stringify(response.body)).to.not.include('must-not-be-used');
    });
  });

  it('should never serve retired public DApp content', async function () {
    var publicPath = path.join(__dirname, '..', '..', 'public');
    var publicDappsPath = path.join(publicPath, 'dapps');
    var createdPublicPath = false;
    var createdDappsPath = false;
    var createdFixture = false;
    var fixtureName = [
      'retired-content-test-',
      crypto.randomBytes(8).toString('hex'),
      '.txt'
    ].join('');
    var testFile = path.join(publicDappsPath, fixtureName);
    var paths = [
      '/dapps/' + fixtureName,
      '/%64apps/' + fixtureName,
      '/dapps%2F' + fixtureName
    ];

    try {
      if (!fs.existsSync(publicPath)) {
        fs.mkdirSync(publicPath);
        createdPublicPath = true;
      } else {
        node.expect(fs.lstatSync(publicPath).isDirectory()).to.equal(true);
        node.expect(fs.lstatSync(publicPath).isSymbolicLink()).to.equal(false);
      }

      if (!fs.existsSync(publicDappsPath)) {
        fs.mkdirSync(publicDappsPath);
        createdDappsPath = true;
      } else {
        node.expect(fs.lstatSync(publicDappsPath).isDirectory()).to.equal(true);
        node.expect(fs.lstatSync(publicDappsPath).isSymbolicLink()).to.equal(false);
      }

      fs.writeFileSync(testFile, 'must not be served', { flag: 'wx' });
      createdFixture = true;

      var responses = await Promise.all(paths.map(function (retiredPath) {
        return request('get', retiredPath);
      }));

      responses.forEach(function (response) {
        node.expect(response.status).to.equal(404);
      });
    } finally {
      if (createdFixture) {
        fs.rmSync(testFile, { force: true });
      }
      if (createdDappsPath) {
        removeDirectoryIfEmpty(publicDappsPath);
      }
      if (createdPublicPath) {
        removeDirectoryIfEmpty(publicPath);
      }
    }
  });
});

function removeDirectoryIfEmpty (directoryPath) {
  try {
    fs.rmdirSync(directoryPath);
  } catch (error) {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') {
      throw error;
    }
  }
}

function request (method, path, body) {
  var pending = node.api[method](path)
      .set('Accept', 'application/json')
      .set('version', node.version)
      .set('nethash', node.config.nethash)
      .set('ip', '0.0.0.0')
      .set('port', node.config.port);

  if (body) {
    pending.send(body);
  }

  return pending;
}
