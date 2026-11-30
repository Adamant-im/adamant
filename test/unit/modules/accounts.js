'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const { modulesLoader } = require('../../common/initModule.js');

const constants = require('../../../helpers/constants.js');
const bignum = require('../../../helpers/bignum.js');

const { isPublicKey } = require('../../../helpers/publicKey.js');
const { randomPassphrase } = require('../../common/utils.js');

const Accounts = require('../../../modules/accounts.js');

const {
  testAccount,
  notAMnemonicPassphrase,
  nonExistingAddress,
  invalidPublicKey,
  invalidAddress
} = require('../../common/stubs/account.js');

describe('accounts', function () {
  /**
   * @type {Accounts}
   */
  let accounts;
  let modules;

  const dummyBlock = {
    id: '9314232245035524467',
    height: 1,
    timestamp: 0
  };

  before(function (done) {
    modulesLoader.initAllModules((err, __modules) => {
      if (err) {
        return done(err);
      }

      const blocks = __modules.blocks;
      blocks.lastBlock.set(dummyBlock);

      const delegates = __modules.delegates;
      delegates.onBind(__modules);

      const transactions = __modules.transactions;
      transactions.onBind(__modules);

      modules = __modules;
      accounts = __modules.accounts;

      done();
    });
  });

  describe('generateAddressBuPublicKey()', () => {
    it('should throw an error when called without parameters', () => {
      expect(accounts.generateAddressByPublicKey).to.throw();
    });

    it('should throw error when called with invalid public key', () => {
      expect(() =>
        accounts.generateAddressByPublicKey(invalidPublicKey)
      ).to.throw('Invalid public key');
    });

    it('should return a valid address when called with valid public key', () => {
      const address = accounts.generateAddressByPublicKey(
          testAccount.publicKey
      );
      expect(address).to.equal(testAccount.address);
    });
  });

  describe('getAccount()', () => {
    before(function (done) {
      // Shared test DB mem_* can drift (rebuild/checkpoint tests); restore genesis
      // delegate fixture fields only when the row exists but username is empty.
      modulesLoader.getDbConnection(function (err, db) {
        if (err) {
          return done(err);
        }

        db.none(
            'UPDATE mem_accounts SET "username" = ${username}, "isDelegate" = 1 WHERE "address" = ${address} AND COALESCE("username", \'\') = \'\'',
            { username: testAccount.username, address: testAccount.address }
        ).then(function () {
          done();
        }).catch(done);
      });
    });

    it('should throw error when called without parameters', () => {
      expect(accounts.getAccount).to.throw();
    });

    it('should return null if no account matches the address', (done) => {
      const filter = { address: nonExistingAddress };
      accounts.getAccount(filter, ['address'], (err, account) => {
        expect(err).not.to.exist;
        expect(account).to.be.null;
        done();
      });
    });

    it('should return error when called with invalid public key and NO fields provided', (done) => {
      const filter = { publicKey: invalidPublicKey };
      accounts.getAccount(filter, (err) => {
        expect(err).to.include('Invalid public key');
        done();
      });
    });

    it('should return error when called with invalid public key and fields argument is provided', (done) => {
      const filter = { publicKey: invalidPublicKey };
      accounts.getAccount(filter, ['balance'], (err) => {
        expect(err).to.include('Invalid public key');
        done();
      });
    });

    it('should throw an error when called with no callback AND fields parameter', () => {
      const filter = { publicKey: invalidPublicKey };
      expect(() => accounts.getAccount(filter)).to.throw();
    });

    it('should throw an error when called with no callback but fields parameter', () => {
      const filter = { publicKey: invalidPublicKey };
      expect(() => accounts.getAccount(filter, ['balance'])).to.throw();
    });

    it('should throw an error when fields parameter is not an array', () => {
      const filter = { publicKey: testAccount.publicKey };
      const invalidFields = 123;
      expect(() => accounts.getAccount(filter, invalidFields)).to.throw();
    });

    it('should return the specified fields of an account matching the given address', (done) => {
      const filter = { address: testAccount.address };
      accounts.getAccount(
          filter,
          ['username', 'address', 'publicKey'],
          (err, account) => {
            expect(err).not.to.exist;
            expect(account).to.eql({
              username: testAccount.username,
              address: testAccount.address,
              publicKey: testAccount.publicKey
            });
            done();
          }
      );
    });

    it('should return the specified fields of an account matching the given public key', (done) => {
      const filter = { publicKey: testAccount.publicKey };
      accounts.getAccount(filter, ['username', 'address'], (err, account) => {
        expect(err).not.to.exist;
        expect(account).to.eql({
          username: testAccount.username,
          address: testAccount.address
        });
        done();
      });
    });
  });

  // inherits behaviour from logic.account.getAll()
  describe('getAccounts()', () => {
    it('should throw error when called without parameters', () => {
      expect(accounts.getAccounts).to.throw();
    });
  });

  describe('setAccountAndGet', () => {
    it('should return error when called without public key or address', (done) => {
      accounts.setAccountAndGet({}, (err, accounts) => {
        expect(accounts).not.to.exist;
        expect(err).to.equal('Missing address or public key');
        done();
      });
    });

    it('should throw an error when invalid data is provided and no callback is specified', () => {
      expect(() => accounts.setAccountAndGet({})).to.throw(
          'Missing address or public key'
      );
    });

    it('should return error when invalid public key is provided', (done) => {
      const cb = sinon.fake();
      expect(() =>
        accounts.setAccountAndGet({ publicKey: invalidPublicKey }, cb)
      ).to.throw('Invalid public key');
      expect(cb.called).to.be.false;
      done();
    });

    it('should change the account balance and return the account', (done) => {
      const amount = 100000;

      function undo (previous) {
        accounts.setAccountAndGet(
            {
              publicKey: testAccount.publicKey,
              balance: previous.balance,
              u_balance: previous.u_balance
            },
            (err) => {
              expect(err).not.to.exist;
              done();
            }
        );
      }

      accounts.getAccount(
          { address: testAccount.address },
          ['balance', 'u_balance'],
          (err, accountBefore) => {
            expect(err).not.to.exist;

            const balance = new bignum(accountBefore.balance)
                .plus(amount)
                .toString();
            const u_balance = new bignum(accountBefore.balance)
                .plus(amount)
                .toString();

            accounts.setAccountAndGet(
                {
                  publicKey: testAccount.publicKey,
                  balance,
                  u_balance
                },
                (err, account) => {
                  expect(err).not.to.exist;

                  // check returned values
                  expect(account.balance).to.equal(balance);
                  expect(account.u_balance).to.equal(u_balance);

                  // check if the values were actually saved
                  accounts.getAccount(
                      { address: testAccount.address },
                      ['balance', 'u_balance'],
                      (err, accountAfter) => {
                        expect(err).not.to.exist;

                        expect(accountAfter.balance).to.equal(balance);
                        expect(accountAfter.u_balance).to.equal(u_balance);

                        undo(accountBefore);
                      }
                  );
                }
            );
          }
      );
    });
  });

  describe('mergeAccountAndGet', () => {
    it('should return error when called without parameters', (done) => {
      accounts.mergeAccountAndGet({}, (err, accounts) => {
        expect(accounts).not.to.exist;
        expect(err).to.equal('Missing address or public key');
        done();
      });
    });

    it('should throw an error when invalid data is provided and no callback is specified', () => {
      expect(() => accounts.mergeAccountAndGet({})).to.throw(
          'Missing address or public key'
      );
    });

    it('should throw an error when invalid public key is provided and no address is specified', (done) => {
      const cb = sinon.fake();
      expect(() =>
        accounts.mergeAccountAndGet({ publicKey: invalidPublicKey }, cb)
      ).to.throw('Invalid public key');
      expect(cb.called).to.be.false;
      done();
    });

    it('should change the account balance and return the account', (done) => {
      const amount = 100000;

      function undo (previous) {
        accounts.mergeAccountAndGet(
            {
              publicKey: testAccount.publicKey,
              balance: -amount,
              u_balance: -amount
            },
            (err) => {
              expect(err).not.to.exist;

              accounts.getAccount(
                  { publicKey: testAccount.publicKey },
                  ['balance', 'u_balance'],
                  (err, account) => {
                    expect(err).not.to.exist;
                    expect(account.balance).to.equal(previous.balance);
                    expect(account.u_balance).to.equal(previous.u_balance);

                    done();
                  }
              );
            }
        );
      }

      accounts.getAccount(
          { address: testAccount.address },
          ['balance', 'u_balance'],
          (err, accountBefore) => {
            expect(err).not.to.exist;

            const balance = new bignum(accountBefore.balance)
                .plus(amount)
                .toString();
            const u_balance = new bignum(accountBefore.u_balance)
                .plus(amount)
                .toString();

            accounts.mergeAccountAndGet(
                {
                  publicKey: testAccount.publicKey,
                  balance: amount,
                  u_balance: amount
                },
                (err, account) => {
                  expect(err).not.to.exist;

                  // check returned values
                  expect(account.balance).to.equal(balance);
                  expect(account.u_balance).to.equal(u_balance);

                  // check if the values were actually saved
                  accounts.getAccount(
                      { address: testAccount.address },
                      ['balance', 'u_balance'],
                      (err, accountAfter) => {
                        expect(err).not.to.exist;

                        expect(accountAfter.balance).to.equal(balance);
                        expect(accountAfter.u_balance).to.equal(u_balance);

                        undo(accountBefore);
                      }
                  );
                }
            );
          }
      );
    });
  });

  describe('isLoaded', () => {
    it('should return false before accounts.onBind() was called', function () {
      expect(accounts.isLoaded()).to.be.false;
    });
  });

  describe('onBind()', () => {
    it('should initialize modules', () => {
      accounts.onBind(modules);
      expect(accounts.isLoaded()).to.be.true;
    });
  });

  describe('internal.top()', () => {
    const rawTopAccounts = [
      {
        address: 'U5338684603617333081',
        balance: '1960000000000000',
        publicKey: '9184c87b846dec0dc4010def579fecf5dad592a59b37a013c7e6975597681f58',
        username: null,
        isDelegate: 0
      },
      {
        address: 'U12559234133690317086',
        balance: '100000000000000',
        publicKey: 'd365e59c9880bd5d97c78475010eb6d96c7a3949140cda7e667f9513218f9089',
        username: 'kind',
        isDelegate: 1
      }
    ];

    let countAccountsStub;
    let getAccountsStub;

    afterEach(() => {
      if (countAccountsStub) {
        countAccountsStub.restore();
        countAccountsStub = null;
      }

      if (getAccountsStub) {
        getAccountsStub.restore();
        getAccountsStub = null;
      }
    });

    it('should return paginated top accounts with metadata', (done) => {
      countAccountsStub = sinon.stub(accounts, 'countAccounts').callsFake((filter, cb) => {
        cb(null, 50);
      });
      getAccountsStub = sinon.stub(accounts, 'getAccounts').callsFake((filter, fields, cb) => {
        cb(null, rawTopAccounts);
      });

      accounts.internal.top({ limit: 2, offset: 10 }, (err, response) => {
        expect(err).not.to.exist;
        expect(countAccountsStub.firstCall.args[0]).to.eql({
          balance: { $gt: 0 }
        });
        expect(getAccountsStub.firstCall.args[0]).to.eql({
          balance: { $gt: 0 },
          sort: {
            balance: -1,
            address: 1
          },
          offset: 10,
          limit: 2
        });
        expect(getAccountsStub.firstCall.args[1]).to.eql(['address', 'balance', 'publicKey', 'username', 'isDelegate']);
        expect(response).to.eql({
          success: true,
          accounts: rawTopAccounts,
          count: 50,
          limit: 2,
          offset: 10
        });
        done();
      });
    });

    it('should default pagination and filter delegates when requested', (done) => {
      countAccountsStub = sinon.stub(accounts, 'countAccounts').callsFake((filter, cb) => {
        cb(null, 1);
      });
      getAccountsStub = sinon.stub(accounts, 'getAccounts').callsFake((filter, fields, cb) => {
        cb(null, [rawTopAccounts[1]]);
      });

      accounts.internal.top({ isDelegate: 1 }, (err, response) => {
        expect(err).not.to.exist;
        expect(countAccountsStub.firstCall.args[0]).to.eql({
          isDelegate: 1,
          balance: { $gt: 0 }
        });
        expect(getAccountsStub.firstCall.args[0]).to.eql({
          isDelegate: 1,
          balance: { $gt: 0 },
          sort: {
            balance: -1,
            address: 1
          },
          offset: 0,
          limit: 100
        });
        expect(response.accounts).to.eql([rawTopAccounts[1]]);
        expect(response.count).to.equal(1);
        expect(response.limit).to.equal(100);
        expect(response.offset).to.equal(0);
        done();
      });
    });

    it('should normalize string query parameters from HTTP requests', (done) => {
      countAccountsStub = sinon.stub(accounts, 'countAccounts').callsFake((filter, cb) => {
        cb(null, 1);
      });
      getAccountsStub = sinon.stub(accounts, 'getAccounts').callsFake((filter, fields, cb) => {
        cb(null, [rawTopAccounts[1]]);
      });

      accounts.internal.top({ limit: '2', offset: '3', isDelegate: '1' }, (err, response) => {
        expect(err).not.to.exist;
        expect(countAccountsStub.firstCall.args[0]).to.eql({
          isDelegate: 1,
          balance: { $gt: 0 }
        });
        expect(getAccountsStub.firstCall.args[0]).to.include({
          isDelegate: 1,
          offset: 3,
          limit: 2
        });
        expect(response.limit).to.equal(2);
        expect(response.offset).to.equal(3);
        done();
      });
    });

    it('should return count-only pagination when limit is zero', (done) => {
      countAccountsStub = sinon.stub(accounts, 'countAccounts').callsFake((filter, cb) => {
        cb(null, 50);
      });
      getAccountsStub = sinon.stub(accounts, 'getAccounts');

      accounts.internal.top({ limit: 0, offset: 20 }, (err, response) => {
        expect(err).not.to.exist;
        expect(getAccountsStub.called).to.be.false;
        expect(countAccountsStub.firstCall.args[0]).to.eql({
          balance: { $gt: 0 }
        });
        expect(response).to.eql({
          success: true,
          accounts: [],
          count: 50,
          limit: 0,
          offset: 20
        });
        done();
      });
    });

    it('should reject out-of-range pagination before querying accounts', (done) => {
      countAccountsStub = sinon.stub(accounts, 'countAccounts');
      getAccountsStub = sinon.stub(accounts, 'getAccounts');

      accounts.internal.top({ limit: '101' }, (err, response) => {
        expect(err).to.equal('Invalid limit: value must be at most 100');
        expect(response).not.to.exist;
        expect(countAccountsStub.called).to.be.false;
        expect(getAccountsStub.called).to.be.false;
        done();
      });
    });

    it('should forward count errors', (done) => {
      countAccountsStub = sinon.stub(accounts, 'countAccounts').callsFake((filter, cb) => {
        cb('Account#count error');
      });
      getAccountsStub = sinon.stub(accounts, 'getAccounts');

      accounts.internal.top({}, (err, response) => {
        expect(err).to.equal('Account#count error');
        expect(response).not.to.exist;
        expect(getAccountsStub.called).to.be.false;
        done();
      });
    });
  });

  describe('shared', () => {
    const accountKeys = [
      'address',
      'unconfirmedBalance',
      'balance',
      'publicKey',
      'unconfirmedSignature',
      'secondSignature',
      'secondPublicKey',
      'multisignatures',
      'u_multisignatures'
    ];

    describe('new()', () => {
      it('should return error when invalid public key is provided', (done) => {
        const body = { publicKey: invalidPublicKey };

        accounts.shared.new({ body }, (err, response) => {
          expect(response).not.to.exist;
          expect(err).to.include(
              'Object didn\'t pass validation for format publicKey'
          );
          done();
        });
      });

      it('should return account data for a new account', (done) => {
        const passphrase = randomPassphrase();
        const hash = modulesLoader.scope.ed.createPassPhraseHash(passphrase);
        const keypair = modulesLoader.scope.ed.makeKeypair(hash);
        const publicKey = keypair.publicKey.toString('hex');

        const body = { publicKey };
        accounts.shared.new({ body }, (err, response) => {
          expect(err).not.to.exist;
          expect(response.account).to.have.all.keys(accountKeys);
          done();
        });
      });

      it('should return account data for an existing account', (done) => {
        const body = { publicKey: testAccount.publicKey };
        accounts.shared.new({ body }, (err, response) => {
          expect(err).not.to.exist;
          expect(response.account).to.have.all.keys(accountKeys);
          done();
        });
      });
    });

    describe('getBalance()', () => {
      it('should return error when invalid address is provided', (done) => {
        const body = { address: testAccount.publicKey };
        accounts.shared.getBalance({ body }, (err, response) => {
          expect(err).to.include(
              'Object didn\'t pass validation for format address'
          );
          expect(response).not.to.exist;
          done();
        });
      });

      it('should return balance for an existing account', (done) => {
        const body = { address: testAccount.address };
        accounts.shared.getBalance({ body }, (err, response) => {
          expect(err).not.to.exist;

          const balanceKeys = ['balance', 'unconfirmedBalance'];
          expect(response).to.have.all.keys(balanceKeys);
          done();
        });
      });

      it('should return zero balance for non-existing account', (done) => {
        const body = { address: nonExistingAddress };
        accounts.shared.getBalance({ body }, (err, response) => {
          expect(err).not.to.exist;
          expect(response.balance).to.equal('0');
          expect(response.unconfirmedBalance).to.equal('0');
          done();
        });
      });
    });

    describe('getPublickey()', () => {
      it('should return an error when invalid address is provided', (done) => {
        const body = { address: testAccount.publicKey };
        accounts.shared.getPublickey({ body }, (err, response) => {
          expect(err).to.include(
              'Object didn\'t pass validation for format address'
          );
          expect(response).not.to.exist;
          done();
        });
      });

      it('should return public key for an existing account', (done) => {
        const body = { address: testAccount.address };
        accounts.shared.getPublickey({ body }, (err, response) => {
          expect(err).not.to.exist;
          expect(response.publicKey).to.equal(testAccount.publicKey);
          done();
        });
      });

      it('should return error for non-existing account', (done) => {
        const body = { address: nonExistingAddress };
        accounts.shared.getPublickey({ body }, (err, response) => {
          expect(response).not.to.exist;
          expect(err).to.equal('Account not found');
          done();
        });
      });
    });

    describe('getDelegates()', () => {
      const responseKeys = ['delegates'];

      it('should return error when invalid address is provided', (done) => {
        const body = { address: testAccount.publicKey };
        accounts.shared.getDelegates({ body }, (err, response) => {
          expect(err).to.include(
              'Object didn\'t pass validation for format address'
          );
          expect(response).not.to.exist;
          done();
        });
      });

      it('should return the delegates voted by the address', (done) => {
        const body = { address: testAccount.address };
        accounts.shared.getDelegates({ body }, (err, response) => {
          expect(err).not.to.exist;
          accounts.getAccount(body, (err, account) => {
            expect(err).not.to.exist;
            expect(response).to.have.all.keys(responseKeys);
            expect(response.delegates).to.be.an('array');
            response.delegates.forEach((delegate) =>
              expect(account.delegates).to.include(delegate.publicKey)
            );
            done();
          });
        });
      });

      it('should return an empty delegate list for an account without votes', (done) => {
        const getAccountStub = sinon.stub(accounts, 'getAccount').callsFake((filter, cb) => {
          cb(null, { address: filter.address, delegates: null });
        });

        const body = { address: testAccount.address };
        accounts.shared.getDelegates({ body }, (err, response) => {
          getAccountStub.restore();

          expect(err).not.to.exist;
          expect(response).to.eql({ delegates: [] });
          done();
        });
      });

      it('should return account lookup errors', (done) => {
        const getAccountStub = sinon.stub(accounts, 'getAccount').callsFake((filter, cb) => {
          cb('Account#get error');
        });

        const body = { address: testAccount.address };
        accounts.shared.getDelegates({ body }, (err, response) => {
          getAccountStub.restore();

          expect(response).not.to.exist;
          expect(err).to.equal('Account#get error');
          done();
        });
      });

      it('should return delegate listing errors instead of throwing', (done) => {
        const getAccountStub = sinon.stub(accounts, 'getAccount').callsFake((filter, cb) => {
          cb(null, { address: filter.address, delegates: [testAccount.publicKey] });
        });
        const getDelegatesStub = sinon.stub(modules.delegates, 'getDelegates').callsFake((query, filter, cb) => {
          cb('Invalid sort field');
        });

        const body = { address: testAccount.address };
        accounts.shared.getDelegates({ body }, (err, response) => {
          getAccountStub.restore();
          getDelegatesStub.restore();

          expect(response).not.to.exist;
          expect(err).to.equal('Invalid sort field');
          done();
        });
      });
    });

    describe('getDelegatesFee()', () => {
      it('should return delegates fee', (done) => {
        accounts.shared.getDelegatesFee({}, (err, response) => {
          expect(err).not.to.exist;
          expect(response).to.have.all.keys(['fee']);
          expect(response.fee).to.equal(constants.fees.delegate);
          done();
        });
      });
    });

    describe('getAccount()', () => {
      it('should return the account matching the given address', (done) => {
        const body = { address: testAccount.address };
        accounts.shared.getAccount({ body }, (err, response) => {
          expect(err).not.to.exist;

          const { account } = response;
          expect(account).to.have.all.keys(accountKeys);
          expect(account.address).to.equal(testAccount.address);
          expect(account.publicKey).to.equal(testAccount.publicKey);
          done();
        });
      });

      it('should return the account matching the given publicKey', (done) => {
        const body = { publicKey: testAccount.publicKey };
        accounts.shared.getAccount({ body }, (err, response) => {
          expect(err).not.to.exist;

          const { account } = response;
          expect(account).to.have.all.keys(accountKeys);
          expect(account.address).to.equal(testAccount.address);
          expect(account.publicKey).to.equal(testAccount.publicKey);
          done();
        });
      });

      it('should return the account the account matching the given public key and address', (done) => {
        const body = {
          address: testAccount.address,
          publicKey: testAccount.publicKey
        };
        accounts.shared.getAccount({ body }, (err, response) => {
          expect(err).not.to.exist;

          const { account } = response;
          expect(account).to.have.all.keys(accountKeys);
          expect(account.address).to.equal(testAccount.address);
          expect(account.publicKey).to.equal(testAccount.publicKey);
          done();
        });
      });

      it('should return error if the address and the public key do not match', (done) => {
        const body = {
          address: nonExistingAddress,
          publicKey: testAccount.publicKey
        };
        accounts.shared.getAccount({ body }, (err, response) => {
          expect(err).to.equal('Account publicKey does not match address');
          expect(response).not.to.exist;
          done();
        });
      });

      it('should return error for non-existing account', (done) => {
        const body = { address: nonExistingAddress };
        accounts.shared.getAccount({ body }, (err, response) => {
          expect(err).to.equal('Account not found');
          expect(response).not.to.exist;
          done();
        });
      });

      it('should return error when invalid public key is provided', (done) => {
        const body = { publicKey: invalidPublicKey };
        accounts.shared.getAccount({ body }, (err, response) => {
          expect(err).to.include(
              'Object didn\'t pass validation for format publicKey'
          );
          expect(response).not.to.exist;
          done();
        });
      });

      it('should return error when invalid address is provided', (done) => {
        const body = { address: invalidAddress };
        accounts.shared.getAccount({ body }, (err, response) => {
          expect(err).to.include(
              'Object didn\'t pass validation for format address'
          );
          expect(response).not.to.exist;
          done();
        });
      });
    });
  });
});
