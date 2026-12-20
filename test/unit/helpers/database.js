'use strict';

const { expect } = require('chai');
const { Client } = require('pg');

const database = require('../../../helpers/database.js');
const Sequence = require('../../../helpers/sequence.js');

describe('helpers/database', () => {
  describe('isLostConnectionError()', () => {
    it('recognizes driver codes and libpq text from a restarted server', () => {
      expect(database.isLostConnectionError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))).to.equal(true);
      expect(database.isLostConnectionError(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).to.equal(true);
      expect(database.isLostConnectionError(Object.assign(new Error('admin shutdown'), { code: '57P01' }))).to.equal(true);
      expect(database.isLostConnectionError(Object.assign(new Error('connection failure'), { code: '08006' }))).to.equal(true);
      expect(database.isLostConnectionError(new Error('connection to server at "::1", port 5432 failed: Connection refused'))).to.equal(true);
      expect(database.isLostConnectionError(new Error('server closed the connection unexpectedly'))).to.equal(true);
      expect(database.isLostConnectionError(new Error('Client has encountered a connection error and is not queryable'))).to.equal(true);
      expect(database.isLostConnectionError(new Error('Query read timeout'))).to.equal(true);
    });

    it('leaves ordinary query failures and cancellations on the same connection', () => {
      expect(database.isLostConnectionError(null)).to.equal(false);
      expect(database.isLostConnectionError(Object.assign(new Error('duplicate key'), { code: '23505' }))).to.equal(false);
      expect(database.isLostConnectionError(Object.assign(new Error('canceling statement due to user request'), { code: '57014' }))).to.equal(false);
      expect(database.isLostConnectionError(Object.assign(new Error('protocol violation'), { code: '08P01' }))).to.equal(false);
      expect(database.isLostConnectionError(new Error('column "height" does not exist'))).to.equal(false);
    });
  });

  describe('markLostClient()', () => {
    it('records the connectivity error so the pool destroys the client on release', () => {
      const client = { _queryable: true };
      const err = new Error('server closed the connection unexpectedly');

      database.markLostClient(err, client);

      expect(client.$connectionError).to.equal(err);
      expect(client._queryable).to.equal(false);
    });

    it('does not replace an error already recorded for that client', () => {
      const first = new Error('Connection terminated');
      const client = {
        $connectionError: first,
        _queryable: true
      };

      database.markLostClient(new Error('Query read timeout'), client);

      expect(client.$connectionError).to.equal(first);
      expect(client._queryable).to.equal(false);
    });

    it('does not mark a client for a normal SQL error', () => {
      const client = {};

      database.markLostClient(Object.assign(new Error('duplicate key'), { code: '23505' }), client);

      expect(client.$connectionError).to.equal(undefined);
    });
  });

  describe('preparePoolConfig()', () => {
    it('maps the legacy pool settings and arms connect recovery without a query timeout', () => {
      const source = {
        host: 'localhost',
        port: 5432,
        database: 'adamant_test',
        user: 'adamanttest',
        password: 'password',
        poolSize: 95,
        poolIdleTimeout: 30000,
        reapIntervalMillis: 1000,
        logEvents: ['error']
      };

      const prepared = database.preparePoolConfig(source);

      expect(source.poolSize).to.equal(95);
      expect(prepared.max).to.equal(95);
      expect(prepared.poolSize).to.equal(undefined);
      expect(prepared.idleTimeoutMillis).to.equal(30000);
      expect(prepared.connectionTimeoutMillis).to.equal(database.CONNECTION_TIMEOUT_MS);
      if (database.usesNativeDriver()) {
        expect(prepared.connect_timeout).to.equal(Math.floor(database.CONNECTION_TIMEOUT_MS / 1000));
      }
      expect(prepared.keepAlive).to.equal(true);
      expect(prepared.keepAliveInitialDelayMillis).to.equal(database.KEEPALIVE_INITIAL_DELAY_MS);
      expect(prepared.query_timeout).to.equal(undefined);
      expect(prepared.password).to.equal('password');
    });

    it('keeps an explicit connect timeout and keepalive delay', () => {
      const prepared = database.preparePoolConfig({
        user: 'adamanttest',
        poolSize: 4,
        connectionTimeoutMillis: 2500,
        keepAlive: false,
        keepAliveInitialDelayMillis: 1500,
        query_timeout: 1000
      });

      expect(prepared.connectionTimeoutMillis).to.equal(2500);
      if (database.usesNativeDriver()) {
        expect(prepared.connect_timeout).to.equal(2);
      }
      expect(prepared.keepAlive).to.equal(false);
      expect(prepared.keepAliveInitialDelayMillis).to.equal(1500);
      expect(prepared.query_timeout).to.equal(undefined);
    });
  });

  describe('nativeConnectTimeoutSeconds()', () => {
    const previousEnv = process.env.PGCONNECT_TIMEOUT;

    afterEach(() => {
      if (previousEnv == null) {
        delete process.env.PGCONNECT_TIMEOUT;
      } else {
        process.env.PGCONNECT_TIMEOUT = previousEnv;
      }
    });

    it('rejects fractional and negative configured timeouts', () => {
      expect(database.nativeConnectTimeoutSeconds({ options: { connect_timeout: 0.5 } }, 2000)).to.equal(2);
      expect(database.nativeConnectTimeoutSeconds({ options: { connect_timeout: -1 } }, 2000)).to.equal(2);
      expect(database.nativeConnectTimeoutSeconds({ options: { connect_timeout: '   ' } }, 2000)).to.equal(2);
    });

    it('keeps an explicit zero pool timeout instead of PGCONNECT_TIMEOUT', () => {
      process.env.PGCONNECT_TIMEOUT = '30';

      expect(database.nativeConnectTimeoutSeconds({ options: {} }, 0)).to.equal(0);
    });
  });

  describe('protectNativeConnect()', () => {
    it('keeps static Client properties on the wrapped constructor', () => {
      function OriginalClient () {}
      OriginalClient.Query = function Query () {};
      OriginalClient.prototype = {};

      const pool = {
        options: {},
        Client: OriginalClient,
        newClient: function () {}
      };

      database.protectNativeConnect(pool);

      expect(pool.Client.Query).to.equal(OriginalClient.Query);
    });
  });

  describe('enableQueryTimeout()', () => {
    it('sets the timeout on the pool and on clients already checked out for migrations', () => {
      const client = { connectionParameters: {} };
      const pool = {
        options: {},
        _clients: [client, null]
      };

      database.enableQueryTimeout(pool, database.QUERY_TIMEOUT_MS);

      expect(pool.options.query_timeout).to.equal(database.QUERY_TIMEOUT_MS);
      expect(client.connectionParameters.query_timeout).to.equal(database.QUERY_TIMEOUT_MS);
    });
  });

  describe('connection recovery', () => {
    const { modulesLoader } = require('../../common/initModule.js');
    let db;

    before(function (done) {
      modulesLoader.getDbConnection(function (err, connection) {
        db = connection;
        done(err);
      });
    });

    it('serves a query after PostgreSQL terminates the pooled backends', async function () {
      const first = await db.one('SELECT 1 AS ok');
      expect(Number(first.ok)).to.equal(1);

      expect(db.$pool.options.query_timeout).to.equal(database.QUERY_TIMEOUT_MS);
      expect(db.$pool.options.connectionTimeoutMillis).to.equal(database.CONNECTION_TIMEOUT_MS);
      if (database.usesNativeDriver()) {
        expect(db.$pool.options.connect_timeout).to.equal(Math.floor(database.CONNECTION_TIMEOUT_MS / 1000));
        expect(db.$pool.__adamantNativeConnectProtected).to.equal(true);
      }
      expect(db.$pool.options.keepAlive).to.equal(true);
      expect(db.$pool.listenerCount('error')).to.be.at.least(1);

      db.$pool._clients.forEach(function (client) {
        expect(client.connectionParameters.query_timeout).to.equal(database.QUERY_TIMEOUT_MS);
        if (database.usesNativeDriver()) {
          expect(client.connectionParameters.connect_timeout).to.equal(
              Math.floor(database.CONNECTION_TIMEOUT_MS / 1000)
          );
        }
      });

      const terminated = await terminatePooledBackends(modulesLoader.scope.config.db);
      expect(terminated).to.be.at.least(1);

      let lastError;

      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const recovered = await db.one('SELECT 1 AS ok');
          expect(Number(recovered.ok)).to.equal(1);
          return;
        } catch (err) {
          lastError = err;
          await delay(50);
        }
      }

      throw lastError;
    });

    it('releases an in-flight transaction timeout and advances the sequence', async function () {
      this.timeout(5000);

      const timeoutMs = 200;
      const probeTable = 'database_reconnect_probe';
      const sequence = new Sequence();
      let acquiredClient;
      let sequenceError;

      const onAcquire = function (client) {
        acquiredClient = acquiredClient || client;
      };

      db.$pool.on('acquire', onAcquire);
      database.enableQueryTimeout(db.$pool, timeoutMs);

      await db.none(`DROP TABLE IF EXISTS "${probeTable}"`);
      const started = Date.now();

      try {
        await new Promise(function (resolve, reject) {
          sequence.add(function (cb) {
            db.tx(function (t) {
              return t.none(`CREATE TABLE "${probeTable}" (id integer)`).then(function () {
                return t.one('SELECT pg_sleep(1)');
              });
            }).then(function () {
              cb();
            }).catch(cb);
          }, function (err) {
            sequenceError = err;
          });

          sequence.add(function (cb) {
            cb();
          }, function (err) {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      } finally {
        db.$pool.removeListener('acquire', onAcquire);
        database.enableQueryTimeout(db.$pool, database.QUERY_TIMEOUT_MS);
      }

      expect(sequenceError).to.be.instanceOf(Error);
      expect(Date.now() - started).to.be.lessThan(timeoutMs * 1.6);
      expect(acquiredClient).to.not.equal(undefined);
      expect(db.$pool._clients).to.not.include(acquiredClient);

      const recovered = await db.one('SELECT 1 AS ok');
      expect(Number(recovered.ok)).to.equal(1);
      expect(db.$pool._clients).to.not.include(acquiredClient);

      const probe = await db.one(
          'SELECT to_regclass($1) AS table_name',
          [probeTable]
      );
      expect(probe.table_name).to.equal(null);
    });
  });
});

/**
 * Asks PostgreSQL to drop every other backend of this test database.
 * @param {object} dbConfig
 * @return {Promise<number>}
 */
async function terminatePooledBackends (dbConfig) {
  const client = new Client({
    host: dbConfig.host,
    port: dbConfig.port,
    database: dbConfig.database,
    user: dbConfig.user,
    password: dbConfig.password
  });

  await client.connect();

  try {
    const result = await client.query(
        'SELECT pid FROM pg_stat_activity WHERE datname = $1 AND usename = $2 AND pid <> pg_backend_pid()',
        [dbConfig.database, dbConfig.user]
    );

    for (const row of result.rows) {
      await client.query('SELECT pg_terminate_backend($1::int)', [row.pid]);
    }

    return result.rows.length;
  } finally {
    await client.end();
  }
}

/**
 * @param {number} ms
 * @return {Promise<void>}
 */
function delay (ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

describe('native connection timeout', function () {
  const { modulesLoader } = require('../../common/initModule.js');

  before(function () {
    if (!database.usesNativeDriver()) {
      this.skip();
    }
  });

  function databaseConfig (port, connectionTimeoutMillis, connectTimeoutSeconds) {
    const dbConfig = modulesLoader.scope.config.db;
    const config = {
      // The proxy listens on IPv4. `localhost` can resolve to ::1 and miss it.
      host: '127.0.0.1',
      port: port,
      database: dbConfig.database,
      user: dbConfig.user,
      password: dbConfig.password,
      poolSize: 20,
      connectionTimeoutMillis: connectionTimeoutMillis
    };

    if (connectTimeoutSeconds != null) {
      config.connect_timeout = connectTimeoutSeconds;
    }

    return database.preparePoolConfig(config);
  }

  it('settles a query whose native connect finishes after the pool timer', function (done) {
    this.timeout(25000);

    const net = require('net');
    const domain = require('domain');
    const pgp = require('pg-promise')({ pgNative: true });
    const dbConfig = modulesLoader.scope.config.db;
    const timers = [];
    const sockets = [];
    const domainErrors = [];
    const proxy = net.createServer(function (client) {
      sockets.push(client);
      client.pause();
      client.on('error', function () {});
      timers.push(setTimeout(function () {
        const server = net.connect(dbConfig.port || 5432, '127.0.0.1');

        sockets.push(server);
        server.on('error', function () {
          client.destroy();
        });
        client.on('close', function () {
          server.destroy();
        });
        server.on('close', function () {
          client.destroy();
        });
        client.pipe(server).pipe(client);
      }, 2000));
    });

    function closeProxy () {
      timers.forEach(function (timer) {
        clearTimeout(timer);
      });
      sockets.forEach(function (socket) {
        socket.destroy();
      });
      proxy.close();
    }

    proxy.listen(0, '127.0.0.1', function () {
      // Pool timer is shorter than the handshake delay. Native connects also
      // share the libuv thread pool, so later clients start after earlier ones
      // finish. libpq must keep a deadline longer than that whole wait.
      const db = pgp(databaseConfig(proxy.address().port, 1000, 10));
      let pending = 11;
      let succeeded = 0;
      let failed = false;
      const queryErrors = [];

      database.protectNativeConnect(db.$pool);
      database.enableQueryTimeout(db.$pool, 3000);

      function settleOne (err) {
        pending -= 1;
        if (err) {
          queryErrors.push(err && err.message ? err.message : String(err));
        } else {
          succeeded += 1;
        }
        if (pending === 0) {
          finish(succeeded === 11 ? null : new Error('delayed native connect did not complete every query: ' + queryErrors.join(' | ')));
        }
      }

      function finish (err) {
        if (failed) {
          return;
        }
        failed = true;
        const client = db.$pool._clients[0];
        const connectTimeout = client && client.connectionParameters ?
          client.connectionParameters.connect_timeout :
          null;

        closeProxy();
        db.$pool.end().catch(function () {}).finally(function () {
          if (err) {
            done(err);
            return;
          }

          try {
            expect(pending).to.equal(0);
            expect(domainErrors).to.deep.equal([]);
            expect(connectTimeout).to.equal(10);
            done();
          } catch (assertErr) {
            done(assertErr);
          }
        });
      }

      for (let i = 0; i < 10; i++) {
        const other = domain.create();

        other.on('error', function (err) {
          domainErrors.push(err && err.message ? err.message : String(err));
        });
        other.run(function () {
          db.query('SELECT 1').then(function () {
            settleOne();
          }, settleOne);
        });
      }

      const request = domain.create();

      request.on('error', function (err) {
        domainErrors.push(err && err.message ? err.message : String(err));
      });
      request.run(function () {
        db.query('SELECT 1').then(function () {
          settleOne();
        }, settleOne);
      });

      timers.push(setTimeout(function () {
        if (pending !== 0) {
          finish(new Error('queries did not settle before the pool was closed'));
        }
      }, 15000));
    });
  });

  it('settles the same delayed native connect without an active domain', function (done) {
    this.timeout(25000);

    const net = require('net');
    const pgp = require('pg-promise')({ pgNative: true });
    const dbConfig = modulesLoader.scope.config.db;
    const timers = [];
    const sockets = [];
    const proxy = net.createServer(function (client) {
      sockets.push(client);
      client.pause();
      client.on('error', function () {});
      timers.push(setTimeout(function () {
        const server = net.connect(dbConfig.port || 5432, '127.0.0.1');

        sockets.push(server);
        server.on('error', function () {
          client.destroy();
        });
        client.pipe(server).pipe(client);
      }, 2000));
    });

    proxy.listen(0, '127.0.0.1', function () {
      const db = pgp(databaseConfig(proxy.address().port, 1000, 10));

      database.protectNativeConnect(db.$pool);
      db.query('SELECT 1 AS ok').then(function (row) {
        timers.forEach(function (timer) {
          clearTimeout(timer);
        });
        sockets.forEach(function (socket) {
          socket.destroy();
        });
        proxy.close();
        return db.$pool.end().then(function () {
          expect(Number(row[0].ok)).to.equal(1);
          done();
        });
      }).catch(function (err) {
        timers.forEach(function (timer) {
          clearTimeout(timer);
        });
        sockets.forEach(function (socket) {
          socket.destroy();
        });
        proxy.close();
        db.$pool.end().catch(function () {}).finally(function () {
          done(err);
        });
      });
    });
  });

  it('rejects a native connect that never completes the handshake', function (done) {
    this.timeout(10000);

    const net = require('net');
    const pgp = require('pg-promise')({ pgNative: true });
    const sockets = [];
    const blackhole = net.createServer(function (client) {
      sockets.push(client);
      client.on('error', function () {});
    });

    blackhole.listen(0, '127.0.0.1', function () {
      const db = pgp(databaseConfig(blackhole.address().port, 2000));
      const started = Date.now();

      database.protectNativeConnect(db.$pool);
      const createdClients = [];
      const ProtectedClient = db.$pool.Client;
      db.$pool.Client = function (options) {
        const client = new ProtectedClient(options);
        createdClients.push(client);
        return client;
      };
      db.$pool.Client.prototype = ProtectedClient.prototype;
      Object.setPrototypeOf(db.$pool.Client, ProtectedClient);

      db.query('SELECT 1').then(function () {
        done(new Error('blackhole connect unexpectedly succeeded'));
      }).catch(function (err) {
        const elapsed = Date.now() - started;

        sockets.forEach(function (socket) {
          socket.destroy();
        });
        blackhole.close();
        db.$pool.end().catch(function () {}).finally(function () {
          try {
            expect(err).to.be.instanceOf(Error);
            expect(elapsed).to.be.at.least(1500);
            expect(elapsed).to.be.lessThan(6000);
            expect(createdClients).to.have.lengthOf(1);
            expect(createdClients[0].connectionParameters.connect_timeout).to.equal(2);
            done();
          } catch (assertErr) {
            done(assertErr);
          }
        });
      });
    });
  });
});
