import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fingerprint } from '../src/buildCache.ts';
import { normalizeEntityJson } from '../src/placeholderTags.ts';
import { beginPages, writePage, finishPages, isCurrentContent } from '../src/pageOutput.ts';

test('实体占位符在写入前转换一次，保留已有标签和键名', () => {
    const raw = JSON.stringify({ summonClassLevel: ['{@damage 1d8 + 3 + summonSpellLevel}', '{@summonClassLevel}'] });
    const result = normalizeEntityJson(raw);
    assert.deepEqual(JSON.parse(result), { summonClassLevel: ['{@damage 1d8 + 3} + {@summonSpellLevel}', '{@summonClassLevel}'] });
    assert.equal(normalizeEntityJson(result), result);
});

test('页面复用原文件，更新正文，剔除重定向和旧页面', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'wiki-pages-'));
    const cwd = process.cwd();
    try {
        process.chdir(root);
        await mkdir('output_page/分类', { recursive: true });
        const same = 'output_page/分类/保留.wiki';
        const old = 'output_page/分类/过期.wiki';
        const changed = 'output_page/分类/更新.wiki';
        for (const file of [same, old, changed]) await writeFile(file, '正文');
        await utimes(same, 100, 100);
        await beginPages();
        await writePage(same, '正文');
        await writePage(changed, '#重定向 [[保留]]');
        assert.ok(isCurrentContent(same));
        assert.ok(!isCurrentContent(old));
        assert.ok(!isCurrentContent(changed));
        await finishPages();
        assert.equal((await stat(same)).mtimeMs, 100000);
        assert.equal(await readFile(changed, 'utf8'), '#重定向 [[保留]]');
        await assert.rejects(stat(old), { code: 'ENOENT' });
    } finally {
        process.chdir(cwd);
        await rm(root, { recursive: true, force: true });
    }
});

test('输出指纹忽略另外一步生成的文件，并识别变更和删除', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'wiki-cache-'));
    try {
        const file = path.join(root, '条目.json');
        const skip = path.join(root, '映射.json');
        const digest = () => fingerprint([root], [skip]);
        await writeFile(file, 'a');
        const before = await digest();
        await writeFile(skip, 'map');
        assert.equal(await digest(), before);
        await writeFile(file, 'ab');
        assert.notEqual(await digest(), before);
        await rm(file);
        assert.notEqual(await digest(), before);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
