// node src/turns.check.mjs
import assert from 'node:assert/strict';
import { turnsOf, withMark } from './turns.js';

assert.deepEqual(turnsOf([]), []);

const t = turnsOf([['agent', 'hi'], ['user', 'q1'], ['tool', 'Read a'], ['agent', 'a1'], ['agent', 'a2'], ['user', 'q2'], ['tool', 'x'], ['tool', 'y'], ['error', 'boom']]);
assert.equal(t.length, 3);
assert.deepEqual(t[0], { n: 0, ask: null, start: 0, end: 0, tools: 0, error: false, agentText: 'hi' });
assert.deepEqual(t[1], { n: 1, ask: 'q1', start: 1, end: 4, tools: 1, error: false, agentText: 'a1\n\na2' });
assert.deepEqual(t[2], { n: 2, ask: 'q2', start: 5, end: 8, tools: 2, error: true, agentText: '' });

let s = withMark({}, 'a', 1, 'done', 1);
assert.deepEqual(s, { a: { at: 1, marks: { 1: 'done' } } });
assert.deepEqual(withMark(s, 'a', 1, undefined, 2), {});
for (let i = 0; i < 41; i++) s = withMark(s, `s${i}`, 0, 'open', 10 + i);
assert.equal(Object.keys(s).length, 40);
assert.ok(!s.a && !s.s0 && s.s40);
console.log('turns ok');
