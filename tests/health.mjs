import assert from 'node:assert/strict';
import { matchSession, uniqueSessions } from '../js/steps.js';

const min = 60000;
const log = { start: 10 * min, end: 70 * min };
const watch = { start: 11 * min, end: 69 * min, active: 310, total: 360 };
const other = { start: 60 * min, end: 90 * min };
const duplicate = { ...watch, end: watch.end - 5000 };
assert.equal(matchSession(null, [watch]), null);
assert.equal(matchSession({ start: 1 }, [watch]), null);
assert.equal(matchSession(log, [other]), null);
assert.equal(matchSession(log, [other, duplicate, watch]), watch);
assert.deepEqual(uniqueSessions([other, duplicate, watch], watch), [watch, other]);
assert.deepEqual(uniqueSessions([other, duplicate, watch], null), [other, duplicate]);
assert.equal(watch.active, 310);
console.log('Workout matching and duplicate imports passed');
