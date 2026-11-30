'use strict';

var constants = require('../helpers/constants.js');

module.exports = {
  getTransactions: {
    id: 'chats.getTransactions',
    type: 'object',
    properties: {
      type: {
        type: 'integer',
        minimum: 0,
        maximum: 10
      },
      senderId: {
        type: 'string',
        format: 'address',
        minLength: 1,
        maxLength: 22
      },
      recipientId: {
        type: 'string',
        format: 'address',
        minLength: 1,
        maxLength: 22
      },
      inId: {
        type: 'string',
        format: 'address',
        minLength: 1,
        maxLength: 22
      },
      isIn: {
        type: 'string',
        format: 'address',
        minLength: 1,
        maxLength: 22
      },
      fromHeight: {
        type: 'integer',
        minimum: 1
      },
      toHeight: {
        type: 'integer',
        minimum: 1
      },
      orderBy: {
        type: 'string'
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 1000
      },
      offset: {
        type: 'integer',
        minimum: 0
      },
      returnUnconfirmed: {},
      includeDirectTransfers: {},
      withoutDirectTransfers: {}
    },
    additionalProperties: false
  },
  process: {
    id: 'chats.process',
    type: 'object',
    properties: {
      signature: {
        type: 'string',
        format: 'signature'
      }
    },
    required: ['signature']
  }
};
