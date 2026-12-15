import { isBuildingPages, isCurrentContent, writePage } from './pageOutput.js';
import './bootstrap.js';
import fs from 'fs/promises';
import path from 'path';

/**
 * 生成「搜索」消歧义页面。
 *
 * 规则（按需求）：
 *   - 每个页面名（标题最后一段）在 output_page/搜索/ 下生成同名页面；
 *   - 该名称只对应一个页面 → 直接重定向到那个页面；
 *   - 对应多个页面 → 生成消歧义页，逐条列出「类型（版本）：链接」。
 *
 * 说明：
 *   - 模组/扩展只收录顶层章节页（标题里不含 `_1_`），否则「介绍」「概述」这类
 *     通用小节名会生成上百条消歧义，没有实际价值；
 *   - 版本取页面背后 JSON 的 `Rules2024`：true → 5.5E，false/缺失 → 5E；
 *   - 打印到 wiki 的标题需要把文件名转义还原（`_1_`→`/`、`_2_`→`:` 等）。
 */

const OUTPUT_PAGE_DIR = './output_page';
const SEARCH_SUBDIR = '搜索';
const CONTENTS_DIR = './output/contents';

// 参与索引的分类（顺序也决定消歧义里的排列顺序）
const CATEGORY_ORDER = [
    '法术', '物品', '怪物', '专长', '种族', '职业', '兼职', '背景', '神祇',
    '载具', '物件', '状态', '恩赐', '牌组', '奖励', '术语', '可选特性',
    '角色创建选项', '据点', '陷阱', '危害', '扩展', '模组', '疾病'
];

// 这些名称在 wiki 上已有专门的分类介绍页或检索页，不生成同名搜索页，避免覆盖介绍页
const SEARCH_EXCLUDED_NAMES = new Set([
    '职业', '兼职', '种族', '背景', '专长', '法术', '物品', '怪物', '陷阱', '危害', '据点', '牌组',
	'其他角色创建选项','职业能力选项','可选特性','术语','角色创建选项',
	'神祇','载具','恩赐与异教','其他奖励','语言','语言','载具','食谱','手工品','灵能', '疾病'
]);

// 标题层面用到的转义（与 README 的转义表一致）
const TITLE_UNESCAPE: Array<[RegExp, string]> = [
    [/_0_/g, '\\'],
    [/_1_/g, '/'],
    [/_2_/g, ':'],
    [/_3_/g, '*'],
    [/_4_/g, '"'],
    [/_5_/g, '<'],
    [/_6_/g, '>'],
    [/_7_/g, '|'],
    [/_8_/g, '?'],
    [/_9_/g, '/'],
];

const decodeTitle = (value: string): string => {
    let result = value;
    for (const [pattern, replacement] of TITLE_UNESCAPE) {
        result = result.replace(pattern, replacement);
    }
    return result;
};

interface BookMeta {
    id: string;
    nameZh: string;
    nameEn: string;
}

interface SearchEntry {
    category: string;
    folder: string;
    fileTitle: string;
    rel: string;
    rawName: string;
    linkTitle: string;
    name: string;
    edition: string;
    sourceLabel: string;
    /** 出版物首页链接（`xxx`），找不到时为 '' */
    sourceLink: string;
    /** 实体 JSON 里的英文名 / 中文名（用于英文名重定向与「原文」行） */
    displayNameEn: string;
    displayNameZh: string;
}

const readJsonSafe = async (filePath: string): Promise<any | null> => {
    try {
        return JSON.parse(await fs.readFile(filePath, 'utf-8'));
    } catch {
        return null;
    }
};

/** id / 中文名 / 英文名 → 书籍元数据，用于显示来源名 */
const loadBookMeta = async (): Promise<Map<string, BookMeta>> => {
    const map = new Map<string, BookMeta>();
    for (const type of ['book', 'adventure']) {
        const dir = path.join(CONTENTS_DIR, type);
        let files: string[] = [];
        try {
            files = await fs.readdir(dir);
        } catch {
            continue;
        }
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            const data = await readJsonSafe(path.join(dir, file));
            if (!data) continue;
            const meta: BookMeta = {
                id: String(data.id || file.replace(/\.json$/, '')),
                nameZh: data.displayName?.zh || '',
                nameEn: data.displayName?.en || '',
            };
            for (const key of [meta.id, meta.nameZh, meta.nameEn]) {
                if (key && !map.has(key)) map.set(key, meta);
            }
        }
    }
    return map;
};

/** wikiPath → jsonPath（由 generateBookPages 生成），用于找到页面背后的实体 JSON */
const loadWikiJsonMap = async (): Promise<Map<string, string>> => {
    const map = new Map<string, string>();
    const data = await readJsonSafe('./output/json-page.json');
    if (!Array.isArray(data)) return map;
    for (const entry of data) {
        if (entry && typeof entry.wikiPath === 'string' && typeof entry.jsonPath === 'string') {
            map.set(entry.wikiPath, entry.jsonPath);
        }
    }
    return map;
};

/** 出版物首页：解码后的标题 → 实际文件名（用于给出版物名加链接） */
const loadHomepageNames = async (): Promise<Map<string, string>> => {
    const names = new Map<string, string>();
    try {
        const files = await fs.readdir(path.join(OUTPUT_PAGE_DIR, '出版物首页'));
        for (const file of files) {
            if (!file.endsWith('.wiki')) continue;
            const raw = file.slice(0, -'.wiki'.length);
            names.set(decodeTitle(raw), raw);
        }
    } catch {
        // 没有出版物首页目录时忽略
    }
    return names;
};

/** 出版物名 → 带链接的展示文本（找不到首页时退回纯文本） */
const renderSource = (entry: SearchEntry): string =>
    entry.sourceLink ? `[[${entry.sourceLink}|${entry.sourceLabel}]]` : entry.sourceLabel;

const editionOrder = (edition: string): number => {
    if (edition === '5E') return 0;
    if (edition === '5.5E') return 1;
    return 2;
};

/** 模组/扩展在消歧义页里统一归到「章节」 */
const categoryGroup = (category: string): string =>
    category === '模组' || category === '扩展' ? '章节' : category;

const categoryOrder = (category: string): number => {
    if (category === '模组' || category === '扩展') return CATEGORY_ORDER.length;
    const index = CATEGORY_ORDER.indexOf(category);
    return index === -1 ? CATEGORY_ORDER.length : index;
};

/**
 * 消歧义页正文（`{{消歧义页}}` 之后再调用）：
 *   *法术：
 *   **5E：链接
 *   **5.5E：链接
 *   *职业：链接
 *   *章节：
 *   **出版物名：章节链接
 */
const buildDisambiguationBody = (entries: SearchEntry[]): string => {
    const lines: string[] = [];
    const groups: string[] = [];
    for (const entry of entries) {
        const group = categoryGroup(entry.category);
        if (!groups.includes(group)) groups.push(group);
    }
    groups.sort((a, b) => {
        const ai = a === '章节' ? CATEGORY_ORDER.length : CATEGORY_ORDER.indexOf(a);
        const bi = b === '章节' ? CATEGORY_ORDER.length : CATEGORY_ORDER.indexOf(b);
        return ai - bi;
    });

    for (const group of groups) {
        const list = entries.filter((entry) => categoryGroup(entry.category) === group);

        if (list.length === 1) {
            lines.push(`*${group}：[[${list[0].linkTitle}]]`);
            continue;
        }

        lines.push(`*${group}：`);

        // 章节：按出版物区分
        if (group === '章节') {
            for (const entry of list) {
                lines.push(`**${renderSource(entry)}：[[${entry.linkTitle}]]`);
            }
            continue;
        }

        const editions = [...new Set(list.map((entry) => entry.edition))].sort(
            (a, b) => editionOrder(a) - editionOrder(b)
        );

        // 同一版本、多个来源：直接用来源名区分
        if (editions.length === 1) {
            for (const entry of list) {
                lines.push(`**${renderSource(entry)}：[[${entry.linkTitle}]]`);
            }
            continue;
        }

        // 跨版本：每条都带上来源出版物，避免「同名不同来源」时分不清
        for (const edition of editions) {
            const sameEdition = list.filter((entry) => entry.edition === edition);
            for (const entry of sameEdition) {
                const prefix = edition ? `${edition}·` : '';
                lines.push(`**${prefix}${renderSource(entry)}：[[${entry.linkTitle}]]`);
            }
        }
    }

    return lines.join('\n');
};

/** 判断页面是否只是重定向（这类页面不应参与消歧义，否则同一个目标会重复出现） */
const isRedirectPage = async (filePath: string): Promise<boolean> => {
    let handle;
    try {
        handle = await fs.open(filePath, 'r');
        const buffer = Buffer.alloc(64);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const head = buffer.subarray(0, bytesRead).toString('utf-8').replace(/^\uFEFF/, '').trimStart();
        return head.startsWith('#重定向') || head.toLowerCase().startsWith('#redirect');
    } catch {
        return false;
    } finally {
        await handle?.close().catch(() => undefined);
    }
};

const walkPages = async (
    dir: string,
    category: string,
    results: Array<{ category: string; abs: string; rel: string }>
): Promise<void> => {
    // 目录结构固定为 <分类>/<来源>/<标题>.wiki
    let entries;
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            await walkPages(fullPath, category, results);
        } else if (entry.isFile() && entry.name.endsWith('.wiki')) {
            results.push({
                category,
                abs: fullPath,
                rel: path.relative(OUTPUT_PAGE_DIR, fullPath).replace(/\\/g, '/').slice(0, -'.wiki'.length),
            });
        }
    }
};

/** 固定并发度地处理数组，避免几万次串行文件读取 */
const mapWithConcurrency = async <T, R>(
    items: T[],
    concurrency: number,
    fn: (item: T) => Promise<R>
): Promise<R[]> => {
    const results: R[] = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (true) {
            const index = next++;
            if (index >= items.length) return;
            results[index] = await fn(items[index]);
        }
    });
    await Promise.all(workers);
    return results;
};

const main = async () => {
    const startedAt = Date.now();
    const bookMeta = await loadBookMeta();
    const wikiJsonMap = await loadWikiJsonMap();
    const homepageNames = await loadHomepageNames();
    const detailCache = new Map<string, { edition: string; en: string; zh: string }>();

    // 读取页面背后 JSON 的 Rules2024 / displayName，缓存按 jsonPath 复用
    const loadDetail = async (entry: SearchEntry): Promise<{ edition: string; en: string; zh: string }> => {
        const jsonPath = wikiJsonMap.get(`${entry.rel}.wiki`);
        if (!jsonPath) return { edition: '5E', en: '', zh: '' };
        const cached = detailCache.get(jsonPath);
        if (cached) return cached;
        const data = await readJsonSafe(path.join('output', jsonPath));
        const detail = {
            edition: data?.Rules2024 === true ? '5.5E' : '5E',
            en: String(data?.displayName?.en || ''),
            zh: String(data?.displayName?.zh || ''),
        };
        detailCache.set(jsonPath, detail);
        return detail;
    };

    const pages: Array<{ category: string; abs: string; rel: string }> = [];
    let categories: string[] = [];
    try {
        categories = (await fs.readdir(OUTPUT_PAGE_DIR, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .filter((name) => name !== SEARCH_SUBDIR && name !== '出版物首页');
    } catch (error) {
        console.error(`[search] 读取 ${OUTPUT_PAGE_DIR} 失败:`, error);
        process.exitCode = 1;
        return;
    }

    for (const category of categories) {
        if (!CATEGORY_ORDER.includes(category)) continue;
        await walkPages(path.join(OUTPUT_PAGE_DIR, category), category, pages);
    }

    // 并发判断哪些文件只是重定向页（重定向页不参与消歧义）
    const checked = isBuildingPages()
        ? pages.filter(page => isCurrentContent(page.abs))
        : await mapWithConcurrency(pages, 64, async page => (await isRedirectPage(page.abs)) ? null : page);
    const contentPages = checked.filter(
        (page): page is { category: string; abs: string; rel: string } => page !== null
    );

    const groups = new Map<string, SearchEntry[]>();
    for (const page of contentPages) {
        const parts = page.rel.split('/');
        if (parts.length < 3) continue;
        const folder = parts[1];
        const fileTitle = parts.slice(2).join('/');

        // 模组/扩展只收顶层章节，避免「介绍/概述」这种通用小节刷屏
        if ((page.category === '模组' || page.category === '扩展') && fileTitle.includes('_1_')) continue;

        const meta = bookMeta.get(folder);
        const rawName = (fileTitle.split('_1_').pop() || fileTitle).trim();
        const decodedFolder = decodeTitle(folder);
        const sourceLabel = meta?.nameZh || decodedFolder;
        const homepageFile = [meta?.nameZh, meta?.id, meta?.nameEn, decodedFolder]
            .filter((value): value is string => Boolean(value))
            .map((value) => homepageNames.get(value))
            .find((value): value is string => Boolean(value));
        const entry: SearchEntry = {
            category: page.category,
            folder,
            fileTitle,
            rel: page.rel,
            rawName,
            linkTitle: decodeTitle(page.rel),
            name: decodeTitle(rawName).trim(),
            edition: '',
            sourceLabel,
            sourceLink: homepageFile ? `${decodeTitle(homepageFile)}` : '',
            displayNameEn: '',
            displayNameZh: '',
        };
        // 空名、纯数字/符号（章节编号之类）没有检索价值
        if (!entry.name || /^[\d\s\-_.、，。]+$/.test(entry.name)) continue;
        if (SEARCH_EXCLUDED_NAMES.has(entry.name)) continue;
        const list = groups.get(entry.name);
        if (list) list.push(entry);
        else groups.set(entry.name, [entry]);
    }

    const searchDir = path.join(OUTPUT_PAGE_DIR, SEARCH_SUBDIR);
    // 搜索页完全由本脚本生成，先清空避免残留旧页面
    if (!isBuildingPages()) await fs.rm(searchDir, { recursive: true, force: true });
    await fs.mkdir(searchDir, { recursive: true });

    // 需要读 JSON 的条目：消歧义里的全部条目（版本/英文名）+ 英文名的单页面（中文名重定向）
    const needsDetail = [...groups.values()].flatMap((entries) => {
        if (entries.length > 1) return entries;
        return /^[\x20-\x7E]+$/.test(entries[0].name) ? entries : [];
    });
    await mapWithConcurrency(needsDetail, 64, async (entry) => {
        const detail = await loadDetail(entry);
        entry.edition = detail.edition;
        entry.displayNameEn = detail.en;
        entry.displayNameZh = detail.zh;
    });

    let redirectCount = 0;
    let disambigCount = 0;
    let skippedCount = 0;
    const outputs: Array<{ filePath: string; content: string }> = [];
    const MAX_CHAPTER_ONLY_ENTRIES = 20;

    for (const [name, entries] of groups) {
        // 「Credits」「制作组」这类章节样板名会命中上百个出版物，单独生成消歧义页没有意义
        const chapterCount = entries.filter((entry) => entry.category === '' || entry.category === '').length;
        if (chapterCount === entries.length && chapterCount > MAX_CHAPTER_ONLY_ENTRIES) {
            skippedCount += 1;
            continue;
        }

        entries.sort((a, b) => {
            const ai = categoryOrder(a.category);
            const bi = categoryOrder(b.category);
            if (ai !== bi) return ai - bi;
            const ae = editionOrder(a.edition);
            const be = editionOrder(b.edition);
            if (ae !== be) return ae - be;
            return a.sourceLabel.localeCompare(b.sourceLabel, 'zh-Hans-CN');
        });

        const targetPath = path.join(searchDir, `${entries[0].rawName}.wiki`);

        let content: string;
        if (entries.length === 1) {
            let redirectTarget = entries[0].linkTitle;
            // 英文名的单页面：若实体有中文名、且对应中文页面存在，则重定向到中文页面
            const isAsciiName = /^[\x20-\x7E]+$/.test(name);
            const zh = entries[0].displayNameZh.trim();
            if (isAsciiName && zh && zh !== name && groups.has(zh)) {
                const zhGroup = groups.get(zh)!;
                redirectTarget = zhGroup.length === 1 ? zhGroup[0].linkTitle : `${SEARCH_SUBDIR}/${zh}`;
            }
            content = `#重定向 [[${redirectTarget}]]\n`;
            redirectCount += 1;
        } else {
            const englishNames = [...new Set(entries.map((entry) => entry.displayNameEn.trim()))]
                .filter((value) => value && value !== name);
            const originLine = englishNames.length > 0 ? `原文：${englishNames.join('、')}\n` : '';
            content = `{{消歧义页}}\n${originLine}${buildDisambiguationBody(entries)}\n`;
            disambigCount += 1;
        }
        outputs.push({ filePath: targetPath, content });
    }

    await mapWithConcurrency(outputs, 64, async (item) => {
        await writePage(item.filePath, item.content);
    });

    console.log(
        `[search] 完成：${groups.size - skippedCount} 个名称，重定向 ${redirectCount}，消歧义 ${disambigCount}，跳过 ${skippedCount} 个章节样板名，用时 ${((Date.now() - startedAt) / 1000).toFixed(2)}s`
    );
};

await main();
