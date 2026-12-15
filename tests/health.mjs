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

import { activityFacts } from '../js/steps.js';
import { periodRange, shiftAnchor } from '../js/summary.js';
const date = '2028-03-01';
const previous = '2028-02-29';
assert.deepEqual(periodRange('day', date), {kind: 'day', start: date, end: date, prevStart: previous, prevEnd: previous});
assert.equal(shiftAnchor('day', previous, 1), date);
const pulse = {...watch, beats: 1200, observedMs: 10 * min};
const health = {[date]: {active: 430, total: 1760, sessions: [pulse, pulse, {...other, beats: 600, observedMs: 5 * min}]}};
const days = [{date: previous, minutes: 15}, {date, minutes: 60}, {date:'2028-03-02', minutes: 50}];
const facts = activityFacts(days, {[date]: {session:log}}, date, health);
assert.equal(facts.active, 430);
assert.equal(facts.covered, 1);
assert.equal(facts.elapsed, 2);
assert.equal(facts.minutes, 94); // 15 logged minutes plus union of 11–69 and 60–90
assert.equal(facts.beats, 1200);
assert.equal(facts.bpm, 120);
assert.equal(activityFacts(days, {[date]: {manual:{minutes:30}}},date,health).minutes,45);
assert.equal(activityFacts(days, {}, date, {[date]: {sessions:[{...watch, avg: 120}]}}).beats,0);
assert.equal(activityFacts(days, {}, date, {}).bpm,null);
console.log('Day boundaries, partial coverage and overlapping watch sessions passed');
