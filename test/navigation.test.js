const test = require('node:test');
const assert = require('node:assert');
const { target_index, parse_skip_count } = require('../lib/navigation');

test('target_index wraps by default', () => {
    assert.strictEqual(target_index({ current: 0, length: 5 }), 1);
    assert.strictEqual(target_index({ current: 4, length: 5 }), 0);
    assert.strictEqual(target_index({ current: 0, length: 5, backward: true }), 4);
    assert.strictEqual(target_index({ current: 1, length: 5, steps: 2 }), 3);
    assert.strictEqual(target_index({ current: 1, length: 5, steps: 7 }), 3);
    assert.strictEqual(target_index({ current: 1, length: 5, steps: 7, backward: true }), 4);
});

test('target_index without wrap clamps to the ends', () => {
    assert.strictEqual(target_index({ current: 1, length: 5, steps: 3, wrap: false }), 4);
    assert.strictEqual(target_index({ current: 3, length: 5, steps: 10, wrap: false }), 4);
    assert.strictEqual(target_index({ current: 3, length: 5, steps: 10, backward: true, wrap: false }), 0);
    assert.strictEqual(target_index({ current: 0, length: 5, steps: 1, backward: true, wrap: false }), 0);
});

test('target_index edge cases', () => {
    assert.strictEqual(target_index({ current: 0, length: 0 }), -1);
    assert.strictEqual(target_index({ current: -1, length: 3 }), 0, 'unknown current image starts at the first');
    assert.strictEqual(target_index({ current: 9, length: 3 }), 0);
    assert.strictEqual(target_index({ current: 0, length: 1 }), 0);
});

test('parse_skip_count', () => {
    assert.strictEqual(parse_skip_count('5'), 5);
    assert.strictEqual(parse_skip_count(' 12 '), 12);
    assert.strictEqual(parse_skip_count(7), 7);
    for (const bad of ['', '0', '-3', '1.5', 'abc', null, undefined]) {
        assert.strictEqual(parse_skip_count(bad), null, String(bad));
    }
});
