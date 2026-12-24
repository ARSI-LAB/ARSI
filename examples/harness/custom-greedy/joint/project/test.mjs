import assert from 'node:assert/strict';
import { selectRequest } from './built-context.mjs';

assert.deepEqual(selectRequest('Calculate 25 times 3.'), [25, 3]);
assert.equal(selectRequest('No request.'), undefined);
