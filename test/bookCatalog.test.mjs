import assert from 'node:assert/strict';
import test from 'node:test';
import { bookDirectory, paginateBook } from '../src/bookCatalog.ts';
import { creatureTypes } from '../src/catalogIndex.ts';

const cards = (tag, n) => Array.from({ length: n }, (_, i) => ({
    type: 'statblock', tag, source: 'TEST', name: (i % 2 ? 'Arrow' : 'Bolt') + i,
}));
const chapter = entries => ({ type: 'section', id: '001', name: 'Catalog', entries });
const label = en => ({ en, zh: en });
const byName = (_, source, name) => ({ primary: label(name[0] === 'A' ? 'Level 1' : 'Level 2') });

test('按实际词条计数，30 条不拆，31 条拆分并保留引言', async () => {
    for (const count of [30, 31]) {
        const original = cards('spell', count);
        const book = [chapter(['intro', ...original])];
        await paginateBook(book, 'TEST', false, byName);
        const [intro, ...rest] = book[0].entries;
        assert.equal(intro, 'intro');
        if (count === 30) assert.deepEqual(rest, original);
        else {
            assert.deepEqual(rest.map(v => v.name), ['Level 1', 'Level 2']);
            assert.deepEqual(new Set(rest.flatMap(v => v.entries)), new Set(original));
        }
    }
});

test('原书已有并列分组时保留原结构，新增的非怪物类别也不再细分', async () => {
    const split = [chapter(['Weapons', 'Armor'].map(name => ({ id: name, type: 'entries', name, entries: cards('item', 33) })))];
    const old = structuredClone(split);
    await paginateBook(split, 'TEST', false, byName);
    assert.deepEqual(split, old);
    const flat = [chapter(cards('item', 70))];
    await paginateBook(flat, 'TEST', false, () => ({ primary: label('Wand'), tags: [label('Magic')] }));
    assert.equal(flat[0].entries[0].entries.length, 70);
});

test('普通词条优先使用主要类别，缺少类别时按英文首字母，中英文页面 ID 一致', async () => {
    const book = [chapter(cards('feat', 31))];
    const cn = structuredClone(book);
    for (const v of cn[0].entries) { v.ENG_name = v.name; v.name = '译名'; }
    const classified = structuredClone(book);
    await paginateBook(classified, 'TEST', false, byName);
    assert.deepEqual(classified[0].entries.map(v => v.name), ['Level 1', 'Level 2']);
    await paginateBook(book, 'TEST', false, () => ({}));
    await paginateBook(cn, 'TEST', true, () => ({}));
    assert.deepEqual(book[0].entries.map(v => v.name), ['A', 'B']);
    assert.deepEqual(book[0].entries.map(v => v.id), cn[0].entries.map(v => v.id));
    const toc = bookDirectory(book, cn, {}, {});
    assert.ok(toc[0].headers.every(group => group.headers.length === 0));
});

test('怪物先按生物类型，再按每个不同标签分组，无标签的保留在类型页', async () => {
    const book = [chapter(cards('creature', 31))];
    await paginateBook(book, 'TEST', false, (_, source, name) => ({
        primary: label('Beast'), tags: name.endsWith('0') ? [label('Dinosaur'), label('Dinosaur'), label('Giant')] : [],
    }));
    const group = book[0].entries[0];
    assert.equal(group.name, 'Beast');
    assert.equal(group.entries.filter(x => x.tag).length, 27);
    assert.deepEqual(group.entries.filter(x => x.id).map(v => [v.name, v.entries.length]), [['Dinosaur', 4], ['Giant', 4]]);
});

test('怪物可以同时属于多个可选生物类别（choose），并正常解析各类 type 形态', async () => {
    assert.deepEqual(creatureTypes({ type: 'beast' }), ['beast']);
    assert.deepEqual(creatureTypes({ type: { type: 'humanoid', tags: ['any race'] } }), ['humanoid']);
    assert.deepEqual(creatureTypes({ type: { choose: ['beast', 'humanoid'] } }), ['beast', 'humanoid']);
    assert.deepEqual(creatureTypes({}), []);

    const book = [chapter(cards('creature', 31))];
    await paginateBook(book, 'TEST', false, (_, source, name) => {
        const beast = label('Beast');
        const humanoid = label('Humanoid');
        return name.endsWith('0')
            ? { primary: beast, primaries: [beast, humanoid], tags: [label('Shapechanger')] }
            : { primary: beast, primaries: [beast] };
    });
    const beastGroup = book[0].entries.find(v => v.name === 'Beast');
    const humanoidGroup = book[0].entries.find(v => v.name === 'Humanoid');
    assert.equal(beastGroup.entries.find(v => v.name === 'Shapechanger').entries.length, 4);
    assert.equal(humanoidGroup.entries.find(v => v.name === 'Shapechanger').entries.length, 4);
    assert.equal(beastGroup.entries.filter(v => v.tag).length, 27);
    assert.equal(humanoidGroup.entries.filter(v => v.tag).length, 0);
});

test('上级已用并列小节分好的类别，在更深层也不会再次拆分', async () => {
    const deep = { id: 'deep-feats', type: 'entries', name: 'Deep Feats', entries: cards('feat', 31) };
    const deepSpells = { id: 'deep-spells', type: 'entries', name: 'Deep Spells', entries: cards('spell', 31) };
    const book = [chapter([
        { type: 'entries', name: 'Group A', entries: [cards('feat', 1)[0], deep, deepSpells] },
        { type: 'entries', name: 'Group B', entries: cards('feat', 2) },
    ])];
    await paginateBook(book, 'TEST', false, () => ({ primary: label('Level 1') }));
    assert.deepEqual(deep.entries, cards('feat', 31));
    assert.deepEqual(deepSpells.entries.map(v => v.name), ['Level 1']);
});

test('字母索引合计超过 30 才重排，保留三栏索引，目录与详情共用 ID', async () => {
    for (const count of [30, 31]) {
        const index = { id: '74a', type: 'section', name: 'Spell Descriptions', entries: [{ type: 'list', columns: 3 }] };
        const all = cards('spell', count);
        const book = [chapter([index, ...['A', 'B'].map(name => ({
            id: name, type: 'entries', name, entries: all.filter(v => v.name.startsWith(name)),
        }))])];
        await paginateBook(book, 'TEST', false, byName);
        const [first, ...groups] = book[0].entries;
        assert.equal(first, index);
        assert.deepEqual(groups.map(x => x.name), count === 30 ? ['A', 'B'] : ['Level 1', 'Level 2']);
        if (count === 31) {
            const toc = bookDirectory(book, book, {}, {})[0].headers;
            assert.deepEqual(toc.map(x => x.id), groups.map(x => x.id));
            assert.deepEqual(toc.map(x => x.headers.length), [0, 0]);
        }
    }
});

test('怪物族按数据块计数，族介绍保留在对应标签详情页', async () => {
    const family = { type: 'section', name: 'Family', id: 'family', entries: ['intro', ...cards('creature', 31)] };
    const book = [chapter([family])];
    await paginateBook(book, 'TEST', false, (_, source, name) => ({ primary: label('Dragon'), tags: [label(name[0])] }));
    const groups = book[0].entries[0].entries;
    assert.deepEqual(groups.map(g => g.name), ['A', 'B']);
    for (const g of groups) {
        const [intro, ...members] = g.entries[0].entries;
        assert.equal(intro, 'intro');
        assert.ok(members.every(v => v.name.startsWith(g.name)));
    }
    const toc = bookDirectory(book, book, {}, {})[0].headers[0];
    assert.equal(toc.headers.flatMap(g => g.headers).length, 0);
});

test('原目录仅列明部分法术时，保留完整链接并且不影响正文', async () => {
    const book = [chapter(cards('spell', 31))];
    const zh = structuredClone(book);
    for (const v of zh[0].entries) { v.ENG_name = v.name; v.name = '译名' + v.name; }
    await paginateBook(book, 'TEST', false, byName);
    await paginateBook(zh, 'TEST', true, byName);
    const meta = { contents: [{ headers: [{ header: 'Arrow1', statblock: true }, 'Bolt0'] }] };
    const groups = bookDirectory(book, zh, meta, {})[0].headers;
    assert.deepEqual(groups.flatMap(g => g.headers.map(v => v.source)), ['法术/TEST/译名Arrow1']);
    assert.equal(zh[0].entries.flatMap(g => g.entries).length, 31);
});

test('原书嵌套目录中未写来源的怪物使用书籍来源', () => {
    const book = [chapter([{ type: 'statblock', name: 'Wolf', tag: 'creature' }])];
    const meta = { source: 'MM', contents: [{ headers: [{ header: 'Animals', headers: [{ header: 'Wolf', statblock: true }] }] }] };
    assert.equal(bookDirectory(book, [], meta, {})[0].headers[0].source, '怪物/MM/Wolf');
});
