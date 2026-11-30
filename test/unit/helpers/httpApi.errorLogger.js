'use strict';

const { expect } = require('chai');
const express = require('express');
const bodyParser = require('body-parser');
const supertest = require('supertest');

const httpApi = require('../../../helpers/httpApi.js');

// A JSON parse error message from body-parser quotes part of the raw body. A
// client that still sends a passphrase in a malformed request must not find it
// echoed in the response or written to the node log.
describe('httpApi errorLogger', () => {
  const DUMMY_PASSPHRASE = 'abandon ability able about above absent absorb abstract absurd abuse access accident';

  function buildApp (logged) {
    const app = express();
    // Same parser stack as app.js.
    app.use(bodyParser.raw({ limit: '2mb' }));
    app.use(bodyParser.urlencoded({ extended: true, limit: '2mb', parameterLimit: 5000 }));
    app.use(bodyParser.json({ limit: '2mb' }));
    app.post('/api/transactions/process', (req, res) => res.send({ success: true }));
    app.use(httpApi.middleware.errorLogger.bind(null, {
      error: (...args) => logged.push(args)
    }));
    return app;
  }

  [
    '{"transaction": {}, "secret": ' + DUMMY_PASSPHRASE + '}',
    '{"transaction": {}, "secret": "' + DUMMY_PASSPHRASE,
    '{"secret": "' + DUMMY_PASSPHRASE + '",}'
  ].forEach((body, index) => {
    it(`should not echo or log the body of a malformed request (${index + 1})`, async () => {
      const logged = [];
      const response = await supertest(buildApp(logged))
          .post('/api/transactions/process')
          .set('Content-Type', 'application/json')
          .send(body);

      expect(response.status).to.equal(500);
      expect(response.body).to.eql({
        success: false,
        error: 'API error: Invalid request body (entity.parse.failed)'
      });
      expect(logged).to.have.lengthOf(1);

      const everything = JSON.stringify(response.body) + JSON.stringify(logged);
      for (const word of ['abandon', 'ability', 'absurd']) {
        expect(everything).to.not.include(word);
      }
    });
  });

  it('should keep the message of other API errors', () => {
    expect(httpApi.safeErrorMessage(new Error('Blockchain is loading'))).to.equal('Blockchain is loading');
  });
});
