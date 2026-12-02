import './bootstrap.js';
import fs from 'fs/promises';
import path from 'path';

/**
 * 校验 config/contents/测试 的目录节点是否能在 output 中找到对应页面：
 *  - 结构类节点（text/chapter/appendix/credits/cover）→ output/{book,adventure}/<id>/ 里的章节
 *  - 图鉴类节点（bestiary/spell/item/...）→ output/<对应目录>/<id>/ 里的条目
 *  - leastname（占位符）不校验
 */

const DRAFT_DIR = path.join('config', 'contents', '测试');

const STRUCTURAL_TYPES = new Set(['text', 'chapter', 'appendix', 'credits', 'cover']);
const TYPE_DIRS: Record<string, string> = {
    bestiary: 'bestiary',
    spell: 'spell',
    item: 'item',
    class: 'class',
    race: 'race',
    background: 'background',
    feat: 'feat',
    vehicle: 'vehicle',
    object: 'object',
    cultsboon: 'boon',
    reward: 'reward',
    bastion: 'bastion',
    psionic: 'psionic',
};

const norm = (value: unknown): string =>
    String(value ?? '')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .replace(/[（(][^）)]*[）)]/g, '')
        .replace(/[\s\u3000]/g, '')
        .replace(/[，。、；：！？,.;:!?\-—_~·"'“”‘’*()\[\]【】《》<>]/g, '')
        .replace(/[A-Z]/g, (c) => c.toLowerCase());

const collectJson = async (dir: string): Promise<string[]> => {
    const result: string[] = [];
    let entries;
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return result;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) result.push(...(await collectJson(full)));
        else if (entry.isFile() && entry.name.endsWith('.json')) result.push(full);
    }
    return result;
};

const loadNameSet = async (dir: string): Promise<{ names: Set<string>; ids: Set<string>; files: number }> => {
    const names = new Set<string>();
    const ids = new Set<string>();
    let files = 0;
    for (const file of await collectJson(dir)) {
        try {
            const data = JSON.parse(await fs.readFile(file, 'utf-8'));
            files++;
            const displayName = data?.displayName || {};
            if (displayName.zh) names.add(norm(displayName.zh));
            if (displayName.en) names.add(norm(displayName.en));
            if (data?.textid) ids.add(String(data.textid).toLowerCase());
            if (data?.name) names.add(norm(data.name));
        } catch {
            // ignore
        }
    }
    return { names, ids, files };
};

const main = async (): Promise<void> => {
    const files = (await fs.readdir(DRAFT_DIR)).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
    const report: any = { books: [], totalChecked: 0, totalMissing: 0 };

    for (const file of files.sort()) {
        let data: any;
        try {
            data = JSON.parse(await fs.readFile(path.join(DRAFT_DIR, file), 'utf-8'));
        } catch {
            continue;
        }
        const id = String(data.id || '');
        const kindDir = (await fs.stat(path.join('output', 'book', id)).then(() => 'book').catch(() => null))
            || (await fs.stat(path.join('output', 'adventure', id)).then(() => 'adventure').catch(() => null));

        if (!kindDir) {
            report.books.push({ id, title: data.displayName?.zh || '', error: 'output 中没有该书（无章节文件）', checked: 0, missing: 0, samples: [] });
            continue;
        }

        const sectionSet = await loadNameSet(path.join('output', kindDir, id));
        const entitySets = new Map<string, Set<string>>();
        for (const type of Object.keys(TYPE_DIRS)) {
            const typeDir = path.join('output', TYPE_DIRS[type], id);
            const loaded = await loadNameSet(typeDir);
            if (loaded.files > 0) entitySets.set(type, loaded.names);
        }

        let checked = 0;
        let missing = 0;
        const samples: string[] = [];
        const walk = (items: any[]) => {
            for (const item of items || []) {
                const type = item?.ordinal?.type || 'text';
                if (type === 'leastname' || item?.alonepage === false) {
                    walk(item.headers);
                    continue;
                }
                const zh = item?.displayName?.zh || '';
                const en = item?.displayName?.en || '';
                const nameKey = norm(zh) || norm(en);
                checked++;
                let found = false;
                if (STRUCTURAL_TYPES.has(type)) {
                    found = sectionSet.names.has(nameKey) || (item.id && sectionSet.ids.has(String(item.id).toLowerCase()));
                } else if (entitySets.has(type)) {
                    found = entitySets.get(type)!.has(nameKey);
                } else {
                    found = sectionSet.names.has(nameKey);
                }
                if (!found) {
                    missing++;
                    if (samples.length < 20) samples.push(`${type}: ${zh || en}`);
                }
                walk(item.headers);
            }
        };
        walk(data.contents);

        report.totalChecked += checked;
        report.totalMissing += missing;
        report.books.push({
            id,
            title: data.displayName?.zh || '',
            kindDir,
            sections: sectionSet.files,
            entitySets: [...entitySets.keys()],
            checked,
            missing,
            samples,
        });
    }

    await fs.writeFile(path.join(DRAFT_DIR, '_校验报告.json'), JSON.stringify(report, null, 4) + '\n', 'utf-8');
    console.log(`[checkContents] 校验 ${report.books.length} 本，节点 ${report.totalChecked} 个，找不到对应页面 ${report.totalMissing} 个`);
    const worst = report.books.filter((b: any) => b.missing > 0).sort((a: any, b: any) => b.missing - a.missing);
    for (const book of worst.slice(0, 15)) {
        console.log(`  ${book.id}: ${book.missing}/${book.checked} 找不到（章节文件 ${book.sections}，图鉴 ${book.entitySets.join('/') || '无'}）`);
    }
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
