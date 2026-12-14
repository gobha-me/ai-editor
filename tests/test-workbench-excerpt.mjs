import assert from 'node:assert/strict';
import {test} from 'node:test';
import {findBlock, sliceLines} from '../js/workbench-excerpt.js';

const blockCases = [
    ['JavaScript function with nested braces, strings and line comments', 'foo', [
        'const before = true;',
        'function foo() {',
        '    const close = "}";',
        "    if (close) { return '{'; }",
        '    // } }',
        '}',
        'const after = true;',
    ], {start: 2, end: 6}],
    ['JavaScript async function', 'foo', [
        'async function foo() {',
        '    await run();',
        '}',
    ], {start: 1, end: 3}],
    ['JavaScript arrow function', 'foo', [
        'const foo = (a) => {',
        '    return {value: a};',
        '};',
    ], {start: 1, end: 3}],
    ['JavaScript assigned async function', 'foo', [
        'const foo = async function() {',
        '    return await run();',
        '};',
    ], {start: 1, end: 3}],
    ['JavaScript class', 'Foo', [
        'class Foo {',
        '    bar() { return {value: 1}; }',
        '}',
        'class Other {}',
    ], {start: 1, end: 3}],
    ['Python def with a multiline signature and trailing blank lines', 'foo', [
        'def foo(',
        '    value: int,',
        ') -> int:',
        '    if value:',
        '        return value',
        '',
        '    return 0',
        '    ',
        '',
        'next_value = 1',
    ], {start: 1, end: 7}],
    ['Python async def nested in a class', 'foo', [
        'class Worker:',
        '    async def foo(self):',
        '        await run()',
        '',
        '    def bar(self):',
        '        pass',
    ], {start: 2, end: 3}],
    ['Python class with trailing blank lines at EOF', 'Foo', [
        'class Foo(Base):',
        '    def bar(self):',
        '        return 1',
        '',
        '',
    ], {start: 1, end: 3}],
    ['Go function with a return type', 'Foo', [
        'func Foo(x int) error {',
        '    if x == 0 { return nil }',
        '    return check(x)',
        '}',
        'func Other() {}',
    ], {start: 1, end: 4}],
    ['Java method with a modifier and return type', 'foo', [
        'class Example {',
        '    public int foo(int a) {',
        '        if (a < 0) { return 0; }',
        '        return a;',
        '    }',
        '}',
    ], {start: 2, end: 5}],
    ['SQL CREATE TABLE with a quoted semicolon and a line comment', 'foo', [
        'CREATE TABLE foo (',
        "    label text DEFAULT 'it''s;',",
        '    id int',
        ') -- ; is part of the comment',
        ';',
        'SELECT 1;',
    ], {start: 1, end: 5}],
    ['SQL terminator inside parentheses is ignored', 'foo', [
        'CREATE TABLE foo (',
        '    id int;',
        ');',
        'SELECT 1;',
    ], {start: 1, end: 3}],
    ['SQL CREATE OR REPLACE VIEW matches case-insensitively', 'foo', [
        'SELECT 1;',
        'create OR replace VIEW fOo AS',
        '    SELECT 2;',
        'SELECT 3;',
    ], {start: 2, end: 3}],
    ['SQL CREATE TEMP TABLE IF NOT EXISTS with a schema and quoted name', 'name', [
        'CREATE TEMP TABLE IF NOT EXISTS schema."name" (',
        '    id int',
        ');',
        'SELECT 1;',
    ], {start: 1, end: 3}],
    ['SQL without a terminator extends to EOF', 'foo', [
        'SELECT 1;',
        'CREATE VIEW foo AS',
        "    SELECT ';' -- ;",
        '',
    ], {start: 2, end: 4}],
];

for (const [description, name, lines, expected] of blockCases) {
    test(`findBlock locates ${description}`, () => {
        assert.deepEqual(findBlock(lines.join('\n'), name), expected);
    });
}

test('findBlock skips declarations whose name only starts with the target', () => {
    assert.deepEqual(findBlock('function foobar() {}\nfunction foo() {}', 'foo'), {start: 2, end: 2});
    assert.equal(findBlock('const foobar = (a) => { return a; };', 'foo'), null);
    assert.equal(findBlock('class Foobar {}', 'Foo'), null);
    assert.equal(findBlock('def foobar():\n    pass', 'foo'), null);
    assert.equal(findBlock('CREATE TABLE foobar (id int);', 'foo'), null);
});

test('findBlock returns null for missing names and odd inputs', () => {
    for (const [source, name] of [
        ['function foo() {}', 'missing'],
        ['function foo() {}', ''],
        ['function foo() {}', '  '],
        ['function foo() {}', '[('],
        ['function foo() {}', Symbol('foo')],
        ['', 'foo'],
        [null, 'foo'],
        [{}, 'foo'],
        [42, 'foo'],
        ['function foo() {', 'foo'],
    ]) {
        assert.equal(findBlock(source, name), null);
    }
});

test('sliceLines selects a 1-based inclusive range and joins lines with newlines', () => {
    const source = 'first\r\nsecond\r\n\r\nfourth';
    assert.equal(sliceLines(source, 2, 4), 'second\n\nfourth');
    assert.equal(sliceLines(source, 1, 1), 'first');
});

test('sliceLines throws for invalid bounds', () => {
    for (const [start, end] of [[1.5, 2], [1, 2.5], ['1', 2], [1, '2'], [0, 1], [2, 1], [1, 4]]) {
        assert.throws(() => sliceLines('first\nsecond\nthird', start, end), `range ${JSON.stringify([start, end])}`);
    }
});
