import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runClassExporter } from '../src/exporters/classExporter.ts';
import { sectionTextIdMap } from '../src/exporters/shared.ts';

test('主职业展开特性后按语言解析书籍章节索引', async () => {
    const cwd = process.cwd();
    const root = await mkdtemp(path.join(tmpdir(), 'class-book-'));
    try {
        process.chdir(root);
        for (const [lang, className, name, label] of [
            ['cn', '术士', '施法', '第七章'],
            ['en', 'Sorcerer', 'Spellcasting', 'chapter 7'],
        ]) {
            const dir = `input/5e-${lang}/data/class`;
            await mkdir(dir, { recursive: true });
            await writeFile(path.join(dir, 'index.json'), '{"sorcerer":"sorcerer.json"}');
            await writeFile(path.join(dir, 'fluff-index.json'), '{}');
            await writeFile(path.join(dir, 'sorcerer.json'), JSON.stringify({
                class: [{ name: className, ENG_name: 'Sorcerer', source: 'XPHB',
                    classFeatures: [`${name}|${className}|XPHB|1`] }],
                classFeature: [{ name, className, classSource: 'XPHB', source: 'XPHB',
                    level: 1, entries: [`{@book ${label}|XPHB|7}`] }],
                subclass: [{ name: className, ENG_name: 'Sorcerer', source: 'XPHB',
                    className: 'Sorcerer', classSource: 'XPHB', shortName: className }],
            }));
        }
        sectionTextIdMap.setPageTitle('XPHB', 7, '第七章：法术', 'Chapter 7: Spells');
        await runClassExporter();
        const data = JSON.parse(await readFile('output/class/sorcerer/XPHB/Sorcerer.json', 'utf8'));
        const sub = JSON.parse(await readFile('output/class/sorcerer/XPHB/Sorcerer (Subclass).json', 'utf8'));
        assert.equal(data.superiorfork?.fork ?? 0, 0);
        assert.equal(sub.superiorfork.fork, 1);
        assert.equal(sub.superiorfork.superior, data.id);
        assert.equal(data.zh.classFeatures[0].entries[0], '{@book 第七章|XPHB|第七章：法术}');
        assert.equal(data.en.classFeatures[0].entries[0], '{@book chapter 7|XPHB|Chapter 7: Spells}');
    } finally {
        process.chdir(cwd);
        await rm(root, { recursive: true, force: true });
    }
});
