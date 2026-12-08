const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sort_file_info_array, get_saved_sorting_method } = require('../lib/sorting');
const p = require('../lib/path_utils');

const mk = (names, dir = '/nonexistent') => names.map((f) => ({ filename: f, filepath: dir + '/' + f }));
const names = (arr) => arr.map((x) => x.filename);

test('int groups', () => {
    assert.deepStrictEqual(
        names(sort_file_info_array(mk(['10.png', '2.png', 'a.png', '1_10.png', '1_2.png']), 'SORTING_METHOD_BY_INT_GROUPS')),
        ['a.png', '1_2.png', '1_10.png', '2.png', '10.png']);
});

test('first found int puts invalid last', () => {
    assert.deepStrictEqual(
        names(sort_file_info_array(mk(['10.png', '2.png', 'a.png', 'x3.png', '.5']), 'SORTING_METHOD_FIRST_FOUND_INT')),
        ['2.png', 'x3.png', '10.png', 'a.png', '.5']);
});

test('basename', () => {
    assert.deepStrictEqual(names(sort_file_info_array(mk(['b.png', 'a.png']), 'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME')), ['a.png', 'b.png']);
});

test('unknown / none / short arrays unchanged', () => {
    const arr = mk(['b', 'a']);
    assert.strictEqual(sort_file_info_array(arr, 'SORTING_METHOD_NONE'), arr);
    assert.strictEqual(sort_file_info_array(arr, 'bogus'), arr);
    assert.strictEqual(sort_file_info_array(arr, null), arr);
    const one = mk(['a']);
    assert.strictEqual(sort_file_info_array(one, 'SORTING_METHOD_BY_INT_GROUPS'), one);
});

test('mtime / ctime / pixiv group use real files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sort-'));
    const files = ['100_p1.png', '100_p0.png', '200_p0.png', 'misc.png'];
    const base = Date.now() / 1000;
    files.forEach((f, i) => {
        fs.writeFileSync(path.join(dir, f), 'x');
    });
    // gallery 200 older than 100
    fs.utimesSync(path.join(dir, '200_p0.png'), base - 1000, base - 1000);
    fs.utimesSync(path.join(dir, '100_p0.png'), base, base);
    fs.utimesSync(path.join(dir, '100_p1.png'), base - 500, base - 500);
    fs.utimesSync(path.join(dir, 'misc.png'), base - 2000, base - 2000);

    assert.deepStrictEqual(
        names(sort_file_info_array(mk(files, dir), 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME')),
        ['200_p0.png', '100_p0.png', '100_p1.png', 'misc.png']);
    assert.deepStrictEqual(
        names(sort_file_info_array(mk(files, dir), 'SORTING_METHOD_MODIFICATION_TIME')),
        ['misc.png', '200_p0.png', '100_p1.png', '100_p0.png']);
    assert.strictEqual(sort_file_info_array(mk(files, dir), 'SORTING_METHOD_CREATION_TIME').length, 4);
    fs.rmSync(dir, { recursive: true });
});

test('get_saved_sorting_method', () => {
    const saved = [{ location: '/a/b/', method: 'M' }, { location: 5, method: 'X' }];
    assert.strictEqual(get_saved_sorting_method({ input_path: '/a/b', default_sorting_method: 'D', saved_sorting_method_array: saved }), 'M');
    assert.strictEqual(get_saved_sorting_method({ input_path: '/c', default_sorting_method: 'D', saved_sorting_method_array: saved }), 'D');
    assert.strictEqual(get_saved_sorting_method({ input_path: '/c', default_sorting_method: 'D' }), 'D');
    assert.strictEqual(get_saved_sorting_method(null), undefined);
});

test('paths', () => {
    assert.strictEqual(p.to_platform_path('/a\\b//c/'), '/a/b/c');
    assert.strictEqual(p.to_internal_path('a\\b/c'), 'a/b/c');
    assert.strictEqual(p.to_web_friendly_path('/a/b c/é#.png'), 'file:///a/b%20c/%C3%A9%23.png');
    assert.strictEqual(p.is_regular_file(__filename), true);
    assert.strictEqual(p.is_regular_file(__dirname), false);
    assert.strictEqual(p.get_path_info('/nonexistent/x').error !== null, true);
});
