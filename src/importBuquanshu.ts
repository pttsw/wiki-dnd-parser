import './bootstrap.js';
import fs from 'fs/promises';
import path from 'path';

/**
 * 以「不全书」目录（D:\DND5e_chm\不全书.wcp）为蓝本，生成 config/contents/测试/<id>.json 初稿。
 *
 * 规则：
 *  - 页面名优先用 5etools 的中文名（书名/章节名都优先 5et 汉化），匹配不到才退回不全书标题；
 *  - 章节 id / ordinal 优先取 5etools 目录里的值；
 *  - 不全书里没有链接、只用来收纳的节点，ordinal.type 记为 leastname（占位符）；
 *  - alonepage：某节点的直接下级页面正文合计 ≤ 100 行 → 下级并入该页面（alonepage=false）；
 *    超过 100 行 → 该节点与下级各自独立成页（alonepage=true）；
 *  - 输出只写到 config/contents/测试，不覆盖已人工编辑的 config/contents 正式文件。
 */

const CHM_ROOT = 'D:\\DND5e_chm';
const WCP_PATH = path.join(CHM_ROOT, '不全书.wcp');
const ABBR_PATH = path.join(CHM_ROOT, '速查', '资源简写.htm');
const OUT_DIR = path.join('config', 'contents', '测试');
const MERGE_LINE_LIMIT = 100;

/** 不全书书名 → 5etools 出版物 id 的人工别名（名称差异较大、自动匹配不到的） */
const BOOK_ALIASES: Record<string, string> = {
    '阿斯代伦的饥渴之书': 'ABH',
    '耐瑟瑞尔之陨': 'NF',
    '新贤者谏言（SAE）': 'XSAC',
    '新贤者谏言(sae)': 'XSAC',
    '谦卑林': 'HumblewoodCampaignSetting',
    '狮鹫的珍宝鞍包Ⅱ': 'GriffonsSaddlebag2',
    '深水城龙金之劫': 'WDH',
    'cr溟渊的呼唤': 'CRCotN',
    '萨利西斯之光': 'LoX',
    '炼狱机器重建': 'IMR',
    '黄金宝库之钥': 'KftGV',
    '坠入索吉坎的失落洞穴': 'DitLCoT',
    '惊奇一发节日包': 'OneShotWonders10Forest',
    '惊奇一发': 'OneShotWonders10Forest',
    '瓦尔达的秘密尖塔': 'ValdaGunslinger',
    '邪狱使': 'IllriggerRevised',
    '拳斗士': 'Pugilist2024',
};

const VALID_TYPES = new Set([
    'text', 'chapter', 'appendix', 'credits', 'cover', 'leastname',
    'bestiary', 'class', 'race', 'background', 'feat', 'item', 'spell',
    'reward', 'cultsboon', 'object', 'vehicle', 'bastion', 'psionic',
]);

interface WcpNode {
    index: number;
    title: string;
    url: string;
    level: number;
    status: string;
}

interface Section5e {
    zh: string;
    en: string;
    id: string;
    type: string;
    identifier: any;
    depth: number;
}

interface Book5e {
    kind: 'book' | 'adventure';
    id: string;
    zh: string;
    en: string;
    meta: any;
    sections: Section5e[];
}

interface TreeNode {
    node: WcpNode;
    depth: number;
    zh: string;
    en: string;
    id: string;
    type: string;
    identifier: any;
    lines: number;
    alonepage: boolean;
    children: TreeNode[];
}

const stripTags = (html: string): string =>
    html
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .trim();

const norm = (value: unknown): string =>
    String(value ?? '')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .replace(/[（(][^）)]*[）)]/g, (m) => m.replace(/\s+/g, ''))
        .replace(/[\s\u3000]/g, '')
        .replace(/[，。、；：！？,.;:!?\-—_~·"'“”‘’*()\[\]【】《》<>]/g, '')
        .replace(/[A-Z]/g, (c) => c.toLowerCase());

const stripAnnotations = (value: string): string =>
    String(value ?? '')
        .replace(/[（(][^）)]*[）)]/g, '')
        .replace(/[*※]/g, '')
        .replace(/（旧版）/g, '')
        .replace(/\(旧版\)/g, '')
        .trim();

const stripChapterPrefix = (value: string): string =>
    String(value ?? '')
        .replace(/^第\s*[〇零一二三四五六七八九十百千0-9]+\s*[章節节]\s*[：:]\s*/, '')
        .replace(/^第\s*[〇零一二三四五六七八九十百千0-9]+\s*[章節节]\s+/, '')
        .replace(/^附录\s*[A-Za-z]\s*[：:]\s*/, '')
        .replace(/^Appendix\s+[A-Za-z][:.：]?\s*/i, '')
        .replace(/^Chapter\s+\d+[.:：]?\s*/i, '')
        .trim();

const nameVariants = (value: string): string[] => {
    const raw = String(value ?? '');
    const forms = new Set<string>();
    const add = (v: string) => {
        const n = norm(v);
        if (n) forms.add(n);
        const stripped = norm(stripAnnotations(v));
        if (stripped) forms.add(stripped);
        const noYear = n.replace(/(19|20)\d{2}/g, '');
        if (noYear) forms.add(noYear);
        const noYearStripped = stripped.replace(/(19|20)\d{2}/g, '');
        if (noYearStripped) forms.add(noYearStripped);
        const prefixed = norm(stripChapterPrefix(v));
        if (prefixed) forms.add(prefixed);
        const noDe = n.replace(/的/g, '');
        if (noDe) forms.add(noDe);
        if (n.includes('怪物图鉴')) forms.add(n.replace(/怪物图鉴/g, '怪物手册'));
    };
    add(raw);
    return [...forms];
};

const readWcp = async (): Promise<WcpNode[]> => {
    const buf = await fs.readFile(WCP_PATH);
    let text = buf.toString('utf16le');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const map = new Map<number, any>();
    for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^TitleList\.([A-Za-z]+)\.(\d+)=(.*)$/);
        if (!m) continue;
        const index = Number(m[2]);
        const obj = map.get(index) || {};
        obj[m[1]] = m[3];
        map.set(index, obj);
    }
    return [...map.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, obj]) => ({
            index,
            title: obj.Title || '',
            url: obj.Url || '',
            level: Number(obj.Level || 0),
            status: obj.Status || '',
        }));
};

const readAbbrTable = async (): Promise<Map<string, string[]>> => {
    const map = new Map<string, string[]>();
    try {
        const buf = await fs.readFile(ABBR_PATH);
        const html = new TextDecoder('gbk' as any).decode(buf);
        for (const row of html.matchAll(/<TR[^>]*>([\s\S]*?)<\/TR>/gi)) {
            const cells = [...row[1].matchAll(/<TD[^>]*>([\s\S]*?)<\/TD>/gi)].map((m) => stripTags(m[1]));
            if (cells.length < 4 || cells[0] === '英文名') continue;
            const abbrs = cells[2].split(/[、,，/]/).map((s) => s.trim()).filter(Boolean);
            const key = norm(cells[1]);
            if (key) map.set(key, abbrs);
        }
    } catch (error) {
        console.warn('[importBuquanshu] 读取资源简写表失败:', (error as Error).message);
    }
    return map;
};

const load5eBooks = async (kind: 'book' | 'adventure'): Promise<Book5e[]> => {
    const dir = path.join('output', 'contents', kind);
    let files: string[] = [];
    try {
        files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json'));
    } catch {
        return [];
    }
    const books: Book5e[] = [];
    for (const file of files) {
        try {
            const data = JSON.parse(await fs.readFile(path.join(dir, file), 'utf-8'));
            if (!data || !data.id) continue;
            const displayName = data.displayName || {};
            const sections: Section5e[] = [];
            const walk = (items: any[], depth: number) => {
                for (const item of items || []) {
                    const name = item.displayName || {};
                    sections.push({
                        zh: name.zh || '',
                        en: name.en || '',
                        id: item.id || '',
                        type: (item.ordinal && item.ordinal.type) || '',
                        identifier: (item.ordinal && item.ordinal.identifier),
                        depth,
                    });
                    walk(item.headers, depth + 1);
                }
            };
            walk(data.contents, 1);
            books.push({
                kind,
                id: data.id,
                zh: displayName.zh || '',
                en: displayName.en || '',
                meta: data,
                sections,
            });
        } catch {
            // 跳过坏文件
        }
    }
    return books;
};

const loadHomebrewBooks = async (kind: 'book' | 'adventure'): Promise<Book5e[]> => {
    const filePath = path.join('input', '5e-cn', 'homebrew', kind, '_all.json');
    let data: any;
    try {
        data = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    } catch {
        return [];
    }
    const list: any[] = Array.isArray(data) ? data : data[kind] || [];
    const result: Book5e[] = [];
    for (const entry of list) {
        if (!entry || !entry.id) continue;
        const zh = entry.name || '';
        const en = entry.ENG_name || '';
        if (!zh && !en) continue;
        const sections: Section5e[] = [];
        const walk = (items: any[], depth: number) => {
            for (const item of items || []) {
                sections.push({
                    zh: item.name || '',
                    en: item.ENG_name || '',
                    id: '',
                    type: 'text',
                    identifier: 0,
                    depth,
                });
                walk(item.headers, depth + 1);
            }
        };
        walk(entry.contents, 1);
        result.push({
            kind,
            id: entry.id,
            zh,
            en,
            meta: {
                _hjschema: '出版物',
                displayName: { zh, en },
                id: entry.id,
                dataType: kind,
                booktype: '合作第三方',
                tag: [],
                newest: true,
                id_zh: '',
                order: 10,
                source: entry.id,
                cover: entry.cover || { path: '', type: 'internal' },
                published: entry.published || '',
                author: entry.author || '',
                merge: '',
            },
            sections,
        });
    }
    return result;
};

const matchName = (title: string, candidates: { key: string; book: Book5e }[]): { book: Book5e; score: number } | null => {
    const titleVariants = nameVariants(title);
    let best: { book: Book5e; score: number } | null = null;
    for (const { key, book } of candidates) {
        const bookVariants = nameVariants(key);
        for (const a of titleVariants) {
            for (const b of bookVariants) {
                let score = 0;
                if (a === b) score = 100;
                else if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) {
                    score = 50 + Math.min(a.length, b.length);
                }
                if (score > (best?.score || 0)) best = { book, score };
            }
        }
    }
    return best;
};

const matchBook = (title: string, books: Book5e[]): Book5e | null => {
    let candidates: { key: string; book: Book5e }[] = books
        .filter((b) => b.zh || b.en)
        .map((b) => ({ key: b.zh || b.en, book: b }));

    const years = (title.match(/(19|20)\d{2}/g) || []) as string[];
    if (years.length > 0) {
        // 标题带年份：优先只保留同年的书，避免「城主指南2024」匹配到 2014 版
        const sameYear = candidates.filter((c) => years.some((y) => (c.book.zh + c.book.en).includes(y)));
        if (sameYear.length > 0) candidates = sameYear;
        candidates = candidates.filter((c) => {
            const bookYears = ((c.book.zh + c.book.en).match(/(19|20)\d{2}/g) || []) as string[];
            return bookYears.length === 0 || years.some((y) => bookYears.includes(y));
        });
    }

    const exact = candidates.filter((c) => nameVariants(c.key).some((k) => nameVariants(title).includes(k)));
    if (exact.length >= 1) return exact[0].book;

    const best = matchName(title, candidates);
    return best && best.score >= 54 ? best.book : null;
};

const matchSection = (node: WcpNode, depth: number, sections: Section5e[]): { section: Section5e; score: number } | null => {
    const titleVariants = nameVariants(node.title);
    let best: { section: Section5e; score: number } | null = null;
    for (const section of sections) {
        const sectionVariants = nameVariants(section.zh || section.en);
        for (const a of titleVariants) {
            for (const b of sectionVariants) {
                let score = 0;
                if (a === b) score = 100;
                else if (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))) {
                    score = 40 + Math.min(a.length, b.length);
                }
                if (!score) continue;
                if (section.depth === depth) score += 5;
                if (score > (best?.score || 0)) best = { section, score };
            }
        }
    }
    return best && best.score >= 50 ? best : null;
};

const parseIdentifier = (title: string): any => {
    const chapter = title.match(/第\s*([〇零一二三四五六七八九十百千0-9]+)\s*[章節节]/);
    if (chapter) return chapter[1];
    const appendix = title.match(/附录\s*([A-Za-z])/);
    if (appendix) return appendix[1].toUpperCase();
    return 0;
};

const lineCache = new Map<string, number>();

const countLines = async (url: string): Promise<number> => {
    if (!url) return 0;
    if (lineCache.has(url)) return lineCache.get(url)!;
    let count = 0;
    try {
        const filePath = path.join(CHM_ROOT, url.replace(/\//g, '\\'));
        const buf = await fs.readFile(filePath);
        const html = new TextDecoder('gbk' as any).decode(buf);
        const body = html
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '');
        const text = body
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol|blockquote|section|article)>/gi, '\n')
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'");
        count = text
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && line !== '</body>' && line !== '</html>').length;
    } catch {
        count = 0;
    }
    lineCache.set(url, count);
    return count;
};

const buildTree = async (nodes: WcpNode[], rootIndex: number, book: Book5e): Promise<TreeNode> => {
    const root = nodes[rootIndex];
    const tree: TreeNode = {
        node: root,
        depth: 0,
        zh: book.zh || root.title,
        en: book.en || '',
        id: '',
        type: 'text',
        identifier: 0,
        lines: await countLines(root.url),
        alonepage: true,
        children: [],
    };
    const stack: TreeNode[] = [tree];
    for (let i = rootIndex + 1; i < nodes.length; i++) {
        const node = nodes[i];
        if (node.level <= root.level) break;
        while (stack.length > 1 && stack[stack.length - 1].node.level >= node.level) stack.pop();
        const parent = stack[stack.length - 1];
        const depth = node.level - root.level;
        const matched = matchSection(node, depth, book.sections);
        const section = matched?.section;
        const type = !node.url
            ? 'leastname'
            : section && VALID_TYPES.has(section.type)
              ? section.type
              : depth === 1
                ? 'chapter'
                : 'text';
        const item: TreeNode = {
            node,
            depth,
            zh: section && section.zh ? section.zh : node.title,
            en: section && section.en ? section.en : '',
            id: section?.id || '',
            type,
            identifier: section?.identifier ?? parseIdentifier(node.title),
            lines: await countLines(node.url),
            alonepage: true,
            children: [],
        };
        parent.children.push(item);
        stack.push(item);
    }
    return tree;
};

const applyAlonepage = (node: TreeNode): void => {
    for (const child of node.children) applyAlonepage(child);
    // 书籍根节点（depth=0）不参与合并；纯收纳节点、没有页面的节点也不参与
    if (node.depth === 0 || !node.node.url || node.children.length === 0) return;
    const structuralTypes = new Set(['text', 'chapter', 'appendix', 'leastname', 'credits', 'cover']);
    if (!node.children.every((child) => structuralTypes.has(child.type))) return;
    const total = node.children.reduce((sum, child) => sum + child.lines, 0);
    const merged = total <= MERGE_LINE_LIMIT;
    for (const child of node.children) {
        child.alonepage = !merged;
        if (merged) forceMerged(child);
    }
};

const forceMerged = (node: TreeNode): void => {
    node.alonepage = false;
    for (const child of node.children) forceMerged(child);
};

const toContentsJson = (node: TreeNode): any => ({
    displayName: { zh: node.zh, en: node.en },
    ordinal: { type: node.type, identifier: node.identifier },
    source: '',
    headers: node.children.map(toContentsJson),
    alonepage: node.alonepage,
    id: node.id,
});

const isSeparator = (title: string): boolean => /^——.*——$/.test(title.trim());

const isUtilityTitle = (title: string): boolean =>
    ['写在前面', '本书速查', '更新日志', '鸣谢列表', '空白页模板', '纯空白页模板', '怪物数据卡模板', '法术页模板', '线上发布', '穆克系列（儿童书）', '模组相关*'].includes(title.trim());

const bigramCount = (value: string): Map<string, number> => {
    const text = norm(value);
    const map = new Map<string, number>();
    for (let i = 0; i < text.length - 1; i++) {
        const gram = text.slice(i, i + 2);
        map.set(gram, (map.get(gram) || 0) + 1);
    }
    return map;
};

const similarity = (a: string, b: string): number => {
    const na = norm(a);
    const nb = norm(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    const ga = bigramCount(a);
    const gb = bigramCount(b);
    let overlap = 0;
    let total = 0;
    for (const [gram, count] of ga) {
        total += count;
        overlap += Math.min(count, gb.get(gram) || 0);
    }
    for (const count of gb.values()) total += count;
    let score = total > 0 ? (2 * overlap) / total : 0;
    if (na.length >= 2 && nb.length >= 2 && (na.includes(nb) || nb.includes(na))) score += 0.25;
    return Math.min(score, 1.5);
};

const suggestBooks = (title: string, pool: Book5e[], limit = 3): any[] =>
    pool
        .map((book) => ({
            id: book.id,
            kind: book.kind,
            zh: book.zh,
            en: book.en,
            score: Number(similarity(title, `${book.zh} ${book.en}`).toFixed(3)),
        }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

const main = async (): Promise<void> => {
    const [nodes, abbrTable, books, adventures, hbBooks, hbAdventures] = await Promise.all([
        readWcp(),
        readAbbrTable(),
        load5eBooks('book'),
        load5eBooks('adventure'),
        loadHomebrewBooks('book'),
        loadHomebrewBooks('adventure'),
    ]);
    console.log(
        `[importBuquanshu] wcp 节点 ${nodes.length}，5et 书 ${books.length}，5et 模组 ${adventures.length}，homebrew 书 ${hbBooks.length}，homebrew 模组 ${hbAdventures.length}，资源简写 ${abbrTable.size} 行`
    );

    // 官方数据优先，homebrew 只补充官方没有的 id
    const poolMap = new Map<string, Book5e>();
    for (const book of [...books, ...adventures, ...hbBooks, ...hbAdventures]) {
        if (!poolMap.has(book.id)) poolMap.set(book.id, book);
    }
    const pool = [...poolMap.values()];

    // 节点父子关系（用于「上级占位符」= merge 字段）
    const parentIndex = new Map<number, number>();
    const parentStack: number[] = [];
    for (let i = 0; i < nodes.length; i++) {
        while (parentStack.length > 0 && nodes[parentStack[parentStack.length - 1]].level >= nodes[i].level) {
            parentStack.pop();
        }
        parentIndex.set(i, parentStack.length > 0 ? parentStack[parentStack.length - 1] : -1);
        parentStack.push(i);
    }

    // 候选根节点：所有 Level 0；以及「模组相关*」的 Level 1 子节点
    const initialRoots: number[] = [];
    let inModsSection = false;
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (node.level === 0) {
            inModsSection = node.title.trim().startsWith('模组相关');
            if (!isSeparator(node.title) && !isUtilityTitle(node.title)) initialRoots.push(i);
        } else if (inModsSection && node.level === 1) {
            initialRoots.push(i);
        }
    }

    // 合集类节点（本身不是出版物，真正的出版物在下一层）
    const CONTAINER_TITLES = ['纸质出版物（无具体模组内容）', '电子出版物（无具体模组内容）'];
    const isContainer = (node: WcpNode): boolean =>
        CONTAINER_TITLES.includes(node.title.trim()) || (/合集|系列|出版物/.test(node.title) && !node.url);
    const childIndices = (idx: number): number[] => {
        const base = nodes[idx];
        const result: number[] = [];
        for (let i = idx + 1; i < nodes.length; i++) {
            if (nodes[i].level <= base.level) break;
            if (nodes[i].level === base.level + 1) result.push(i);
        }
        return result;
    };
    const queue: number[] = [...initialRoots];

    await fs.mkdir(OUT_DIR, { recursive: true });

    const report: any = {
        generatedAt: new Date().toISOString(),
        wcpNodes: nodes.length,
        books: [] as any[],
        unmatchedRoots: [] as any[],
        collections: [] as any[],
        duplicateIds: [] as any[],
    };
    const usedIds = new Set<string>();

    while (queue.length > 0) {
        const rootIdx = queue.shift()!;
        const node = nodes[rootIdx];
        const aliasKey = norm(node.title);
        const aliasId = BOOK_ALIASES[node.title.trim()] || BOOK_ALIASES[aliasKey];
        const book = (aliasId ? pool.find((b) => b.id === aliasId) : null) || matchBook(node.title, pool);
        if (!book) {
            const children = childIndices(rootIdx);
            if (isContainer(node) && children.length > 0) {
                report.collections.push({ title: node.title, children: children.length });
                queue.push(...children);
                continue;
            }
            report.unmatchedRoots.push({
                title: node.title,
                url: node.url,
                level: node.level,
                suggestions: suggestBooks(node.title, pool, 3),
            });
            continue;
        }
        if (usedIds.has(book.id)) {
            report.duplicateIds.push({ title: node.title, id: book.id });
            continue;
        }
        usedIds.add(book.id);

        const tree = await buildTree(nodes, rootIdx, book);
        applyAlonepage(tree);

        const parentIdx = parentIndex.get(rootIdx) ?? -1;
        const parentNode = parentIdx >= 0 ? nodes[parentIdx] : null;
        const parentPlaceholder =
            parentNode &&
            !parentNode.url &&
            !isSeparator(parentNode.title) &&
            !isContainer(parentNode) &&
            !parentNode.title.trim().startsWith('模组相关')
                ? parentNode.title
                : '';
        const meta = { ...book.meta };
        meta.dataType = book.kind;
        if (parentPlaceholder) meta.merge = parentPlaceholder;
        meta.contents = tree.children.map(toContentsJson);
        await fs.writeFile(path.join(OUT_DIR, `${book.id}.json`), JSON.stringify(meta, null, 4) + '\n', 'utf-8');

        let totalNodes = 0;
        let mergedNodes = 0;
        let leastnameNodes = 0;
        const unmatchedSections: string[] = [];
        const walk = (n: TreeNode) => {
            for (const child of n.children) {
                totalNodes++;
                if (child.type === 'leastname') leastnameNodes++;
                if (!child.alonepage) mergedNodes++;
                if (child.zh === child.node.title && !child.en && child.node.url) unmatchedSections.push(child.node.title);
                walk(child);
            }
        };
        walk(tree);
        report.books.push({
            title: node.title,
            id: book.id,
            kind: book.kind,
            parent: parentNode?.title || '',
            merge: meta.merge || '',
            nodes: totalNodes,
            mergedNodes,
            leastnameNodes,
            lines: tree.children.reduce((s, c) => s + c.lines, 0),
            unmatchedSections: unmatchedSections.slice(0, 40),
            unmatchedCount: unmatchedSections.length,
        });
    }

    await fs.writeFile(path.join(OUT_DIR, '_report.json'), JSON.stringify(report, null, 4) + '\n', 'utf-8');

    const md: string[] = ['# 不全书未匹配书名 · 5etools 候选', ''];
    for (const item of report.unmatchedRoots) {
        md.push(`## ${item.title}`);
        if (!item.suggestions || item.suggestions.length === 0) {
            md.push('- 无候选');
        } else {
            for (const sug of item.suggestions) {
                md.push(`- \`${sug.id}\` (${sug.kind}) ${sug.zh} / ${sug.en} — ${sug.score}`);
            }
        }
        md.push('');
    }
    await fs.writeFile(path.join(OUT_DIR, '_未匹配建议.md'), md.join('\n'), 'utf-8');
    console.log(
        `[importBuquanshu] 完成：生成 ${report.books.length} 个初稿，未匹配根节点 ${report.unmatchedRoots.length} 个，重复 id ${report.duplicateIds.length} 个`
    );
    console.log(`[importBuquanshu] 输出目录：${OUT_DIR}`);
};

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
