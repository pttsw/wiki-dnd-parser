import './bootstrap.js';
import { getExcludedPublicationIds } from './publicationFilter.js';
import fs from 'fs/promises';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { runParallel } from './parallelUtils.js';
import config from './config.js';
import { isHomebrewMode, loadAllHomebrewFiles } from './homebrewLoader.js';

const extraConfig = {
    CONFIG_CONTENTS_DIR: './config/contents',
    OUTPUT_CONTENTS_DIR: './output/contents',
    BOOKTYPE_CONFIG: './config/booktype-config.json',
    CORE_ORDER_CONFIG: './config/core-book-order.json',
};

async function loadJsonFile<T = any>(filePath: string): Promise<T> {
    try {
        const content = await fs.readFile(filePath, 'utf-8');
        let jsonStr = content;
        if (content.charCodeAt(0) === 0xFEFF) {
            jsonStr = content.slice(1);
        }
        return JSON.parse(jsonStr);
    } catch (e) {
        console.warn(`Warning: Error loading ${filePath}:`, (e as Error).message);
        return {} as T;
    }
}

async function getLegacySources(): Promise<Set<string>> {
    const legacySources = new Set<string>([
        'PHB',
        'DMG',
        'MM',
        'VGM',
        'MTF',
    ]);

    try {
        const dataEnDir = path.dirname(config.DATA_EN_DIR);
        const parserJsPath = path.join(dataEnDir, 'js/parser.js');
        const content = await fs.readFile(parserJsPath, 'utf-8');

        const match = content.match(/Parser\.SOURCES_LEGACY_WOTC\s*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)/);
        if (match && match[1]) {
            legacySources.clear();

            const varRegex = /Parser\.SRC_\w+/g;
            let varMatch;
            const legacyVars: string[] = [];
            while ((varMatch = varRegex.exec(match[1])) !== null) {
                legacyVars.push(varMatch[0]);
            }

            const srcVarRegex = /(Parser\.SRC_\w+)\s*=\s*['"]([^'"]+)['"]/g;
            const varToId: Record<string, string> = {};
            let srcMatch;
            while ((srcMatch = srcVarRegex.exec(content)) !== null) {
                varToId[srcMatch[1]] = srcMatch[2];
            }

            for (const legacyVar of legacyVars) {
                const bookId = varToId[legacyVar];
                if (bookId) {
                    legacySources.add(bookId);
                }
            }
        }
    } catch (error) {
        console.warn('无法读取 parser.js 获取过时源数据列表，使用默认列表:', error);
    }

    return legacySources;
}

function buildNameToIdMap(dataArray: any[]): Map<string, string> {
    const nameToIdMap = new Map<string, string>();

    function removeChapterPrefix(name: string): string {
        const prefixes = [
            /^Chapter \d+: /i,
            /^Chapter \d+:/i,
            /^Chapter \d+ /i,
            /^Part \d+: /i,
            /^Part \d+:/i,
            /^Part \d+ /i,
            /^Appendix [A-Z]: /i,
            /^Appendix [A-Z]:/i,
            /^Appendix \d+:/i,
            /^Appendix \d+: /i,
            /^Appendix [A-Z] /i,
            /^Appendix [A-Z] /i,
            /^[A-Z]\d+. /i,
            /^[A-Z]\d+: /i,
			/^Encounter \d+: /i,
        ];
        
        for (const prefix of prefixes) {
            if (prefix.test(name)) {
                return name.replace(prefix, '');
            }
        }
        return name;
    }

    function traverse(entries: any[]) {
        if (!Array.isArray(entries)) return;
        
        for (const entry of entries) {
            if (entry && typeof entry === 'object') {
                if (entry.name && entry.id) {
                    nameToIdMap.set(entry.name, entry.id);
                    const nameWithoutPrefix = removeChapterPrefix(entry.name);
                    if (nameWithoutPrefix !== entry.name) {
                        nameToIdMap.set(nameWithoutPrefix, entry.id);
                    }
                }
                
                if (Array.isArray(entry.entries)) {
                    traverse(entry.entries);
                }
            }
        }
    }

    traverse(dataArray);
    return nameToIdMap;
}

/**
 * 从官方 book-/adventure- 内容文件中取出章节数组。
 * 旧格式：{ "data": [ ... ] }
 * 新格式（5etools 上游变更）：{ "bookData": [{ id, source, data: [...] }] } / { "adventureData": [...] }
 */
const extractContentSections = (parsed: any): any[] | null => {
    if (!parsed || typeof parsed !== 'object') return null;
    if (Array.isArray(parsed.data)) return parsed.data;
    for (const key of ['adventureData', 'bookData']) {
        const wrapper = parsed[key];
        if (!Array.isArray(wrapper)) continue;
        const sections: any[] = [];
        for (const item of wrapper) {
            if (Array.isArray(item?.data)) {
                sections.push(...item.data);
            } else if (item && typeof item === 'object' && item.entries) {
                sections.push(item);
            }
        }
        return sections;
    }
    return null;
};

async function loadBookContentFile(bookId: string, type: 'book' | 'adventure'): Promise<Map<string, string>> {
    const dataDir = config.DATA_EN_DIR;
    const bookFileName = type === 'adventure' 
        ? `adventure-${bookId.toLowerCase()}.json` 
        : `book-${bookId.toLowerCase()}.json`;
    
    const bookFilePath = path.join(dataDir, type === 'adventure' ? 'adventure' : 'book', bookFileName);
    
    try {
        const content = await fs.readFile(bookFilePath, 'utf-8');
        const parsed = JSON.parse(content);
        return buildNameToIdMap(extractContentSections(parsed) || []);
    } catch (error) {
        return new Map();
    }
}

function getTagsFromGroup(group: string): string[] {
    const tagMap: Record<string, string[]> = {
        'core': ['三宝书'],
        'supplement': ['规则扩展'],
        'supplement-alt': ['规则扩展'],
        'setting': ['战役设定'],
        'setting-alt': ['战役设定'],
        'screen': ['城主帷幕'],
        'organized-play': ['官方战役'],
        'prerelease': ['预览版'],
        'homebrew': ['自制内容'],
        'recipe': ['食谱'],
        'homecraft': ['手工艺'],
        'other': ['其他'],
    };
    return tagMap[group] || [''];
}

function getOrderForBooktype(booktype: string, bookId: string, coreOrder: Record<string, number>): number {
    if (booktype === '核心') {
        return coreOrder[bookId] ?? 100;
    }
    const orderMap: Record<string, number> = {
        '扩展&资源': 7,
        '电子资源': 8,
        '其他资源': 9,
        '合作第三方': 10,
        '帷幕': 11,
        '贤者谏言&杂项出版物': 11,
        '模组': 100,
    };
    return orderMap[booktype] ?? 100;
}

function convertHeaderName(header: string | any): string {
    if (typeof header === 'string') {
        return header;
    }
    if (header && typeof header === 'object' && header.header) {
        return header.header;
    }
    return '';
}

function convertHeadersToContents(
    enHeaders: Array<string | any> | undefined,
    zhHeaders: Array<string | any> | undefined,
    nameToIdMap: Map<string, string>,
    level: number = 0
): any[] {
    if (!enHeaders || !Array.isArray(enHeaders)) {
        return [];
    }

    const result: any[] = [];
    
    for (let i = 0; i < enHeaders.length; i++) {
        const enHeader = enHeaders[i];
        const zhHeader = zhHeaders?.[i];
        
        let enName = '';
        let zhName = '';
        
        if (typeof enHeader === 'string') {
            enName = enHeader;
            zhName = typeof zhHeader === 'string' ? zhHeader : '';
        } else if (enHeader && typeof enHeader === 'object') {
            if (enHeader.header) {
                enName = enHeader.header;
                zhName = typeof zhHeader === 'object' && zhHeader.header ? zhHeader.header : '';
            } else if (enHeader.name) {
                enName = enHeader.name;
                zhName = typeof zhHeader === 'object' && zhHeader.name ? zhHeader.name : '';
            } else if (enHeader.ENG_name) {
                enName = enHeader.ENG_name;
                zhName = typeof zhHeader === 'object' && zhHeader.name ? zhHeader.name : '';
            }
        }
        
        if (!enName) continue;

        const id = nameToIdMap.get(enName) || '';
        const ordinal = typeof enHeader === 'object' && enHeader.ordinal 
            ? enHeader.ordinal 
            : { type: 'text', identifier: 0 };

        const item: any = {
            displayName: {
                zh: zhName || '',
                en: enName,
            },
            ordinal: ordinal,
            source: '',
            headers: [],
            alonepage: true,
            id: id,
        };

        if (typeof enHeader === 'object' && enHeader.headers) {
            item.headers = convertHeadersToContents(
                enHeader.headers,
                typeof zhHeader === 'object' ? zhHeader.headers : undefined,
                nameToIdMap,
                level + 1
            );
        }

        result.push(item);
    }

    return result;
}

function convertBookContentsToTargetFormat(
    enBook: any,
    zhBook: any,
    nameToIdMap: Map<string, string>
): any[] {
    if (!enBook.contents || !Array.isArray(enBook.contents)) {
        return [];
    }

    const result: any[] = [];
    const zhContentsMap = new Map<string, any>();

    if (zhBook.contents && Array.isArray(zhBook.contents)) {
        for (const zhContent of zhBook.contents) {
            if (zhContent.ENG_name) {
                zhContentsMap.set(zhContent.ENG_name, zhContent);
            }
        }
    }

    for (const enContent of enBook.contents) {
        const zhContent = zhContentsMap.get(enContent.name);

        let ordinal = enContent.ordinal || { type: 'chapter', identifier: 0 };
        if (enContent.name === 'Credits') {
            ordinal = { ...ordinal, type: 'credits' };
        }

        const item: any = {
            displayName: {
                zh: zhContent?.name || '',
                en: enContent.name,
            },
            ordinal: ordinal,
            source: '',
            headers: convertHeadersToContents(
                enContent.headers,
                zhContent?.headers,
                nameToIdMap,
                1
            ),
            alonepage: true,
            id: nameToIdMap.get(enContent.name) || '',
        };

        result.push(item);
    }

    return result;
}

function findBookById(books: any[], id: string): any | undefined {
    if (!Array.isArray(books)) return undefined;
    return books.find((b: any) => b.id === id);
}

let officialBookIdSet: Set<string> = new Set();
let officialAdventureIdSet: Set<string> = new Set();

// 2024 规则（5.5E）判定：自动按 2024-09-17 分界，config/rules-2024.json 可强制覆盖
interface Rules2024Config {
    force: Set<string>;
    legacy: Set<string>;
    compatible: Set<string>;
}
let rules2024Cache: Rules2024Config | null = null;
const getRules2024 = (): Rules2024Config => {
    if (rules2024Cache) return rules2024Cache;
    try {
        const raw = readFileSync('config/rules-2024.json', 'utf-8').replace(/^\uFEFF/, '');
        const data = JSON.parse(raw);
        rules2024Cache = {
            force: new Set<string>(Array.isArray(data?.sources) ? data.sources.map(String) : []),
            legacy: new Set<string>(Array.isArray(data?.legacySources) ? data.legacySources.map(String) : []),
            compatible: new Set<string>(Array.isArray(data?.compatibleSources) ? data.compatibleSources.map(String) : []),
        };
    } catch {
        rules2024Cache = { force: new Set<string>(), legacy: new Set<string>(), compatible: new Set<string>() };
    }
    return rules2024Cache;
};

const isCompatibleWithBoth = (book: any, Rules2024: boolean): boolean => {
    const id = String(book?.id || '');
    if (Rules2024) return true;
    const rules = getRules2024();
    return rules.legacy.has(id) || rules.compatible.has(id);
};

const is2024Rules = (book: any, officialIds: Set<string>): boolean => {
    const id = String(book?.id || '');
    if (!officialIds.has(id)) return false;
    if (book?.__homebrew) return false;
    const rules = getRules2024();
    if (rules.legacy.has(id)) return false;
    if (rules.force.has(id)) return true;
    const published = String(book?.published || '');
    return published >= '2024-09-17';
};

function convertToOutputFormat(
    enBook: any,
    zhBook: any,
    type: 'book' | 'adventure',
    booktypeConfig: Record<string, string[]> | null,
    coreOrder: Record<string, number>,
    legacySources: Set<string>,
    nameToIdMap: Map<string, string>,
    bookId?: string
): any {
    const effectiveId = enBook.id || zhBook?.id || bookId || '';
    const coverPath = (enBook.cover?.path || '').replace(/\//g, '-');
    const coverType = enBook.cover?.type || 'internal';

    let booktype = '';
    if (booktypeConfig) {
        for (const [_type, ids] of Object.entries(booktypeConfig)) {
            if (Array.isArray(ids) && ids.includes(effectiveId)) {
                booktype = _type;
                break;
            }
        }
    }

    const order = getOrderForBooktype(booktype, effectiveId, coreOrder);

    const result: any = {
        _hjschema: '出版物',
        id: effectiveId,
        dataType: type,
        booktype,
        tag: getTagsFromGroup(enBook.group),
        newest: !legacySources.has(effectiveId),
        id_zh: '',
        order,
        source: enBook.source || zhBook?.source || '',
        cover: {
            path: coverPath,
            type: coverType,
        },
        published: enBook.published || zhBook?.published || '',
        author: zhBook?.author || enBook.author || '',
        merge: '',
        Rules2024: is2024Rules(enBook, type === 'book' ? officialBookIdSet : officialAdventureIdSet),
        compatible: isCompatibleWithBoth(enBook, is2024Rules(enBook, type === 'book' ? officialBookIdSet : officialAdventureIdSet)),
    };

    const zhName = zhBook?.name || '';
    const enName = enBook.ENG_name || enBook.name || '';
    if (zhName || enName) {
        result.displayName = {
            zh: zhName,
            en: enName,
        };
    }

    const contents = convertBookContentsToTargetFormat(enBook, zhBook, nameToIdMap);
    if (contents.length > 0) {
        result.contents = contents;
    }

    return result;
}

export const generateContents = async () => {
    try {
        console.log('[generateContents] 开始生成出版物目录');
        
        const [booksEn, booksZh, adventuresEn, adventuresZh, existingContents, booktypeConfig, coreOrder, legacySources] = await Promise.all([
            loadJsonFile(path.join(config.DATA_EN_DIR, 'books.json')),
            loadJsonFile(path.join(config.DATA_ZH_DIR, 'books.json')),
            loadJsonFile(path.join(config.DATA_EN_DIR, 'adventures.json')),
            loadJsonFile(path.join(config.DATA_ZH_DIR, 'adventures.json')),
            fs.readdir(extraConfig.CONFIG_CONTENTS_DIR).catch(() => []),
            loadJsonFile(extraConfig.BOOKTYPE_CONFIG).catch(() => null),
            loadJsonFile(extraConfig.CORE_ORDER_CONFIG).catch(() => {}),
            getLegacySources(),
        ]);

        officialBookIdSet = new Set<string>([...(booksEn.book || []), ...(booksZh.book || [])].map((b: any) => String(b.id)));
        officialAdventureIdSet = new Set<string>([...(adventuresEn.adventure || []), ...(adventuresZh.adventure || [])].map((a: any) => String(a.id)));

        // homebrew 模式：合并 homebrew book/adventure 元数据
        if (isHomebrewMode) {
            const [enHbBooks, zhHbBooks, enHbAdvs, zhHbAdvs] = await Promise.all([
                loadAllHomebrewFiles('en', ['book']),
                loadAllHomebrewFiles('zh', ['book']),
                loadAllHomebrewFiles('en', ['adventure']),
                loadAllHomebrewFiles('zh', ['adventure']),
            ]);
            if (!booksEn.book) booksEn.book = [];
            if (!booksZh.book) booksZh.book = [];
            if (!adventuresEn.adventure) adventuresEn.adventure = [];
            if (!adventuresZh.adventure) adventuresZh.adventure = [];
            for (const f of enHbBooks) { if (f.book) { for (const b of f.book) b.__homebrew = true; booksEn.book.push(...f.book); } }
            for (const f of zhHbBooks) { if (f.book) { for (const b of f.book) b.__homebrew = true; booksZh.book.push(...f.book); } }
            for (const f of enHbAdvs) { if (f.adventure) { for (const a of f.adventure) a.__homebrew = true; adventuresEn.adventure.push(...f.adventure); } }
            for (const f of zhHbAdvs) { if (f.adventure) { for (const a of f.adventure) a.__homebrew = true; adventuresZh.adventure.push(...f.adventure); } }
        }

        const existingIds = new Set(existingContents.filter(f => f.endsWith('.json')).map(f => f.replace('.json', '')));
        console.log(`[generateContents] 已存在的自定义目录: ${existingIds.size} 个`);
        console.log(`[generateContents] 加载分类配置: ${booktypeConfig ? Object.keys(booktypeConfig).length + ' 个类别' : '未找到'}`);

        const outputBookDir = path.join(extraConfig.OUTPUT_CONTENTS_DIR, 'book');
        const outputAdventureDir = path.join(extraConfig.OUTPUT_CONTENTS_DIR, 'adventure');

        await fs.mkdir(outputBookDir, { recursive: true });
        await fs.mkdir(outputAdventureDir, { recursive: true });

        const allBookIds = new Set<string>();
        if (Array.isArray(booksZh.book)) {
            booksZh.book.forEach((b: any) => allBookIds.add(b.id));
        }
        if (Array.isArray(booksEn.book)) {
            booksEn.book.forEach((b: any) => allBookIds.add(b.id));
        }
        
        const allAdventureIds = new Set<string>();
        if (Array.isArray(adventuresZh.adventure)) {
            adventuresZh.adventure.forEach((a: any) => allAdventureIds.add(a.id));
        }
        if (Array.isArray(adventuresEn.adventure)) {
            adventuresEn.adventure.forEach((a: any) => allAdventureIds.add(a.id));
        }

        const excludedIds = getExcludedPublicationIds();
        for (const id of excludedIds) {
            allBookIds.delete(id);
            allAdventureIds.delete(id);
        }
        if (excludedIds.size > 0) {
            console.log(`[generateContents] 排除清单: ${[...excludedIds].join(', ')}`);
        }

        let generatedBookCount = 0;
        let generatedAdventureCount = 0;
        let copiedCount = 0;

        // 各出版物目录文件互相独立，并发生成（每本都要读一个 book-/adventure- 内容文件并写一个目录文件）
        const contentConcurrency = Math.max(1, Number(process.env.GENERATE_CONTENTS_CONCURRENCY) || 16);

        await runParallel([...allBookIds].map((bookId) => ({
            id: bookId,
            fn: async () => {
                const enBook = findBookById(booksEn.book, bookId);
                const zhBook = findBookById(booksZh.book, bookId);

                if (!enBook && !zhBook) return;

                const destDir = outputBookDir;
                const destPath = path.join(destDir, `${bookId}.json`);

                if (existingIds.has(bookId)) {
                    const srcPath = path.join(extraConfig.CONFIG_CONTENTS_DIR, `${bookId}.json`);
                    try {
                        let content = await fs.readFile(srcPath, 'utf-8');
                        if (content.charCodeAt(0) === 0xFEFF) {
                            content = content.slice(1);
                        }
                        const data = JSON.parse(content);
                        data.dataType = 'book';
                        data.Rules2024 = is2024Rules(enBook || zhBook, officialBookIdSet);
                        data.compatible = isCompatibleWithBoth(enBook || zhBook, data.Rules2024);
                        await fs.writeFile(destPath, JSON.stringify(data, null, 4), 'utf-8');
                        copiedCount++;
                    } catch (err) {
                        console.warn(`[generateContents] 复制 ${bookId} 失败:`, err);
                    }
                } else {
                    try {
                        const nameToIdMap = await loadBookContentFile(bookId, 'book');
                        const generatedBook = convertToOutputFormat(
                            enBook || {},
                            zhBook || {},
                            'book',
                            booktypeConfig,
                            coreOrder,
                            legacySources,
                            nameToIdMap,
                            bookId
                        );
                        await fs.writeFile(destPath, JSON.stringify(generatedBook, null, 4), 'utf-8');
                        generatedBookCount++;
                    } catch (err) {
                        console.warn(`[generateContents] 生成 ${bookId} 目录失败:`, err);
                    }
                }
            },
        })), contentConcurrency);

        await runParallel([...allAdventureIds].map((adventureId) => ({
            id: adventureId,
            fn: async () => {
                const enAdventure = findBookById(adventuresEn.adventure, adventureId);
                const zhAdventure = findBookById(adventuresZh.adventure, adventureId);

                if (!enAdventure && !zhAdventure) return;

                const destDir = outputAdventureDir;
                const destPath = path.join(destDir, `${adventureId}.json`);

                if (existingIds.has(adventureId)) {
                    const srcPath = path.join(extraConfig.CONFIG_CONTENTS_DIR, `${adventureId}.json`);
                    try {
                        let content = await fs.readFile(srcPath, 'utf-8');
                        if (content.charCodeAt(0) === 0xFEFF) {
                            content = content.slice(1);
                        }
                        const data = JSON.parse(content);
                        data.dataType = 'adventure';
                        data.Rules2024 = is2024Rules(enAdventure || zhAdventure, officialAdventureIdSet);
                        data.compatible = isCompatibleWithBoth(enAdventure || zhAdventure, data.Rules2024);
                        await fs.writeFile(destPath, JSON.stringify(data, null, 4), 'utf-8');
                        copiedCount++;
                    } catch (err) {
                        console.warn(`[generateContents] 复制 ${adventureId} 失败:`, err);
                    }
                } else {
                    try {
                        const nameToIdMap = await loadBookContentFile(adventureId, 'adventure');
                        const generatedAdventure = convertToOutputFormat(
                            enAdventure || {},
                            zhAdventure || {},
                            'adventure',
                            booktypeConfig,
                            coreOrder,
                            legacySources,
                            nameToIdMap,
                            adventureId
                        );
                        await fs.writeFile(destPath, JSON.stringify(generatedAdventure, null, 4), 'utf-8');
                        generatedAdventureCount++;
                    } catch (err) {
                        console.warn(`[generateContents] 生成 ${adventureId} 目录失败:`, err);
                    }
                }
            },
        })), contentConcurrency);
        
        // 额外出版物：config/contents 中不属于 books/adventures 列表的条目也输出（用于合并父出版物等）
        let extraPublished = 0;
        try {
            for (const file of await fs.readdir(extraConfig.CONFIG_CONTENTS_DIR)) {
                if (!file.endsWith('.json')) continue;
                const id = file.slice(0, -'.json'.length);
                if (allBookIds.has(id) || allAdventureIds.has(id) || excludedIds.has(id)) continue;
                try {
                    let raw = await fs.readFile(path.join(extraConfig.CONFIG_CONTENTS_DIR, file), 'utf-8');
                    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
                    const data = JSON.parse(raw);
                    const dataType = data.dataType === 'adventure' ? 'adventure' : 'book';
                    data.dataType = dataType;
                    if (typeof data.Rules2024 !== 'boolean') data.Rules2024 = false;
                    if (typeof data.compatible !== 'boolean') data.compatible = data.Rules2024 === true;
                    const targetDir = dataType === 'adventure' ? outputAdventureDir : outputBookDir;
                    await fs.writeFile(path.join(targetDir, `${id}.json`), JSON.stringify(data, null, 4), 'utf-8');
                    if (dataType === 'adventure') allAdventureIds.add(id); else allBookIds.add(id);
                    extraPublished++;
                } catch {
                    // 单个文件失败不影响其他
                }
            }
        } catch {
            // config 目录不存在时忽略
        }
        if (extraPublished > 0) {
            console.log(`[generateContents] 额外出版物: ${extraPublished} 个（来自 config/contents）`);
        }

        // 清理上次运行遗留、本次数据中已不存在的出版物目录文件
        const pruneStale = async (dir: string, keep: Set<string>): Promise<number> => {
            let removed = 0;
            try {
                for (const file of await fs.readdir(dir)) {
                    if (!file.endsWith('.json')) continue;
                    const id = file.slice(0, -'.json'.length);
                    if (!keep.has(id)) {
                        await fs.rm(path.join(dir, file), { force: true });
                        removed++;
                    }
                }
            } catch {
                // 目录不存在时忽略
            }
            return removed;
        };
        const removedBook = await pruneStale(outputBookDir, allBookIds);
        const removedAdventure = await pruneStale(outputAdventureDir, allAdventureIds);
        if (removedBook + removedAdventure > 0) {
            console.log(`[generateContents] 清理过期目录: 书籍 ${removedBook} 个，模组 ${removedAdventure} 个`);
        }

        console.log(`[generateContents] 生成书籍目录: ${generatedBookCount} 个`);
        console.log(`[generateContents] 生成模组目录: ${generatedAdventureCount} 个`);
        console.log(`[generateContents] 复制/合并已有目录: ${copiedCount} 个`);
        console.log(`[generateContents] 完成`);
        
        return { bookCount: generatedBookCount, adventureCount: generatedAdventureCount, copiedCount };
    } catch (e) {
        console.error('致命错误:', e);
        if (e instanceof Error) {
            console.error('错误堆栈:', e.stack);
        }
        throw e;
    }
};

// Windows 下 process.argv[1] 是盘符路径，import.meta.url 是 file:///C:/...
// 旧写法恒为 false，导致 `npm run generateContents` 在 Windows 上什么都不做。
const isDirectExecution = (() => {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        return path.resolve(entry) === fileURLToPath(import.meta.url);
    } catch {
        return false;
    }
})();

if (isDirectExecution) {
    generateContents();
}
