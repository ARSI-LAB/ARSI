import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AgentOutputError,
  OperationRejectedError,
  isAgentOutputError,
} from '../../src/contracts/runtime/errors.js';

test('Agent output failures remain recoverable by the owning call', () => {
  const error = new AgentOutputError('Invalid final response');

  assert.ok(error instanceof OperationRejectedError);
  assert.equal(error.name, 'AgentOutputError');
});

test('Agent output failures are recognized across class-identity boundaries', () => {
  assert.equal(
    isAgentOutputError(
      Object.assign(new Error('serialized'), { name: 'AgentOutputError' }),
    ),
    true,
  );
  assert.equal(
    isAgentOutputError(
      new Error('outer', {
        cause: new Error(
          "Agent output: data must have required property 'proposals'",
        ),
      }),
    ),
    true,
  );
  assert.equal(
    isAgentOutputError(
      new Error(
        'Agent final response must be a JSON object; cause: Unexpected token \'A\', "All three "... is not valid JSON',
      ),
    ),
    true,
  );
  assert.equal(
    isAgentOutputError({
      message: 'Agent transport failed',
      cause: {
        name: 'AgentOutputError',
        message: 'Agent final response must be a JSON object',
      },
    }),
    true,
  );
  assert.equal(isAgentOutputError(new Error('unrelated failure')), false);
});
