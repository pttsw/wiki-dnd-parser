import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WikiPageGenerator } from '../src/wikiPageGenerator.ts';

test('换皮职业保留设定译名，同英文名可用原译名访问，别名不覆盖子职业', async () => {
    const outputRoot = await mkdtemp(path.join(tmpdir(), 'wiki-reskin-'));
    const options = { outputRoot, books: { en: { book: [{ id: 'WoW', name: 'Warcraft' }] },
        zh: { book: [{ id: 'WoW', name: '魔兽世界' }] } } };
    for (const key of 'spells baseItems items magicVariants bestiary classes races feats backgrounds hazards traps bastions boons charoptions conditions actions diseases languages decks deities objects optionalfeatures rewards variantrules vehicles'.split(' ')) {
        options[key] = new Map();
    }
    function add(en, zh, source, extra = {}) {
        const id = en + '|' + source;
        options.classes.set(id, { id, displayName: { en, zh }, mainSource: { source }, Rules2024: true, ...extra });
    }
    add('Warlock', '魔契师', 'XPHB');
    add('Warlock', '术士', 'WoW', { reskinOf: 'Warlock|XPHB', zh: { name: '旧译名' } });
    add('Sorcerer', '术士', 'XPHB');
    add('Evoker', '唤魔师', 'WoW', { reskinOf: 'Sorcerer|XPHB' });
    add('Rogue', '游荡者', 'XPHB');
    add('Rogue', '潜行者', 'WoW', { reskinOf: 'Rogue|XPHB' });
    add('Wanderer', '游荡者', 'WoW', { superiorfork: { fork: 1, superior: 'Rogue|WoW' } });
    for (const [en, zh] of [['Hunter', '猎人'], ['Demon Hunter', '恶魔猎手']]) {
        add(en, zh, 'WoW', { reskinOf: 'Ranger|XPHB' });
        const id = en + '|WoW';
        options.classes.set(id + '#' + id, { id, displayName: { en, zh }, mainSource: { source: 'WoW' },
            superiorfork: { fork: 1, superior: id } });
    }
    add('Beast Master', '驯兽师', 'WoW', { superiorfork: { fork: 1, superior: 'Hunter|WoW' } });
    const page = (folder, name) => readFile(path.join(outputRoot, '职业', folder, name + '.wiki'), 'utf8');
    try {
        const result = await new WikiPageGenerator(options).generateAll();
        assert.equal(result.pageConflicts, 0);
        for (const zh of ['猎人', '恶魔猎手']) {
            assert.equal(await page('WoW', zh), '#重定向 [[职业/魔兽世界/' + zh + ']]\n');
            assert.equal(await page('魔兽世界', zh), '{{职业卡|' + zh + '|WoW|zh}}\n');
        }
        assert.equal(await page('WoW', '驯兽师'), '#重定向 [[职业/魔兽世界/猎人#驯兽师]]\n');
        assert.equal(await page('魔兽世界', '术士'), '{{职业卡|术士|WoW|zh}}\n');
        await assert.rejects(page('魔兽世界', '旧译名'), { code: 'ENOENT' });
        for (const folder of ['WoW', '魔兽世界']) {
            assert.equal(await page(folder, '魔契师'), '#重定向 [[职业/魔兽世界/术士]]\n');
            assert.equal(await page(folder, '游荡者'), '#重定向 [[职业/魔兽世界/潜行者#游荡者]]\n');
        }
        assert.equal(await page('WoW', '术士'), '#重定向 [[职业/魔兽世界/术士]]\n');
    } finally {
        await rm(outputRoot, { recursive: true, force: true });
    }
});
