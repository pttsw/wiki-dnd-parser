import { normalizeEntityJson } from './placeholderTags.js';
import './bootstrap.js';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import config from './config.js';
import { escapeFileName, sectionTextIdMap } from './exporters/shared.js';
import { tagParser } from './contentGen.js';
import { runParallel } from './parallelUtils.js';

interface TextEntry {
    id: string;
    name_en: string;
    name_zh: string;
    link: string;
}

const textEntriesByBook: Record<string, TextEntry[]> = {};

const addTextEntry = (bookId: string, id: string, name_en: string, name_zh: string, link: string) => {
    if (!textEntriesByBook[bookId]) {
        textEntriesByBook[bookId] = [];
    }
    textEntriesByBook[bookId].push({ id, name_en, name_zh, link });
};

const removeBOM = (content: string): string => {
    if (content.startsWith('\uFEFF')) {
        return content.slice(1);
    }
    return content;
};

const processBookTags = (obj: any, isZh: boolean = true): any => {
    if (typeof obj === 'string') {
        return tagParser.parse(obj, isZh);
    } else if (typeof obj === 'number') {
        return obj;
    } else if (Array.isArray(obj)) {
        return obj.map(item => processBookTags(item, isZh));
    } else if (typeof obj === 'object' && obj !== null) {
        const result: any = {};
        for (const key of Object.keys(obj)) {
            result[key] = processBookTags(obj[key], isZh);
        }
        return result;
    }
    return obj;
};

const ENTRIES_WITH_ENUMERATED_TITLES = [
    {type: "section", key: "entries", depth: -1},
    {type: "entries", key: "entries", depthIncrement: 1},
    {type: "options", key: "entries"},
    {type: "inset", key: "entries", depth: 2},
    {type: "insetReadaloud", key: "entries", depth: 2},
    {type: "variant", key: "entries", depth: 2},
    {type: "variantInner", key: "entries", depth: 2},
    {type: "actions", key: "entries", depth: 2},
    {type: "flowBlock", key: "entries", depth: 2},
    {type: "optfeature", key: "entries", depthIncrement: 1},
    {type: "patron", key: "entries"},
];

const ENTRIES_WITH_ENUMERATED_TITLES_LOOKUP = Object.fromEntries(
    ENTRIES_WITH_ENUMERATED_TITLES.map(it => [it.type, it])
);

const processEntriesWithTitleFork = (entries: any[], depth: number = -1, parentType?: string): any[] => {
    if (!Array.isArray(entries)) return entries;
    
    return entries.map((entry) => {
        if (typeof entry !== 'object' || entry === null) {
            return entry;
        }
        
        const processedEntry = { ...entry };
        const currentType = processedEntry.type;
        
        const entryConfig = ENTRIES_WITH_ENUMERATED_TITLES_LOOKUP[currentType];
        
        let shouldConvert = false;
        let titleDepth = depth;
        
        if (currentType === 'entries') {
            if (depth < 2 && (processedEntry.name != null || processedEntry.title != null)) {
                shouldConvert = true;
                titleDepth = depth;
            }
        } else if (entryConfig) {
            if (entryConfig?.depth !== undefined) {
                titleDepth = entryConfig.depth;
            } else if (entryConfig?.depthIncrement) {
                titleDepth = depth + 1;
            } else if (currentType === 'section') {
                titleDepth = -1;
            }
            titleDepth = Math.min(Math.max(titleDepth, -1), 2);
            
            if (titleDepth < 2 && processedEntry.name != null) {
                shouldConvert = true;
            }
        } else {
            if (depth < 2 && processedEntry.name != null) {
                shouldConvert = true;
                titleDepth = depth;
            }
        }
        
        if (shouldConvert) {
            processedEntry.title_fork = titleDepth + 2;
            if ('ENG_name' in processedEntry) {
                processedEntry.ENG_title = processedEntry.ENG_name;
                delete processedEntry.ENG_name;
            }
            if ('name' in processedEntry) {
                processedEntry.title = processedEntry.name;
                delete processedEntry.name;
            }
        }
        
        if (Array.isArray(processedEntry.entries)) {
            let nextDepth = depth;
            
            if (currentType === 'section') {
                nextDepth = -1;
            } else if (entryConfig?.depth !== undefined) {
                nextDepth = entryConfig.depth;
            } else if (entryConfig?.depthIncrement) {
                nextDepth = depth + 1;
            } else if (currentType === 'entries') {
                nextDepth = depth + 1;
            }
            
            nextDepth = Math.min(Math.max(nextDepth, -1), 2);
            
            processedEntry.entries = processEntriesWithTitleFork(processedEntry.entries, nextDepth, currentType);
        }
        
        return processedEntry;
    });
};

const removeChapterPrefix = (name: string): string => {
    const prefixes = [
        /^Chapter \d+: /i,
        /^Chapter \d+ /i,
        /^Part \d+: /i,
        /^Part \d+ /i,
        /^Appendix [A-Z]: /i,
        /^Appendix [A-Z] /i,
    ];

    for (const prefix of prefixes) {
        if (prefix.test(name)) {
            return name.replace(prefix, '');
        }
    }
    return name;
};

const buildNameToIdMap = (data: any[]): Map<string, string> => {
    const map = new Map<string, string>();
    const traverse = (entries: any[]) => {
        if (!Array.isArray(entries)) return;
        for (const entry of entries) {
            if (entry && typeof entry === 'object') {
                if (entry.name && entry.id) {
                    map.set(entry.name, entry.id);
                    const nameWithoutPrefix = removeChapterPrefix(entry.name);
                    if (nameWithoutPrefix !== entry.name) {
                        map.set(nameWithoutPrefix, entry.id);
                    }
                }
                if (Array.isArray(entry.entries)) {
                    traverse(entry.entries);
                }
            }
        }
    };
    traverse(data);
    return map;
};

import { isHomebrewMode, loadAllHomebrewFiles } from './homebrewLoader.js';

// homebrew 书籍/冒险内容缓存：bookId → { en: data[], zh: data[] }
const homebrewContentMap = new Map<string, { en: any[] | null; zh: any[] | null }>();

/**
 * 从官方 book-/adventure- 内容文件中取出章节数组。
 * 旧格式：{ "data": [ ... ] }
 * 新格式（5etools 上游变更）：{ "bookData": [{ id, source, data: [...] }] } / { "adventureData": [...] }
 * 否则会解析出空数组，导致 nameToIdMap 为空、所有章节都找不到 id。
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

const loadBookContentFile = async (bookId: string, type: 'book' | 'adventure'): Promise<{
    zh: any[] | null;
    en: any[] | null;
}> => {
    if (!bookId) return { zh: null, en: null };
    const baseFileName = type === 'adventure' ? 'adventure-' : 'book-';
    const fileName = baseFileName + bookId.toLowerCase() + '.json';

    const enPath = path.join(config.DATA_EN_DIR, type, fileName);
    const zhPath = path.join(config.DATA_ZH_DIR, type, fileName);

    let enData: any[] | null = null;
    let zhData: any[] | null = null;

    try {
        const enContent = await fs.readFile(enPath, 'utf-8');
        enData = extractContentSections(JSON.parse(enContent)) ?? [];
    } catch (e) {
        // 官方文件不存在
    }

    try {
        const zhContent = await fs.readFile(zhPath, 'utf-8');
        zhData = extractContentSections(JSON.parse(zhContent)) ?? [];
    } catch (e) {
        // 官方文件不存在
    }

    // homebrew 回退：从 homebrew 内容缓存中获取
    if (isHomebrewMode) {
        const hbContent = homebrewContentMap.get(bookId);
        if (hbContent) {
            if (!enData && hbContent.en) enData = hbContent.en;
            if (!zhData && hbContent.zh) zhData = hbContent.zh;
        }
    }

    return { zh: zhData, en: enData };
};

const extractEnNameFromEntry = (entry: any): string => {
    if (entry.displayName?.en) return entry.displayName.en;
    if (entry.ENG_name) return entry.ENG_name;
    if (entry.name) return entry.name;
    return '';
};

const extractZhNameFromEntry = (entry: any): string => {
    if (entry.displayName?.zh) return entry.displayName.zh;
    if (entry.zh_name) return entry.zh_name;
    if (entry.name) return entry.name;
    return '';
};

const numberToChinese = (num: number): string => {
    const chineseNumbers = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];
    if (num >= 1 && num <= 20) {
        return chineseNumbers[num];
    }
    return num.toString();
};

const hasChapterPrefixZh = (name: string): boolean => {
    return name.startsWith('第') && name.includes('章');
};

const hasAppendixPrefixZh = (name: string): boolean => {
    return name.startsWith('附录');
};

const hasChapterPrefixEn = (name: string): boolean => {
    return name.startsWith('Chapter');
};

const hasAppendixPrefixEn = (name: string): boolean => {
    return name.startsWith('Appendix');
};

const buildPagePrefix = (type: string | undefined, identifier: number | string | undefined, nameZh: string, nameEn: string): { zhPrefix: string; enPrefix: string } => {
    let zhPrefix = '';
    let enPrefix = '';

    if (type === 'chapter' && identifier !== undefined) {
        const parsedIdentifier = typeof identifier === 'string' ? parseInt(identifier, 10) : identifier;
        const isNumeric = typeof parsedIdentifier === 'number' && !isNaN(parsedIdentifier);
        
        if (isNumeric) {
            if (parsedIdentifier === 0) {
                return { zhPrefix: '', enPrefix: '' };
            }
            if (hasChapterPrefixZh(nameZh)) {
                zhPrefix = '';
            } else {
                const chineseNum = numberToChinese(parsedIdentifier);
                zhPrefix = `第${chineseNum}章：`;
            }
            if (hasAppendixPrefixEn(nameEn)) {
                enPrefix = '';
            } else {
                enPrefix = `Chapter ${parsedIdentifier}: `;
            }
        } else if (identifier !== null && identifier !== '') {
            if (nameZh.startsWith('附录')) {
                zhPrefix = '';
            } else {
                zhPrefix = `附录${identifier}：`;
            }
            if (hasAppendixPrefixEn(nameEn)) {
                enPrefix = '';
            } else {
                enPrefix = `Appendix ${identifier}: `;
            }
        }
    } else if (type === 'appendix' && identifier !== undefined) {
        const parsedIdentifier = typeof identifier === 'string' ? parseInt(identifier, 10) : identifier;
        const isNumeric = typeof parsedIdentifier === 'number' && !isNaN(parsedIdentifier);
        
        if (isNumeric) {
            if (parsedIdentifier === 0) {
                return { zhPrefix: '', enPrefix: '' };
            }
            if (hasAppendixPrefixZh(nameZh)) {
                zhPrefix = '';
            } else {
                const chineseNum = numberToChinese(parsedIdentifier);
                zhPrefix = `附录${chineseNum}：`;
            }
            if (hasAppendixPrefixEn(nameEn)) {
                enPrefix = '';
            } else {
                enPrefix = `Appendix ${parsedIdentifier}: `;
            }
        } else if (identifier !== null && identifier !== '') {
            if (hasAppendixPrefixZh(nameZh)) {
                zhPrefix = '';
            } else {
                zhPrefix = `附录${identifier}：`;
            }
            if (hasAppendixPrefixEn(nameEn)) {
                enPrefix = '';
            } else {
                enPrefix = `Appendix ${identifier}: `;
            }
        }
    }

    return { zhPrefix, enPrefix };
};

// 每个出版物的章节树只遍历一次，建立 id 索引；否则每个章节都要全树查找（O(n²)）
const sectionIndexCache = new WeakMap<any[], Map<string, any>>();

const getSectionIndex = (data: any[]): Map<string, any> => {
    let index = sectionIndexCache.get(data);
    if (index) return index;

    index = new Map<string, any>();
    const walk = (entries: any[]): void => {
        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue;
            if (typeof entry.id === 'string' && entry.id && !index!.has(entry.id)) {
                index!.set(entry.id, entry);
            }
            if (Array.isArray(entry.entries)) {
                walk(entry.entries);
            }
        }
    };
    walk(data);
    sectionIndexCache.set(data, index);
    return index;
};

const findSectionById = (data: any[], targetId: string): any | null => {
    if (!Array.isArray(data) || !targetId) return null;
    return getSectionIndex(data).get(targetId) ?? null;
};

const collectSectionTitles = (entry: any, bookId: string, zhPageTitle: string, enPageTitle: string): void => {
    if (!entry || typeof entry !== 'object') return;
    
    if (entry.name && typeof entry.name === 'string') {
        sectionTextIdMap.setSectionTitleToPageTitle(bookId, entry.name, zhPageTitle, enPageTitle);
    }
    
    if (entry.title && typeof entry.title === 'string') {
        sectionTextIdMap.setSectionTitleToPageTitle(bookId, entry.title, zhPageTitle, enPageTitle);
    }
    
    if (Array.isArray(entry.entries)) {
        for (const item of entry.entries) {
            collectSectionTitles(item, bookId, zhPageTitle, enPageTitle);
        }
    }
};

const replaceSectionsWithSubpages = (
    entries: any[],
    headerSubpageMap: Map<string, string>
): any[] => {
    const result: any[] = [];

    for (const ent of entries) {
        if (ent && typeof ent === 'object') {
            if (ent.id && headerSubpageMap.has(ent.id)) {
                result.push({
                    type: 'subpage',
                    id: headerSubpageMap.get(ent.id)
                });
            } else if (Array.isArray(ent.entries)) {
                result.push({
                    ...ent,
                    entries: replaceSectionsWithSubpages(ent.entries, headerSubpageMap)
                });
            } else {
                result.push(ent);
            }
        } else {
            result.push(ent);
        }
    }

    return result;
};

interface ProcessedSection {
    id: string;
    subpageId?: string;
    zhEntries: any[];
    enEntries: any[];
}

const processContentEntry = async (
    entry: any,
    bookId: string,
    bookType: 'book' | 'adventure',
    outputDir: string,
    nameToIdMap: Map<string, string>,
    enData: any[],
    zhData: any[],
    chapterIndex?: number,
    parentZhTitle: string = '',
    parentEnTitle: string = '',
    parentTranslator?: string
): Promise<ProcessedSection | null> => {
    
    const enName = extractEnNameFromEntry(entry);
    const zhName = extractZhNameFromEntry(entry);
    const nameForId = enName || zhName;
    let sectionId = entry.id || '';

    if (!sectionId && nameForId) {
        sectionId = nameToIdMap.get(nameForId) || nameToIdMap.get(removeChapterPrefix(nameForId)) || '';
    }

    if (!sectionId) {
        return null;
    }

    const sectionEn = sectionId ? findSectionById(enData, sectionId) : null;
    const sectionZh = sectionId ? findSectionById(zhData, sectionId) : null;

    // Resolve translator with priority: section data > entry data > parent translator
    const resolvedTranslator = 
        sectionEn?.translator || sectionZh?.translator ||
        entry?.translator ||
        parentTranslator || undefined;

    const finalId = `${sectionId}|${bookId}`;

    if (entry.alonepage) {
        const dataType = "text";
        const uid = `${bookType}_${sectionId}|${bookId}`;
        const page = sectionEn?.page || sectionZh?.page || 0;
        const type = sectionEn?.type || sectionZh?.type || 'section';

        // entries 可能缺失或不是数组（新格式下部分章节只有 title/name），需做防御
        const sectionEntries = (section: any): any[] => (Array.isArray(section?.entries) ? section.entries : []);
        let enContent = sectionEn ? { ...sectionEn, entries: [...sectionEntries(sectionEn)] } : { entries: [] };
        const ordinal = entry.ordinal || {};
        const { zhPrefix, enPrefix } = buildPagePrefix(ordinal.type, ordinal.identifier, zhName, enName);
        let fullZhTitle = zhPrefix + zhName;
        let fullEnTitle = enPrefix + enName;
        
        if (parentZhTitle && fullZhTitle) {
            fullZhTitle = `${parentZhTitle}/${fullZhTitle}`;
        }
        if (parentEnTitle && fullEnTitle) {
            fullEnTitle = `${parentEnTitle}/${fullEnTitle}`;
        }
        
        let zhContent = sectionZh ? { ...sectionZh, entries: [...sectionEntries(sectionZh)] } : { entries: [] };

        const headerSubpageMap = new Map<string, string>();

        if (entry.headers && Array.isArray(entry.headers)) {
            // console.log(`[processContentEntry] 章节 ${sectionId} 有 ${entry.headers.length} 个子章节`);
            for (const header of entry.headers) {
                // console.log(`[processContentEntry] 子章节 ID: ${header.id}, alonepage: ${header.alonepage}`);
                if (header.alonepage) {
                    const headerProcessed = await processContentEntry(
                        header,
                        bookId,
                        bookType,
                        outputDir,
                        nameToIdMap,
                        enData,
                        zhData,
                        undefined,
                        fullZhTitle,
                        fullEnTitle,
                        resolvedTranslator
                    );

                    if (headerProcessed?.subpageId && header.id) {
                        headerSubpageMap.set(header.id, headerProcessed.subpageId);
                    }
                }
            }
        }

        if (zhContent && headerSubpageMap.size > 0) {
            zhContent.entries = replaceSectionsWithSubpages(zhContent.entries, headerSubpageMap);
        }
        if (enContent && headerSubpageMap.size > 0) {
            enContent.entries = replaceSectionsWithSubpages(enContent.entries, headerSubpageMap);
        }

        if (zhContent) {
            zhContent.entries = processEntriesWithTitleFork(zhContent.entries);
        }
        if (enContent) {
            enContent.entries = processEntriesWithTitleFork(enContent.entries);
        }
        
        if (zhContent) {
            collectSectionTitles(zhContent, bookId, fullZhTitle, fullEnTitle);
        }
        if (enContent) {
            collectSectionTitles(enContent, bookId, fullZhTitle, fullEnTitle);
        }
        
        const processedZhContent = processBookTags(zhContent, true);
        const processedEnContent = processBookTags(enContent, false);

        const fileData: any = {
            dataType,
            uid,
            id: finalId,
            textid: sectionId,
            source: bookId,
            page,
            type: entry.ordinal?.type || type,
            identifier: entry.ordinal?.identifier,
            ordinal: entry.ordinal,
            displayName: {
                zh: zhName || null,
                en: enName || null,
            },
            zh: processedZhContent,
            en: processedEnContent,
        };

        if (resolvedTranslator) {
            fileData.translator = resolvedTranslator;
        }

        const preferredFileName = `${escapeFileName(sectionId)}.json`;
        const bookOutputDir = path.join(outputDir, bookType, bookId);
        const filePath = path.join(bookOutputDir, preferredFileName);

        await fs.writeFile(filePath, normalizeEntityJson(JSON.stringify(fileData, null, 2)), 'utf-8');

        collectTextEntriesFromSection(bookId, sectionId, zhName, enName, zhContent?.entries || [], enContent?.entries || [], fullZhTitle || fullEnTitle || sectionId);

        return {
            id: sectionId,
            subpageId: finalId,
            zhEntries: [],
            enEntries: []
        };
    } else {
        let zhEntries: any[] = [];
        let enEntries: any[] = [];

        if (Array.isArray(sectionZh?.entries)) {
            zhEntries = [...sectionZh!.entries];
        }
        if (Array.isArray(sectionEn?.entries)) {
            enEntries = [...sectionEn!.entries];
        }

        const headerSubpageMap = new Map<string, string>();
        const nonAlonePageHeaders: Array<{ id: string; zhEntries: any[]; enEntries: any[] }> = [];

        if (entry.headers && Array.isArray(entry.headers)) {
            for (const header of entry.headers) {
                const processedHeader = await processContentEntry(
                    header,
                    bookId,
                    bookType,
                    outputDir,
                    nameToIdMap,
                    enData,
                    zhData,
                    undefined,
                    '',
                    '',
                    resolvedTranslator
                );

                if (processedHeader) {
                    if (processedHeader.subpageId && header.id) {
                        headerSubpageMap.set(header.id, processedHeader.subpageId);
                    } else if (header.id) {
                        nonAlonePageHeaders.push({
                            id: header.id,
                            zhEntries: processedHeader.zhEntries,
                            enEntries: processedHeader.enEntries
                        });
                    }
                }
            }
        }

        if (headerSubpageMap.size > 0) {
            zhEntries = replaceSectionsWithSubpages(zhEntries, headerSubpageMap);
            enEntries = replaceSectionsWithSubpages(enEntries, headerSubpageMap);
        }

        return {
            id: sectionId,
            zhEntries,
            enEntries
        };
    }
};

const collectTextEntriesFromSection = (
    bookId: string,
    sectionId: string,
    zhName: string,
    enName: string,
    zhEntries: any[],
    enEntries: any[],
    pageTitle: string
) => {
    addTextEntry(bookId, sectionId, enName, zhName, pageTitle);

    const collectFromEntries = (entries: any[], parentId: string = '') => {
        if (!Array.isArray(entries)) return;

        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue;

            const entryId = entry.id || '';
            const entryEnName = entry.ENG_name || entry.name || '';
            const entryZhName = entry.title || entry.name || '';

            if (entryId) {
                const fullId = parentId ? `${parentId}.${entryId}` : entryId;
                addTextEntry(bookId, fullId, entryEnName, entryZhName, pageTitle);
            }

            if (Array.isArray(entry.entries)) {
                const newParentId = entryId ? (parentId ? `${parentId}.${entryId}` : entryId) : parentId;
                collectFromEntries(entry.entries, newParentId);
            }
        }
    };

    collectFromEntries(zhEntries);
    collectFromEntries(enEntries);
};

const writeSectionFile = async (
    sectionId: string,
    zhEntries: any[],
    enEntries: any[],
    enName: string,
    zhName: string,
    ordinal: any,
    bookId: string,
    bookType: 'book' | 'adventure',
    outputDir: string,
    enData: any[],
    zhData: any[],
    chapterIndex?: number,
    translator?: string
) => {
    const sectionEn = sectionId ? findSectionById(enData, sectionId) : null;
    const sectionZh = sectionId ? findSectionById(zhData, sectionId) : null;

    // Resolve translator: section data > passed-in translator
    const resolvedTranslator = 
        sectionEn?.translator || sectionZh?.translator || translator || undefined;

    const dataType = "text";
    const uid = `${bookType}_${sectionId}|${bookId}`;
    const finalId = `${sectionId}|${bookId}`;
    const page = sectionEn?.page || sectionZh?.page || 0;
    const type = sectionEn?.type || sectionZh?.type || 'section';

    const enContent = { entries: enEntries };
    const zhContent = { entries: zhEntries };

    if (zhContent) {
        zhContent.entries = processEntriesWithTitleFork(zhContent.entries);
    }
    if (enContent) {
        enContent.entries = processEntriesWithTitleFork(enContent.entries);
    }

    const processedZhContent = processBookTags(zhContent);
    const processedEnContent = processBookTags(enContent);

    const fileData: any = {
        dataType,
        uid,
        id: finalId,
        textid: sectionId,
        source: bookId,
        page,
        type: ordinal?.type || type,
        identifier: ordinal?.identifier,
        displayName: {
            zh: zhName || null,
            en: enName || null,
        },
        zh: processedZhContent,
        en: processedEnContent,
    };

    if (resolvedTranslator) {
        fileData.translator = resolvedTranslator;
    }

    const preferredFileName = `${escapeFileName(sectionId)}.json`;
    const bookOutputDir = path.join(outputDir, bookType, bookId);
    const filePath = path.join(bookOutputDir, preferredFileName);

    await fs.writeFile(filePath, normalizeEntityJson(JSON.stringify(fileData, null, 2)), 'utf-8');

    const pageTitle = zhName || enName || sectionId;
    collectTextEntriesFromSection(bookId, sectionId, zhName, enName, zhEntries, enEntries, pageTitle);
};

const buildFullSectionTitleMap = async (bookId: string, bookContent: { zh: any[] | null; en: any[] | null }, contents: any[]): Promise<void> => {
    const processEntry = (entry: any, parentZhTitle: string, parentEnTitle: string) => {
        if (!entry || typeof entry !== 'object') return;
        
        const enName = extractEnNameFromEntry(entry);
        const zhName = extractZhNameFromEntry(entry);
        const sectionId = entry.id || '';
        
        const ordinal = entry.ordinal || {};
        const { zhPrefix, enPrefix } = buildPagePrefix(ordinal.type, ordinal.identifier, zhName, enName);
        
        let fullNameZh = zhPrefix + zhName;
        let fullNameEn = enPrefix + enName;
        
        if (parentZhTitle && fullNameZh) {
            fullNameZh = `${parentZhTitle}/${fullNameZh}`;
        }
        if (parentEnTitle && fullNameEn) {
            fullNameEn = `${parentEnTitle}/${fullNameEn}`;
        }
        
        const isChapter = ordinal.type === 'chapter';
        const isAlonePage = entry.alonepage === true;
        
        if ((isChapter || isAlonePage) && sectionId) {
            const sectionZh = findSectionById(bookContent.zh || [], sectionId);
            const sectionEn = findSectionById(bookContent.en || [], sectionId);
            
            if (sectionZh) {
                collectSectionTitles(sectionZh, bookId, fullNameZh, fullNameEn);
            }
            if (sectionEn && (!sectionZh || JSON.stringify(sectionZh) !== JSON.stringify(sectionEn))) {
                collectSectionTitles(sectionEn, bookId, fullNameZh, fullNameEn);
            }
        }
        
        if (entry.headers && Array.isArray(entry.headers)) {
            for (const header of entry.headers) {
                processEntry(header, fullNameZh, fullNameEn);
            }
        }
    };
    
    for (const entry of contents) {
        processEntry(entry, '', '');
    }
};

const processSingleBook = async (
    bookData: any,
    bookType: 'book' | 'adventure',
    outputDir: string,
    contentPath: string,
    bookContentsMap: Map<string, any>,
    parsedContentData?: any
) => {
    const bookId = bookData.id;

    const bookContent = await loadBookContentFile(bookId, bookType);
    const nameToIdMap = buildNameToIdMap(bookContent.en || bookContent.zh || []);

    // parsedContentData 由调用方传入时复用其解析结果，避免同一文件被重复读取和 JSON.parse
    let contentData: any = parsedContentData ?? null;
    if (!contentData) {
        try {
            const contentRaw = await fs.readFile(contentPath, 'utf-8');
            contentData = JSON.parse(removeBOM(contentRaw));
        } catch (e) {
            return;
        }
    }

    if (!contentData.contents) {
        return;
    }

    await fs.mkdir(path.join(outputDir, bookType, bookId), { recursive: true });
    const originalData = bookContentsMap.get(bookId);
    // contentData.contents 来自 generate-contents 生成的 output/contents（或手写 config/contents），
    // 其中包含 alonepage / displayName / ordinal 等排版信息。
    // 官方 books.json / adventures.json 的 contents 已不再包含 alonepage，
    // 若无条件用其覆盖，会导致所有章节都被判定为非独立页面，进而跳过全部章节输出。
    // 因此仅在生成结果缺失或明显不含 alonepage 时才回退到原始数据。
    const generatedContents = contentData.contents;
    const hasAlonepage = (list: any): boolean =>
        Array.isArray(list) && list.some((entry) => entry && entry.alonepage);
    if (!Array.isArray(generatedContents) || generatedContents.length === 0) {
        contentData.contents = originalData?.contents || [];
    } else if (!hasAlonepage(generatedContents) && hasAlonepage(originalData?.contents)) {
        contentData.contents = originalData!.contents;
    }

    const bookTranslator = originalData?.translator;

    for (let chapterIndex = 0; chapterIndex < contentData.contents.length; chapterIndex++) {
        const entry = contentData.contents[chapterIndex];
        const enName = extractEnNameFromEntry(entry);
        const zhName = extractZhNameFromEntry(entry);
        const nameForId = enName || zhName;
        let sectionId = entry.id || '';

        if (!sectionId && nameForId) {
            sectionId = nameToIdMap.get(nameForId) || nameToIdMap.get(removeChapterPrefix(nameForId)) || '';
        }

        const entryTranslator = entry?.translator || bookTranslator;

        if (sectionId) {
            sectionTextIdMap.addMapping(bookId, sectionId, chapterIndex, enName);
            if (zhName && zhName !== enName) {
                sectionTextIdMap.addMapping(bookId, sectionId, chapterIndex, zhName);
            }
            
            const { zhPrefix, enPrefix } = buildPagePrefix(entry.ordinal?.type, entry.ordinal?.identifier, zhName, enName);
            const fullNameZh = zhPrefix + zhName;
            const fullNameEn = enPrefix + enName;
            sectionTextIdMap.setPageTitle(bookId, chapterIndex, fullNameZh, fullNameEn);

            const currentSection = findSectionById(bookContent.zh || [], sectionId) || findSectionById(bookContent.en || [], sectionId);
            
            if (currentSection) {
                collectSectionTitles(currentSection, bookId, fullNameZh, fullNameEn);
            }

            if (entry.headers && Array.isArray(entry.headers)) {
                // console.log(`[processSingleBook] 章节 ${entry.id} 有 ${entry.headers.length} 个子章节`);
                for (const header of entry.headers) {
                    const headerEnName = extractEnNameFromEntry(header);
                    const headerZhName = extractZhNameFromEntry(header);
                    const headerSectionId = header.id || '';
                    // console.log(`[processSingleBook] 子章节: ${headerSectionId}, alonepage: ${header.alonepage}`);

                    if (headerSectionId) {
                        sectionTextIdMap.addMapping(bookId, headerSectionId, chapterIndex, headerEnName);
                        if (headerZhName && headerZhName !== headerEnName) {
                            sectionTextIdMap.addMapping(bookId, headerSectionId, chapterIndex, headerZhName);
                        }
                        
                        const headerOrdinal = header.ordinal || {};
                        const { zhPrefix: headerZhPrefix, enPrefix: headerEnPrefix } = buildPagePrefix(
                            headerOrdinal?.type, 
                            headerOrdinal?.identifier, 
                            headerZhName, 
                            headerEnName
                        );
                        const headerFullNameZh = `${fullNameZh}/${headerZhPrefix}${headerZhName}`;
                        const headerFullNameEn = `${fullNameEn}/${headerEnPrefix}${headerEnName}`;
                        sectionTextIdMap.setSubpageTitle(bookId, chapterIndex, headerZhName || headerEnName || '', headerFullNameZh, headerFullNameEn);
                        
                        const headerSection = findSectionById(bookContent.zh || [], headerSectionId) || findSectionById(bookContent.en || [], headerSectionId);
                        if (headerSection) {
                            collectSectionTitles(headerSection, bookId, headerFullNameZh, headerFullNameEn);
                        }

                        if (header.alonepage) {
                            await processContentEntry(
                                header,
                                bookId,
                                bookType,
                                outputDir,
                                nameToIdMap,
                                bookContent.en || [],
                                bookContent.zh || [],
                                chapterIndex,
                                fullNameZh,
                                fullNameEn,
                                entryTranslator
                            );
                        } else {
                            await processContentEntry(
                                header,
                                bookId,
                                bookType,
                                outputDir,
                                nameToIdMap,
                                bookContent.en || [],
                                bookContent.zh || [],
                                chapterIndex,
                                fullNameZh,
                                fullNameEn,
                                entryTranslator
                            );
                        }
                    }
                }
            }

            if (entry.alonepage) {
                await processContentEntry(
                    entry,
                    bookId,
                    bookType,
                    outputDir,
                    nameToIdMap,
                    bookContent.en || [],
                    bookContent.zh || [],
                    chapterIndex,
                    '',
                    '',
                    entryTranslator
                );
            } else {
                const processed = await processContentEntry(
                    entry,
                    bookId,
                    bookType,
                    outputDir,
                    nameToIdMap,
                    bookContent.en || [],
                    bookContent.zh || [],
                    chapterIndex,
                    '',
                    '',
                    entryTranslator
                );

                if (processed) {
                    await writeSectionFile(
                        sectionId,
                        processed.zhEntries,
                        processed.enEntries,
                        enName,
                        zhName,
                        entry.ordinal,
                        bookId,
                        bookType,
                        outputDir,
                        bookContent.en || [],
                        bookContent.zh || [],
                        chapterIndex,
                        entryTranslator
                    );
                }
            }
        } else {
            if (entry.headers && Array.isArray(entry.headers)) {
                for (const header of entry.headers) {
                    const headerSectionId = header.id || '';
                    if (!headerSectionId) continue;

                    if (header.alonepage) {
                        await processContentEntry(
                            header,
                            bookId,
                            bookType,
                            outputDir,
                            nameToIdMap,
                            bookContent.en || [],
                            bookContent.zh || [],
                            chapterIndex,
                            '',
                            '',
                            entryTranslator
                        );
                    } else {
                        const processed = await processContentEntry(
                            header,
                            bookId,
                            bookType,
                            outputDir,
                            nameToIdMap,
                            bookContent.en || [],
                            bookContent.zh || [],
                            chapterIndex,
                            '',
                            '',
                            entryTranslator
                        );

                        if (processed) {
                            await writeSectionFile(
                                headerSectionId,
                                processed.zhEntries,
                                processed.enEntries,
                                extractEnNameFromEntry(header),
                                extractZhNameFromEntry(header),
                                header.ordinal,
                                bookId,
                                bookType,
                                outputDir,
                                bookContent.en || [],
                                bookContent.zh || [],
                                chapterIndex,
                                entryTranslator
                            );
                        }
                    }
                }
            }
        }
    }

    await buildFullSectionTitleMap(bookId, bookContent, contentData.contents);
};

const loadBooksJson = async (): Promise<{ en: any[]; zh: any[] }> => {
    const enPath = path.join(config.DATA_EN_DIR, 'books.json');
    const zhPath = path.join(config.DATA_ZH_DIR, 'books.json');

    let enData: any[] = [];
    let zhData: any[] = [];

    try {
        const enContent = await fs.readFile(enPath, 'utf-8');
        enData = JSON.parse(enContent).book || [];
    } catch (e) {
        // 英文 books.json 不存在
    }

    try {
        const zhContent = await fs.readFile(zhPath, 'utf-8');
        zhData = JSON.parse(zhContent).book || [];
    } catch (e) {
        // 中文 books.json 不存在
    }

    // homebrew 模式：加载 homebrew book 数据
    if (isHomebrewMode) {
        const [enHbFiles, zhHbFiles] = await Promise.all([
            loadAllHomebrewFiles('en', ['book']),
            loadAllHomebrewFiles('zh', ['book']),
        ]);
        for (const file of enHbFiles) {
            for (const book of file.book || []) {
                enData.push(book);
                if (book.id && book.data) {
                    const entry = homebrewContentMap.get(book.id) || { en: null, zh: null };
                    entry.en = Array.isArray(book.data) ? book.data : [book.data];
                    homebrewContentMap.set(book.id, entry);
                }
            }
        }
        for (const file of zhHbFiles) {
            for (const book of file.book || []) {
                zhData.push(book);
                if (book.id && book.data) {
                    const entry = homebrewContentMap.get(book.id) || { en: null, zh: null };
                    entry.zh = Array.isArray(book.data) ? book.data : [book.data];
                    homebrewContentMap.set(book.id, entry);
                }
            }
        }
    }

    return { en: enData, zh: zhData };
};

const loadAdventuresJson = async (): Promise<{ en: any[]; zh: any[] }> => {
    const enPath = path.join(config.DATA_EN_DIR, 'adventures.json');
    const zhPath = path.join(config.DATA_ZH_DIR, 'adventures.json');

    let enData: any[] = [];
    let zhData: any[] = [];

    try {
        const enContent = await fs.readFile(enPath, 'utf-8');
        enData = JSON.parse(enContent).adventure || [];
    } catch (e) {
        // 英文 adventures.json 不存在
    }

    try {
        const zhContent = await fs.readFile(zhPath, 'utf-8');
        zhData = JSON.parse(zhContent).adventure || [];
    } catch (e) {
        // 中文 adventures.json 不存在
    }

    // homebrew 模式：加载 homebrew adventure 数据
    if (isHomebrewMode) {
        const [enHbFiles, zhHbFiles] = await Promise.all([
            loadAllHomebrewFiles('en', ['adventure']),
            loadAllHomebrewFiles('zh', ['adventure']),
        ]);
        for (const file of enHbFiles) {
            for (const adv of file.adventure || []) {
                enData.push(adv);
                if (adv.id && adv.data) {
                    const entry = homebrewContentMap.get(adv.id) || { en: null, zh: null };
                    entry.en = Array.isArray(adv.data) ? adv.data : [adv.data];
                    homebrewContentMap.set(adv.id, entry);
                }
            }
        }
        for (const file of zhHbFiles) {
            for (const adv of file.adventure || []) {
                zhData.push(adv);
                if (adv.id && adv.data) {
                    const entry = homebrewContentMap.get(adv.id) || { en: null, zh: null };
                    entry.zh = Array.isArray(adv.data) ? adv.data : [adv.data];
                    homebrewContentMap.set(adv.id, entry);
                }
            }
        }
    }

    return { en: enData, zh: zhData };
};

const generateAdventureNameList = async (
    outputDir: string,
    enAdventures: any[],
    zhAdventures: any[]
) => {
    try {
        const namelistDir = path.join(outputDir, 'namelist');
        await fs.mkdir(namelistDir, { recursive: true });

        // 直接从已加载的 adventures.json 元数据生成。
        // 旧实现逐章节扫描 output/adventure 下上万个 JSON 文件，但章节文件没有 mainSource 字段，
        // 结果恒为空列表，却要额外解析 1 万多个文件（约 10s）。
        const byId = new Map<string, { id: string; src: string; name_en: string; name_zh: string }>();

        const upsert = (raw: any, isZh: boolean): void => {
            const id = raw?.id;
            if (!id) return;
            const nameEn = isZh ? (raw.ENG_name || raw.name || '') : (raw.name || raw.ENG_name || '');
            const nameZh = isZh ? (raw.name || raw.ENG_name || '') : (raw.ENG_name || '');
            const existing = byId.get(id);
            if (!existing) {
                byId.set(id, {
                    id,
                    src: raw.source || id,
                    name_en: isZh ? '' : nameEn,
                    name_zh: isZh ? nameZh : '',
                });
                return;
            }
            if (!existing.name_en && !isZh) existing.name_en = nameEn;
            if (!existing.name_zh && isZh) existing.name_zh = nameZh;
            if (!existing.src && raw.source) existing.src = raw.source;
        };

        for (const adventure of enAdventures || []) upsert(adventure, false);
        for (const adventure of zhAdventures || []) upsert(adventure, true);

        const adventureDataList = [...byId.values()]
            .map((entry) => ({ ...entry, name_zh: entry.name_zh || entry.name_en }))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

        if (adventureDataList.length > 0) {
            const output = {
                type: 'adventure',
                data: adventureDataList
            };
            
            const outputPath = path.join(namelistDir, 'adventurelist.json');
            await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
            console.log(`已生成 adventurelist.json 文件：${outputPath}`);
            console.log(`[prepareData] adventure 完成 (${adventureDataList.length})`);
        }
    } catch (e) {
        console.error('[splitBooks] 生成 adventure namelist 失败:', e);
        if (e instanceof Error) {
            console.error('[splitBooks] 错误堆栈:', e.stack);
        }
    }
};

/**
 * 合并同一出版物内同一 id 的重复条目。
 * 章节会被中英文内容各收集一次（zh 侧只有中文名、en 侧只有英文名），
 * 若不去重，textnamelist 会出现约 2~4 倍的重复行。
 * 仅当同 id 下标题一致（或为空）时才合并，避免误删真正的同名不同章节。
 */
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

const isCjkText = (value: string): boolean => CJK_RE.test(value);

/**
 * 从同一 id 的多条记录中挑出英文名与中文名。
 * 中文侧收集时用 title || name，未翻译的条目会把英文名塞进 name_zh，
 * 因此不能简单按集合大小判断冲突，而要按“是否含中日韩字符”归类。
 */
const pickNames = (list: TextEntry[]): { name_en: string; name_zh: string } | null => {
    const ens = [...new Set(list.map((entry) => entry.name_en).filter(Boolean))];
    const zhs = [...new Set(list.map((entry) => entry.name_zh).filter(Boolean))];

    // 含中日韩字符的视为中文名，其余视为英文名
    const zhCandidates = [...new Set([...zhs.filter(isCjkText), ...ens.filter(isCjkText)])];
    const enCandidates = [...new Set([...ens.filter((v) => !isCjkText(v)), ...zhs.filter((v) => !isCjkText(v))])];

    if (zhCandidates.length > 1 || enCandidates.length > 1) {
        return null;
    }

    return {
        name_en: enCandidates[0] || '',
        name_zh: zhCandidates[0] || enCandidates[0] || '',
    };
};

const mergeTextEntries = (entries: TextEntry[]): TextEntry[] => {
    const groups = new Map<string, TextEntry[]>();
    for (const entry of entries) {
        if (!entry.id) continue;
        const list = groups.get(entry.id);
        if (list) {
            list.push(entry);
        } else {
            groups.set(entry.id, [entry]);
        }
    }

    const resolved = new Map<string, TextEntry[]>();
    for (const [id, list] of groups) {
        const names = pickNames(list);
        if (names) {
            resolved.set(id, [{ id, ...names, link: list[0].link }]);
        } else {
            // 同 id 但中英文名互相矛盾：保留全部，避免丢信息
            resolved.set(id, list);
        }
    }

    const result: TextEntry[] = [];
    const emitted = new Set<string>();
    for (const entry of entries) {
        if (!entry.id) {
            result.push(entry);
            continue;
        }
        if (emitted.has(entry.id)) continue;
        emitted.add(entry.id);
        result.push(...resolved.get(entry.id)!);
    }
    // 并发处理出版物后条目收集顺序不稳定，按 id 排序保证输出可复现
    result.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return result;
};

const generateTextNameList = async (outputDir: string) => {
    try {
        console.log('[splitBooks] 开始生成 textnamelist.json');

        const namelistDir = path.join(outputDir, 'namelist');
        await fs.mkdir(namelistDir, { recursive: true });

        const data: Record<string, TextEntry[]> = {};
        // 按 id 排序出版物，避免并发完成顺序影响文件内容
        for (const bookId of Object.keys(textEntriesByBook).sort()) {
            data[bookId] = mergeTextEntries(textEntriesByBook[bookId]);
        }

        const output = {
            type: 'text',
            data
        };

        const outputPath = path.join(namelistDir, 'textnamelist.json');
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        console.log(`[splitBooks] 已生成 textnamelist.json 文件：${outputPath}`);

        let totalEntries = 0;
        for (const bookId of Object.keys(data)) {
            totalEntries += data[bookId].length;
        }
        console.log(`[splitBooks] textnamelist 完成 (${Object.keys(data).length} 个出版物，${totalEntries} 个条目)`);
    } catch (e) {
        console.error('[splitBooks] 生成 textnamelist.json 失败:', e);
        if (e instanceof Error) {
            console.error('[splitBooks] 错误堆栈:', e.stack);
        }
    }
};

export const splitBooks = async () => {
    try {
        console.log('[splitBooks] 开始分割书籍和冒险');

        // 同一进程内多次调用时先清空，避免 namelist 条目累积
        for (const key of Object.keys(textEntriesByBook)) {
            delete textEntriesByBook[key];
        }

        const outputDir = './output';

        const [{ en: enBooks, zh: zhBooks }, { en: enAdventures, zh: zhAdventures }] = await Promise.all([
            loadBooksJson(),
            loadAdventuresJson()
        ]);

        const bookContentsMap = new Map<string, any>();
        
        for (const book of [...enBooks, ...zhBooks]) {
            if (book.id && book.contents) {
                bookContentsMap.set(book.id, book);
            }
        }
        
        for (const adventure of [...enAdventures, ...zhAdventures]) {
            if (adventure.id && adventure.contents) {
                bookContentsMap.set(adventure.id, adventure);
            }
        }

        const bookIds = new Set<string>();
        const adventureIds = new Set<string>();

        for (const book of [...enBooks, ...zhBooks]) {
            if (book.id) {
                bookIds.add(book.id);
            }
        }

        for (const adventure of [...enAdventures, ...zhAdventures]) {
            if (adventure.id) {
                adventureIds.add(adventure.id);
            }
        }

        for (const dir of ['config/contents', 'output/contents/book', 'output/contents/adventure']) {
            try {
                const files = await fs.readdir(dir);
                for (const file of files) {
                    if (!file.endsWith('.json')) continue;
                    const id = file.replace('.json', '');
                    if (dir.includes('/adventure')) {
                        adventureIds.add(id);
                    } else {
                        bookIds.add(id);
                    }
                }
            } catch (e) {
                continue;
            }
        }

        // 同一出版物可能同时出现在 config/contents 与 output/contents，
        // 按 id 去重，且优先使用 output/contents（generateContents 会把自定义目录合并进去）。
        const tasksById = new Map<string, { id: string; filePath: string; type: 'book' | 'adventure' }>();

        for (const contentDir of ['output/contents/book', 'output/contents/adventure', 'config/contents']) {
            try {
                const files = await fs.readdir(contentDir);
                for (const file of files) {
                    if (!file.endsWith('.json')) continue;
                    const id = file.replace('.json', '');
                    if (tasksById.has(id)) continue;
                    const filePath = path.join(contentDir, file);
                    const type = adventureIds.has(id) ? 'adventure' : 'book';
                    tasksById.set(id, { id, filePath, type });
                }
            } catch (e) {
                continue;
            }
        }

        const tasks = [...tasksById.values()];

        console.log(`[splitBooks] 发现 ${tasks.length} 个出版物需要处理，开始处理...`);

        const perfEnabled = process.env.SPLIT_BOOKS_PERF === '1';
        const perfStart = Date.now();
        let perfLast = perfStart;
        const perfMark = (label: string) => {
            if (!perfEnabled) return;
            const now = Date.now();
            console.log(`[splitPerf] ${label}: ${((now - perfLast) / 1000).toFixed(2)}s`);
            perfLast = now;
        };

        // 各出版物的输出目录互不重叠，可并发处理（大量小文件写入，串行时受 I/O 延迟拖累）
        const splitConcurrency = Math.max(1, Number(process.env.SPLIT_BOOKS_CONCURRENCY) || 16);
        await runParallel(
            tasks.map((task) => ({
                id: task.id,
                fn: async () => {
                    const content = await fs.readFile(task.filePath, 'utf-8');
                    const bookData = JSON.parse(removeBOM(content));
                    // 不在外层覆盖 contents：processSingleBook 内部会判断生成目录是否带 alonepage，
                    // 再决定是否回退到 books.json / adventures.json 的目录。
                    await processSingleBook(bookData, task.type, outputDir, task.filePath, bookContentsMap, bookData);
                },
            })),
            splitConcurrency
        );
        perfMark('处理出版物');

        await generateAdventureNameList(outputDir, enAdventures, zhAdventures);
        perfMark('adventure namelist');

        await generateTextNameList(outputDir);
        perfMark('textnamelist');

        sectionTextIdMap.printStats();
        perfMark('printStats');

    } catch (e) {
        console.error('[splitBooks] 致命错误:', e);
        if (e instanceof Error) {
            console.error('[splitBooks] 错误堆栈:', e.stack);
        }
        throw e;
    }
};

// 仅当本文件被直接执行时才自动运行。
// 旧写法 `import.meta.url.endsWith('/split-books.ts')` 在 Windows 下恒为 true，
// 导致 prepareData.ts 静态 import 本模块时也会触发一次 splitBooks()，
// 与 prepareData 中显式调用的那一遍并发运行（重复写入、重复收集 namelist）。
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
    splitBooks();
}
