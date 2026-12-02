import './bootstrap.js';
import fs from 'fs/promises';
import path from 'path';

/**
 * 对 config/contents/测试 下的初稿做精修：
 *  1. 补录：5etools 目录里有、不全书目录里没有的节点，补进初稿（Credits 页面除外）；
 *  2. 类型修正：能从图鉴数据对上的节点，ordinal.type 从 text 改成对应图鉴类型；
 *  3. 其余（名称、id、alonepage、层级）尽量沿用初稿。
 */

const DRAFT_DIR = path.join('config', 'contents', '测试');
const OUTPUT_CONTENTS = path.join('output', 'contents');

const TYPE_DIRS: Array<[string, string]> = [
    ['bestiary', 'bestiary'],
    ['spell', 'spell'],
    ['item', 'item'],
    ['class', 'class'],
    ['race', 'race'],
    ['background', 'background'],
    ['feat', 'feat'],
    ['vehicle', 'vehicle'],
    ['object', 'object'],
    ['boon', 'cultsboon'],
    ['reward', 'reward'],
    ['bastion', 'bastion'],
    ['psionic', 'psionic'],
];

const VALID_TYPES = new Set([
    'text', 'chapter', 'appendix', 'credits', 'cover', 'leastname',
    'bestiary', 'class', 'race', 'background', 'feat', 'item', 'spell',
    'reward', 'cultsboon', 'object', 'vehicle', 'bastion', 'psionic',
]);

const norm = (value: unknown): string =>
    String(value ?? '')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .replace(/[（(][^）)]*[）)]/g, '')
        .replace(/[\s\u3000]/g, '')
        .replace(/[，。、；：！？,.;:!?\-—_~·"'“”‘’*()\[\]【】《》<>]/g, '')
        .replace(/[A-Z]/g, (c) => c.toLowerCase());

const stripChapterPrefix = (value: string): string =>
    String(value ?? '')
        .replace(/^第\s*[〇零一二三四五六七八九十百千0-9]+\s*[章節节]\s*[：:]\s*/, '')
        .replace(/^附录\s*[A-Za-z]\s*[：:]\s*/, '')
        .replace(/^Appendix\s+[A-Za-z][:.：]?\s*/i, '')
        .replace(/^Chapter\s+\d+[.:：]?\s*/i, '')
        .trim();

const sameNode = (a: any, b: any): boolean => {
    const aZh = norm(stripChapterPrefix(a?.displayName?.zh || ''));
    const aEn = norm(a?.displayName?.en || '');
    const bZh = norm(stripChapterPrefix(b?.displayName?.zh || ''));
    const bEn = norm(b?.displayName?.en || '');
    if (aZh && bZh && aZh === bZh) return true;
    if (aEn && bEn && aEn === bEn) return true;
    return false;
};

const buildTypeIndex = async (): Promise<Map<string, string>> => {
    const index = new Map<string, string>();
    for (const [dir, schemaType] of TYPE_DIRS) {
        const dirPath = path.join('output', dir);
        let sources;
        try {
            sources = await fs.readdir(dirPath, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const sourceEntry of sources) {
            if (!sourceEntry.isDirectory()) continue;
            const source = sourceEntry.name;
            const sourcePath = path.join(dirPath, source);
            let files: string[];
            try {
                files = await fs.readdir(sourcePath);
            } catch {
                continue;
            }
            for (const file of files) {
                if (!file.endsWith('.json')) continue;
                try {
                    const data = JSON.parse(await fs.readFile(path.join(sourcePath, file), 'utf-8'));
                    const displayName = data?.displayName || {};
                    for (const name of [displayName.zh, displayName.en]) {
                        if (!name) continue;
                        const key = `${source.toLowerCase()}|${norm(name)}`;
                        if (!index.has(key)) index.set(key, schemaType);
                    }
                } catch {
                    // ignore
                }
            }
        }
    }
    return index;
};

const mapType = (refType: string): string => {
    const t = (refType || 'text').toLowerCase();
    if (VALID_TYPES.has(t)) return t;
    if (t === 'part' || t === 'section' || t === 'episode' || t === 'level') return 'text';
    return 'text';
};

const buildNodeFromRef = (ref: any, depth: number, stats: { added: number }): any => {
    const node = {
        displayName: {
            zh: ref?.displayName?.zh || '',
            en: ref?.displayName?.en || '',
        },
        ordinal: {
            type: mapType(ref?.ordinal?.type),
            identifier: ref?.ordinal?.identifier ?? 0,
        },
        source: '',
        headers: [] as any[],
        alonepage: true,
        id: ref?.id || '',
    };
    stats.added++;
    if (depth < 5) {
        node.headers = (ref?.headers || [])
            .filter((child: any) => (child?.ordinal?.type || '') !== 'credits')
            .map((child: any) => buildNodeFromRef(child, depth + 1, stats));
    }
    return node;
};

/** 把 5etools 目录里缺失的节点补进 draft（按 5etools 顺序，Credits 跳过） */
interface OutputIndex {
    sectionNames: Set<string>;
    sectionIds: Set<string>;
    entityNames: Map<string, Set<string>>;
}

const loadOutputIndex = async (bookId: string): Promise<OutputIndex> => {
    const sectionNames = new Set<string>();
    const sectionIds = new Set<string>();
    const entityNames = new Map<string, Set<string>>();
    for (const kind of ['book', 'adventure']) {
        const dir = path.join('output', kind, bookId);
        let files: string[];
        try {
            files = await fs.readdir(dir);
        } catch {
            continue;
        }
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            try {
                const data = JSON.parse(await fs.readFile(path.join(dir, file), 'utf-8'));
                const dn = data?.displayName || {};
                if (dn.zh) sectionNames.add(norm(dn.zh));
                if (dn.en) sectionNames.add(norm(dn.en));
                if (data?.textid) sectionIds.add(String(data.textid).toLowerCase());
            } catch {
                // ignore
            }
        }
        break;
    }
    for (const [dir] of TYPE_DIRS) {
        const target = path.join('output', dir, bookId);
        let files: string[];
        try {
            files = await fs.readdir(target);
        } catch {
            continue;
        }
        const set = new Set<string>();
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            try {
                const data = JSON.parse(await fs.readFile(path.join(target, file), 'utf-8'));
                const dn = data?.displayName || {};
                if (dn.zh) set.add(norm(dn.zh));
                if (dn.en) set.add(norm(dn.en));
            } catch {
                // ignore
            }
        }
        if (set.size > 0) entityNames.set(dir, set);
    }
    return { sectionNames, sectionIds, entityNames };
};

const existsInOutput = (node: any, index: OutputIndex): boolean => {
    const type = mapType(node?.ordinal?.type || 'text');
    const names = [norm(node?.displayName?.zh || ''), norm(node?.displayName?.en || '')].filter(Boolean);
    if (['text', 'chapter', 'appendix', 'credits', 'cover'].includes(type)) {
        return names.some((name) => index.sectionNames.has(name)) || (node?.id && index.sectionIds.has(String(node.id).toLowerCase()));
    }
    const dir = TYPE_DIRS.find(([d]) => d === type)?.[0] || type;
    const set = index.entityNames.get(dir);
    return Boolean(set && names.some((name) => set.has(name)));
};

const anyDescendantExists = (node: any, index: OutputIndex): boolean =>
    (node?.headers || []).some((child: any) => existsInOutput(child, index) || anyDescendantExists(child, index));

const collectNames = (items: any[], set: Set<string> = new Set<string>()): Set<string> => {
    for (const item of items || []) {
        for (const name of [item?.displayName?.zh, item?.displayName?.en]) {
            const n = norm(name || '');
            if (n) set.add(n);
        }
        collectNames(item?.headers || [], set);
    }
    return set;
};

const mergeMissing = (draftItems: any[], refItems: any[], depth: number, stats: { added: number }, knownNames: Set<string>, index: OutputIndex): any[] => {
    const draft = draftItems || [];
    const ref = (refItems || []).filter((item: any) => (item?.ordinal?.type || '') !== 'credits');
    const used = new Set<number>();
    const result: any[] = [];

    for (const refItem of ref) {
        const foundIndex = draft.findIndex((item, i) => !used.has(i) && sameNode(item, refItem));
        if (foundIndex >= 0) {
            used.add(foundIndex);
            const item = draft[foundIndex];
            if (!item.displayName) item.displayName = { zh: '', en: '' };
            if (!item.displayName.zh && refItem.displayName?.zh) item.displayName.zh = refItem.displayName.zh;
            if (!item.displayName.en && refItem.displayName?.en) item.displayName.en = refItem.displayName.en;
            item.headers = mergeMissing(item.headers || [], refItem.headers || [], depth + 1, stats, knownNames, index);
            result.push(item);
        } else {
            const refName = norm(refItem?.displayName?.zh || refItem?.displayName?.en || '');
            if (refName && knownNames.has(refName)) continue;
            if (!existsInOutput(refItem, index) && !anyDescendantExists(refItem, index)) continue;
            const added = buildNodeFromRef(refItem, depth, stats);
            if (!existsInOutput(refItem, index)) {
                added.ordinal.type = 'leastname';
                added.alonepage = true;
            }
            collectNames([added], knownNames);
            result.push(added);
        }
    }
    draft.forEach((item, i) => {
        if (!used.has(i)) result.push(item);
    });

    // 去掉同一父节点下「同名同类型」的重复节点（保留第一个）
    const seen = new Set<string>();
    return result.filter((item) => {
        const name = norm(item?.displayName?.zh || item?.displayName?.en || '');
        const key = `${name}|${item?.ordinal?.type || ''}`;
        if (!name) return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

const main = async (): Promise<void> => {
    const typeIndex = await buildTypeIndex();
    console.log(`[refineContents] 图鉴名称索引 ${typeIndex.size} 条`);

    const files = (await fs.readdir(DRAFT_DIR)).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
    const report: any = { books: [], totalAdded: 0, totalTypeFixed: 0 };

    for (const file of files.sort()) {
        const filePath = path.join(DRAFT_DIR, file);
        let data: any;
        try {
            data = JSON.parse(await fs.readFile(filePath, 'utf-8'));
        } catch {
            continue;
        }

        // 读取 5etools 参考目录
        let refData: any = null;
        for (const kind of ['book', 'adventure']) {
            try {
                refData = JSON.parse(await fs.readFile(path.join(OUTPUT_CONTENTS, kind, `${data.id}.json`), 'utf-8'));
                break;
            } catch {
                // continue
            }
        }

        const addStats = { added: 0 };
        if (refData && Array.isArray(refData.contents)) {
            const knownNames = collectNames(data.contents || []);
            const outputIndex = await loadOutputIndex(String(data.id || ''));
            data.contents = mergeMissing(data.contents || [], refData.contents, 1, addStats, knownNames, outputIndex);
        }

        // 类型修正
        let typeFixed = 0;
        const id = String(data.id || '').toLowerCase();
        const samples: string[] = [];
        const walkNode = (items: any[]) => {
            for (const item of items || []) {
                const ordinal = item.ordinal || (item.ordinal = { type: 'text', identifier: 0 });
                const zh = item.displayName?.zh || '';
                const en = item.displayName?.en || '';
                if ((ordinal.type || 'text') === 'text') {
                    const hit = typeIndex.get(`${id}|${norm(zh)}`) || typeIndex.get(`${id}|${norm(en)}`);
                    if (hit && hit !== 'text') {
                        ordinal.type = hit;
                        typeFixed++;
                        if (samples.length < 8) samples.push(`${zh || en}→${hit}`);
                    }
                }
                walkNode(item.headers);
            }
        };
        walkNode(data.contents);

        if (addStats.added > 0 || typeFixed > 0) {
            await fs.writeFile(filePath, JSON.stringify(data, null, 4) + '\n', 'utf-8');
        }
        report.totalAdded += addStats.added;
        report.totalTypeFixed += typeFixed;
        if (addStats.added > 0 || typeFixed > 0) {
            report.books.push({ id: data.id, title: data.displayName?.zh || '', added: addStats.added, typeFixed, samples });
        }
    }

    await fs.writeFile(path.join(DRAFT_DIR, '_精修记录.json'), JSON.stringify(report, null, 4) + '\n', 'utf-8');
    console.log(
        `[refineContents] 完成：补录 ${report.totalAdded} 个节点，类型修正 ${report.totalTypeFixed} 个，涉及 ${report.books.length} 本`
    );
    for (const book of report.books.sort((a: any, b: any) => b.added - a.added).slice(0, 15)) {
        console.log(`  ${book.id}: +${book.added} 补录, ${book.typeFixed} 类型修正`);
    }
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
