import { writePage } from './pageOutput.js';
import './bootstrap.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import { TagParser } from './contentGen.js';
import { runWithConcurrency } from './parallelUtils.js';
import { buildPublicationHomepage } from './bookHomepage.js';
import { getExcludedPublicationIds } from './publicationFilter.js';

const numberToChinese = (num: number): string => {
    const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    const positions = ['', '十', '百', '千'];
    
    if (num === 0) return '零';
    if (num < 10) return digits[num];
    
    let result = '';
    let hasZero = false;
    
    const str = num.toString();
    const len = str.length;
    
    for (let i = 0; i < len; i++) {
        const digit = parseInt(str[i]);
        const pos = len - 1 - i;
        
        if (digit === 0) {
            hasZero = true;
        } else {
            if (hasZero) {
                result += '零';
                hasZero = false;
            }
            result += digits[digit] + positions[pos];
        }
    }
    
    if (result.startsWith('一十')) {
        result = result.substring(1);
    }
    
    return result;
};

interface PageData {
    id: string;
    source: string;
    page: number;
    type: string;
    identifier?: number | string;
    displayName?: {
        zh?: string | null;
        en?: string | null;
    };
    zh?: {
        type?: string;
        name?: string;
        title?: string;
        ENG_name?: string;
        ENG_title?: string;
    };
    en?: {
        type?: string;
        name?: string;
        title?: string;
    };
    ordinal?: {
        type?: string;
        identifier?: number | string;
    };
    zh_name?: string;
    name?: string;
    ENG_name?: string;
}

interface ChapterHierarchy {
    id: string;
    nameZh?: string;
    nameEn?: string;
    ordinal?: {
        type?: string;
        identifier?: number | string;
    };
}

interface BookContentConfig {
    id: string;
    source?: string;
    name?: string;
    zh_name?: string;
    displayName?: {
        zh?: string;
        en?: string;
    };
    merge?: string;
    contents?: Array<{
        id: string;
        name?: string;
        zh_name?: string;
        displayName?: {
            zh?: string;
            en?: string;
        };
        contents?: Array<any>;
        headers?: Array<any>;
    }>;
}

const bookConfigs: Map<string, BookContentConfig> = new Map();
// output/contents 的原始配置：命名时优先使用其中的 displayName.zh
const outputContentsConfigs: Map<string, BookContentConfig> = new Map();
// 文件名（不含扩展名）-> 配置：目录 id 与配置 id 不一致时，章节层级仍能按目录名查到
const bookConfigByFile: Map<string, BookContentConfig> = new Map();
const writtenFiles: Map<string, string> = new Map();
// 页面写入缓冲：先收进内存（冲突判断仍在写入前同步完成），最后统一并发落盘
const pendingWrites: Array<{ filePath: string; content: string }> = [];
const pendingDirs: Set<string> = new Set();

const flushPendingWrites = async (): Promise<void> => {
    await runWithConcurrency(
        [...pendingDirs].map((dir) => async () => {
            await fs.mkdir(dir, { recursive: true });
        }),
        32
    );
    await runWithConcurrency(
        pendingWrites.map(({ filePath, content }) => async () => {
            await writePage(filePath, content);
        }),
        32
    );
    pendingDirs.clear();
    pendingWrites.length = 0;
};
const pageJsonMap: Array<{
    wikiPath: string;
    jsonPath: string;
    bookId: string;
    pageId: string;
    locale: 'zh' | 'en';
}> = [];

const loadBookConfigs = async (): Promise<void> => {
    try {
        const outputContentsDir = './output/contents';
        const types = ['book', 'adventure'];
        for (const type of types) {
            const dir = path.join(outputContentsDir, type);
            try {
                const files = await fs.readdir(dir);
                for (const file of files) {
                    if (file.endsWith('.json')) {
                        const filePath = path.join(dir, file);
                        let content = await fs.readFile(filePath, 'utf-8');
                        if (content.charCodeAt(0) === 0xFEFF) {
                            content = content.slice(1);
                        }
                        const config = JSON.parse(content);
                        if (config.id) {
                            bookConfigs.set(config.id, config);
                            outputContentsConfigs.set(config.id, config);
                        }
                        const fileId = path.basename(file, '.json');
                        if (config && fileId !== config.id) {
                            bookConfigByFile.set(fileId, config);
                        }
                    }
                }
            } catch (e) {
                console.error(`目录不存在或无法读取: ${dir}, 错误: ${e}`);
            }
        }
    } catch (error) {
        console.error(`加载输出配置目录失败: ${error}`);
    }

    const configDir = './config/contents';
    try {
        const files = await fs.readdir(configDir);
        for (const file of files) {
            if (file.endsWith('.json')) {
                const filePath = path.join(configDir, file);
                let content = await fs.readFile(filePath, 'utf-8');
                if (content.charCodeAt(0) === 0xFEFF) {
                    content = content.slice(1);
                }
                const config = JSON.parse(content);
                bookConfigs.set(config.id, config);
                const fileId = path.basename(file, '.json');
                if (fileId !== config.id) {
                    bookConfigByFile.set(fileId, config);
                }
            }
        }
    } catch (error) {
        console.error(`加载配置目录失败: ${error}`);
    }

    console.error(`配置加载完成，共 ${bookConfigs.size} 个配置`);
};

const getBookConfig = (bookId: string): BookContentConfig | undefined =>
    bookConfigs.get(bookId) || bookConfigByFile.get(bookId);

const getParentChapters = (bookId: string, pageId: string): ChapterHierarchy[] => {
    const config = getBookConfig(bookId);
    if (!config || !config.contents) {
        return [];
    }

    const pathArray: ChapterHierarchy[] = [];
    const findInContents = (contents: any[], targetId: string): boolean => {
        for (const item of contents) {
            if (item.id === targetId) {
                return true;
            }
            const children = item.contents || item.headers;
            if (children && Array.isArray(children)) {
                pathArray.push({
                    id: item.id,
                    nameZh: item.displayName?.zh || item.zh_name || item.name,
                    nameEn: item.displayName?.en || item.name,
                    ordinal: item.ordinal,
                });
                if (findInContents(children, targetId)) {
                    return true;
                }
                pathArray.pop();
            }
        }
        return false;
    };

    findInContents(config.contents, pageId);
    return pathArray;
};

const isTopLevelChapter = (bookId: string, pageId: string): boolean => {
    const config = getBookConfig(bookId);
    if (!config || !config.contents) {
        return true;
    }
    return config.contents.some(item => item.id === pageId);
};

const getBookName = (bookId: string): { zh?: string; en?: string } => {
    const outputConfig = outputContentsConfigs.get(bookId);
    const config = bookConfigs.get(bookId);
    const zh = outputConfig?.displayName?.zh
        || config?.displayName?.zh
        || outputConfig?.displayName?.en
        || config?.displayName?.en
        || config?.zh_name
        || config?.name
        || bookId;
    const en = config?.displayName?.en || outputConfig?.displayName?.en || config?.name || '';
    return { zh, en };
};

// 首页模板参数也优先使用 output/contents 的中文名，避免文件名与 |中文名= 不一致
const getHomepageConfig = (bookId: string, config: BookContentConfig | undefined): BookContentConfig | undefined => {
    const outputConfig = outputContentsConfigs.get(bookId);
    const outputZh = outputConfig?.displayName?.zh;
    if (!config || !outputZh) return config;
    return {
        ...config,
        displayName: {
            ...(config.displayName || {}),
            zh: outputZh,
        },
    };
};

const getPageNameZh = (pageData: PageData): string => {
    const nameZh = pageData.displayName?.zh || pageData.zh?.title || pageData.zh?.name || pageData.zh_name;
    if (nameZh) return nameZh;
    const nameEn = pageData.displayName?.en || pageData.en?.title || pageData.en?.name || pageData.name;
    return nameEn || pageData.id.split('|')[0];
};

const getPageNameEn = (pageData: PageData): string => {
    const nameEn = pageData.displayName?.en || pageData.en?.title || pageData.en?.name || pageData.ENG_name || pageData.name;
    if (nameEn) return nameEn;
    const nameZh = pageData.displayName?.zh || pageData.zh?.title || pageData.zh?.name || pageData.zh_name;
    return nameZh || pageData.id.split('|')[0];
};

const toNumericIdentifier = (identifier: number | string): number | null => {
    if (typeof identifier === 'number') {
        return Number.isFinite(identifier) ? identifier : null;
    }
    const text = String(identifier).trim();
    if (text === '') return null;
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
};

const buildParentPrefix = (ordinal?: { type?: string; identifier?: number | string }, isChinese: boolean = true, parentName?: string): string => {
    if (!ordinal?.type || ordinal.identifier === undefined) {
        return '';
    }

    const type = ordinal.type;
    const identifier = ordinal.identifier;

    if (parentName) {
        if (isChinese) {
            if (parentName.startsWith('第') && parentName.includes('章')) {
                return '';
            }
            if (parentName.startsWith('附录')) {
                return '';
            }
        } else {
            if (parentName.startsWith('Chapter')) {
                return '';
            }
            if (parentName.startsWith('Appendix')) {
                return '';
            }
        }
    }

    if (type === 'chapter') {
        const numericIdentifier = toNumericIdentifier(identifier);
        if (numericIdentifier !== null) {
            if (numericIdentifier === 0) return '';
            const chineseNum = numberToChinese(numericIdentifier);
            return isChinese ? `第${chineseNum}章：` : `Chapter ${numericIdentifier}: `;
        } else if (identifier !== null && identifier !== '') {
            return isChinese ? `附录${identifier}：` : `Appendix ${identifier}: `;
        }
    } else if (type === 'appendix') {
        if (typeof identifier === 'number') {
            if (identifier === 0) return '';
            const chineseNum = numberToChinese(identifier);
            return isChinese ? `附录${chineseNum}：` : `Appendix ${identifier}: `;
        } else if (identifier !== null && identifier !== '') {
            return isChinese ? `附录${identifier}：` : `Appendix ${identifier}: `;
        }
    }

    return '';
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

const buildPagePrefix = (pageData: PageData): { zhPrefix: string; enPrefix: string } => {
    let zhPrefix = '';
    let enPrefix = '';
    const type = pageData.type;
    const identifier = pageData.identifier;

    const nameZh = getPageNameZh(pageData);
    const nameEn = getPageNameEn(pageData);

    if (type === 'chapter' && identifier !== undefined) {
        const numericIdentifier = toNumericIdentifier(identifier);
        if (numericIdentifier !== null) {
            if (numericIdentifier === 0) {
                return { zhPrefix: '', enPrefix: '' };
            }
            if (hasChapterPrefixZh(nameZh)) {
                zhPrefix = '';
            } else {
                const chineseNum = numberToChinese(numericIdentifier);
                zhPrefix = `第${chineseNum}章：`;
            }
            if (hasChapterPrefixEn(nameEn)) {
                enPrefix = '';
            } else {
                enPrefix = `Chapter ${numericIdentifier}: `;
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
    } else if (type === 'appendix' && identifier !== undefined) {
        if (typeof identifier === 'number') {
            if (identifier === 0) {
                return { zhPrefix: '', enPrefix: '' };
            }
            if (hasAppendixPrefixZh(nameZh)) {
                zhPrefix = '';
            } else {
                const chineseNum = numberToChinese(identifier);
                zhPrefix = `附录${chineseNum}：`;
            }
            if (hasAppendixPrefixEn(nameEn)) {
                enPrefix = '';
            } else {
                enPrefix = `Appendix ${identifier}: `;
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

const sanitizeFileSegment = (value: string): string => {
    return value
        .replace(/\\/g, '_0_')
        .replace(/_1_/g, '_1_')
        .replace(/:/g, '_2_')
        .replace(/\*/g, '_3_')
        .replace(/"/g, '_4_')
        .replace(/</g, '_5_')
        .replace(/>/g, '_6_')
        .replace(/\|/g, '_7_')
        .replace(/\?/g, '_8_')
        .replace(/\//g, '_9_')
        .trim();
};

const queueBookPage = async (
    dir: string,
    title: string,
    content: string,
    bookId: string,
    bookNameZh: string,
    bookNameEn: string,
    isZh: boolean,
    isAdventure: boolean,
    pageId: string,
    pageNameZh: string,
    pageNameEn: string,
    jsonPath?: string
): Promise<boolean> => {
    const categoryFolder = isAdventure ? '模组' : '扩展';
    const bookName = isZh ? bookNameZh : bookNameEn;
    
    const targetDir = path.join(dir, categoryFolder, sanitizeFileSegment(bookName));

    const filePath = path.join(targetDir, `${sanitizeFileSegment(title)}.wiki`);
    const normalizedContent = `${content}\n`;
    const existing = writtenFiles.get(filePath);

    if (existing !== undefined) {
        if (existing !== normalizedContent) {
            console.error(`页面标题冲突，保留首个文件：${filePath}`);
        }
    } else {
        pendingDirs.add(targetDir);
        pendingWrites.push({ filePath, content: normalizedContent });
        writtenFiles.set(filePath, normalizedContent);
        
        if (jsonPath && !content.startsWith('#重定向')) {
            const baseDir = path.normalize(dir);
            const normalizedFilePath = path.normalize(filePath);
            let relativeWikiPath = normalizedFilePath.replace(baseDir + path.sep, '');
            if (relativeWikiPath === normalizedFilePath) {
                relativeWikiPath = normalizedFilePath.replace(path.basename(baseDir) + path.sep, '');
            }
            relativeWikiPath = relativeWikiPath.replace(/\\/g, '/');
            pageJsonMap.push({
                wikiPath: relativeWikiPath,
                jsonPath: jsonPath,
                bookId,
                pageId,
                locale: isZh ? 'zh' : 'en'
            });
        }
    }

    const finalBookNameZh = bookNameZh || bookNameEn;
    const finalBookNameEn = bookNameEn || bookNameZh;
    const escapedTitle = title.replace(/_1_/g, '/');
    
    let redirectTarget = '';
    if (pageNameZh) {
        redirectTarget = `${sanitizeFileSegment(finalBookNameZh)}/${escapedTitle}`;
    } else if (pageNameEn) {
        redirectTarget = `${sanitizeFileSegment(finalBookNameEn)}/${escapedTitle}`;
    }

    if (redirectTarget) {
        const idDir = path.join(dir, categoryFolder, sanitizeFileSegment(bookId));
        
        const idFilePath = path.join(idDir, `${sanitizeFileSegment(pageId)}.wiki`);
        const idContent = `#重定向[[${redirectTarget}]]\n`;
        const existingIdFile = writtenFiles.get(idFilePath);
        
        if (existingIdFile === undefined) {
            pendingDirs.add(idDir);
            pendingWrites.push({ filePath: idFilePath, content: idContent });
            writtenFiles.set(idFilePath, idContent);
        }
    }

    return true;
};

const processBook = async (bookDir: string, bookId: string, isAdventure: boolean = false): Promise<{ zhCount: number; enCount: number }> => {
    let zhCount = 0;
    let enCount = 0;

    try {
        const files = await fs.readdir(bookDir);
        const bookName = getBookName(bookId);

        const chapters = files.filter(file => file.endsWith('.json'));
        for (let i = 0; i < chapters.length; i += 32) {
            const batch = await Promise.all(chapters.slice(i, i + 32).map(async file => ({
                file, content: await fs.readFile(path.join(bookDir, file), 'utf-8'),
            })));
            for (const { file, content } of batch) {
                const pageData = JSON.parse(content) as PageData;

                const pageId = pageData.id.split('|')[0];
                const isTopLevel = isTopLevelChapter(bookId, pageId);
                const parentChapters = getParentChapters(bookId, pageId);

                const { zhPrefix, enPrefix } = buildPagePrefix(pageData);
                const baseNameZh = getPageNameZh(pageData);
                const baseNameEn = getPageNameEn(pageData);

                let fullNameZh = zhPrefix + baseNameZh;
                let fullNameEn = enPrefix + baseNameEn;

                if (!isTopLevel && parentChapters.length > 0) {
                    const parentPartsZh: string[] = [];
                    const parentPartsEn: string[] = [];

                    for (const parent of parentChapters) {
                        const parentZhPrefix = buildParentPrefix(parent.ordinal, true, parent.nameZh);
                        const parentEnPrefix = buildParentPrefix(parent.ordinal, false, parent.nameEn);
                        
                        if (parent.nameZh) {
                            parentPartsZh.push(parentZhPrefix + parent.nameZh);
                        }
                        if (parent.nameEn) {
                            parentPartsEn.push(parentEnPrefix + parent.nameEn);
                        }
                    }

                    fullNameZh = [...parentPartsZh, fullNameZh].join('_1_');
                    fullNameEn = [...parentPartsEn, fullNameEn].join('_1_');
                }

                const relativeJsonPath = isAdventure ? `adventure/${bookId}/${file}` : `book/${bookId}/${file}`;

                if (pageData.zh || pageData.displayName?.zh) {
                    const zhContent = `{{内容|${pageId}|${bookId}|zh}}`;
                    if (await queueBookPage(
                        './output_page',
                        fullNameZh,
                        zhContent,
                        bookId,
                        bookName.zh || bookId,
                        bookName.en || bookId,
                        true,
                        isAdventure,
                        pageId,
                        baseNameZh,
                        baseNameEn,
                        relativeJsonPath
                    )) {
                        zhCount++;
                    }
                }

                if (pageData.en || pageData.displayName?.en) {
                    const enContent = `{{内容|${pageId}|${bookId}|en}}`;
                    if (await queueBookPage(
                        './output_page',
                        fullNameEn,
                        enContent,
                        bookId,
                        bookName.zh || bookId,
                        bookName.en || bookId,
                        false,
                        isAdventure,
                        pageId,
                        baseNameZh,
                        baseNameEn,
                        relativeJsonPath
                    )) {
                        enCount++;
                    }
                }
            }
        }
    } catch (error) {
        console.error(`处理书籍 ${bookId} 失败: ${error}`);
    }

    return { zhCount, enCount };
};

const processAdventure = async (adventureDir: string, bookId: string): Promise<{ zhCount: number; enCount: number }> => {
    return processBook(adventureDir, bookId, true);
};

const generatePublicationHomepages = async (): Promise<void> => {
    const homepageDir = './output_page/出版物首页';
    await fs.mkdir(homepageDir, { recursive: true });
    const writtenHomepage = new Set<string>();
    // Sources.json 里的名字与首页标题不一致时，补一条重定向，避免按来源名找不到页面
    const sourceEntries: Record<string, { name_zh?: string; name_en?: string }> = {};
    try {
        const raw = await fs.readFile('./output/namelist/Sources.json', 'utf-8');
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
        Object.assign(sourceEntries, parsed.data || {});
    } catch {
        // 没有 Sources.json 时只生成首页本身
    }
    const aliasRedirects = new Map<string, string>();

    const excludedForHomepage = getExcludedPublicationIds();
    for (const [bookId, config] of bookConfigs) {
        if (excludedForHomepage.has(bookId)) continue;
        const bookName = getBookName(bookId);
        const nameZh = bookName.zh || bookId;
        const nameEn = bookName.en || bookId;
        const homepageConfig = getHomepageConfig(bookId, config);

        if (nameZh) {
            const zhFilePath = path.join(homepageDir, `${sanitizeFileSegment(nameZh)}.wiki`);
            writtenHomepage.add(zhFilePath);
            let zhContent: string;
            const mergeTarget = config?.merge ? bookConfigs.get(String(config.merge)) : null;
            if (mergeTarget) {
                const targetConfig = getHomepageConfig(String(config.merge), mergeTarget);
                const targetZh = targetConfig?.displayName?.zh || targetConfig?.displayName?.en || String(config.merge);
                zhContent = `#重定向[[${targetZh}]]\n`;
            } else {
                zhContent = await buildPublicationHomepage(bookId, homepageConfig);
            }
            
            if (!writtenFiles.has(zhFilePath)) {
                await writePage(zhFilePath, zhContent);
                writtenFiles.set(zhFilePath, zhContent);
            }

            // 只按「出版物自己的 id」补别名，避免同一来源下的子模组互相覆盖
            const sourceEntry = sourceEntries[bookId];
            for (const aliasName of [sourceEntry?.name_zh, sourceEntry?.name_en]) {
                if (!aliasName || aliasName === nameZh || aliasName === nameEn) continue;
                const aliasPath = path.join(homepageDir, `${sanitizeFileSegment(aliasName)}.wiki`);
                aliasRedirects.set(aliasPath, `#重定向[[${nameZh}]]\n`);
            }
            // 来源代码与目录 id 不一致时（如 HoBGCN / HoBGCN-1），来源代码本身没有首页，补一条重定向
            const sourceCode = config?.source ? String(config.source) : '';
            if (sourceCode && sourceCode !== bookId && !bookConfigs.has(sourceCode)) {
                const sourceCodePath = path.join(homepageDir, `${sanitizeFileSegment(sourceCode)}.wiki`);
                aliasRedirects.set(sourceCodePath, `#重定向[[${nameZh}]]\n`);
            }
        }

        if (nameEn && nameEn !== nameZh) {
            const enFilePath = path.join(homepageDir, `${sanitizeFileSegment(nameEn)}.wiki`);
            writtenHomepage.add(enFilePath);
            const mergeTargetEn = config?.merge ? bookConfigs.get(String(config.merge)) : null;
            const enTarget = mergeTargetEn ? (mergeTargetEn?.displayName?.zh || mergeTargetEn?.displayName?.en || String(config.merge)) : (nameZh || nameEn);
            const enContent = `#重定向[[${enTarget}]]\n`;
            
            if (!writtenFiles.has(enFilePath)) {
                await writePage(enFilePath, enContent);
                writtenFiles.set(enFilePath, enContent);
            }
        }

        if (bookId && bookId !== nameZh && bookId !== nameEn) {
            const idFilePath = path.join(homepageDir, `${sanitizeFileSegment(bookId)}.wiki`);
            writtenHomepage.add(idFilePath);
            const mergeTargetId = config?.merge ? bookConfigs.get(String(config.merge)) : null;
            const idTarget = mergeTargetId ? (mergeTargetId?.displayName?.zh || mergeTargetId?.displayName?.en || String(config.merge)) : (nameZh || nameEn || bookId);
            const idContent = `#重定向[[${idTarget}]]\n`;
            
            if (!writtenFiles.has(idFilePath)) {
                await writePage(idFilePath, idContent);
                writtenFiles.set(idFilePath, idContent);
            }
        }
    }

    for (const [aliasPath, aliasContent] of aliasRedirects) {
        if (writtenHomepage.has(aliasPath) || writtenFiles.has(aliasPath)) continue;
        await writePage(aliasPath, aliasContent);
        writtenFiles.set(aliasPath, aliasContent);
        writtenHomepage.add(aliasPath);
    }

    let removedHomepage = 0;
    try {
        for (const file of await fs.readdir(homepageDir)) {
            if (!file.endsWith('.wiki')) continue;
            const filePath = path.join(homepageDir, file);
            if (!writtenHomepage.has(filePath)) {
                await fs.rm(filePath, { force: true });
                removedHomepage++;
            }
        }
    } catch {
        // 忽略清理错误
    }
    if (removedHomepage > 0) {
        console.error(`清理过期出版物首页: ${removedHomepage} 个`);
    }
    console.error(`生成出版物首页完成，共 ${bookConfigs.size} 个出版物`);
};

const generateAll = async (): Promise<{
    totalZh: number;
    totalEn: number;
    processedBooks: number;
    processedAdventures: number;
}> => {
    let totalZh = 0;
    let totalEn = 0;
    let processedBooks = 0;
    let processedAdventures = 0;

    console.error('开始加载配置...');
    await loadBookConfigs();
    console.error('配置加载完成！');

    const excludedIds = getExcludedPublicationIds();
    const booksDir = './output/book';
    try {
        const bookDirs = (await fs.readdir(booksDir)).filter((id) => !excludedIds.has(id));
        for (const bookDirName of bookDirs) {
            const bookDir = path.join(booksDir, bookDirName);
            try {
                const stat = await fs.stat(bookDir);
                if (stat.isDirectory()) {
                    const bookId = bookDirName;
                    const { zhCount, enCount } = await processBook(bookDir, bookId);
                    totalZh += zhCount;
                    totalEn += enCount;
                    processedBooks++;
                }
            } catch (error) {
                console.error(`处理书籍目录失败: ${error}`);
            }
        }
    } catch (error) {
        console.error(`读取书籍目录失败: ${error}`);
    }

    const adventuresDir = './output/adventure';
    try {
        const adventureDirs = (await fs.readdir(adventuresDir)).filter((id) => !excludedIds.has(id));
        for (const adventureDirName of adventureDirs) {
            const adventureDir = path.join(adventuresDir, adventureDirName);
            try {
                const stat = await fs.stat(adventureDir);
                if (stat.isDirectory()) {
                    const bookId = adventureDirName;
                    const { zhCount, enCount } = await processBook(adventureDir, bookId, true);
                    totalZh += zhCount;
                    totalEn += enCount;
                    processedAdventures++;
                }
            } catch (error) {
                console.error(`处理冒险目录失败: ${error}`);
            }
        }
    } catch (error) {
        console.error(`读取冒险目录失败: ${error}`);
    }

    await generatePublicationHomepages();

    await flushPendingWrites();

    return {
        totalZh,
        totalEn,
        processedBooks,
        processedAdventures,
    };
};


const generateContentsListPage = async (): Promise<void> => {
    const contentsDir = path.join('./output', 'contents');

    // 来源类型（partnered / homebrew / book / adventure）来自 Sources.json
    let sourceTypes: Record<string, string> = {};
    try {
        const raw = await fs.readFile('./output/namelist/Sources.json', 'utf-8');
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
        sourceTypes = parsed.data || {};
    } catch {
        sourceTypes = {};
    }
    const typeOf = (id: string): string => {
        const entry = (sourceTypes as any)[id];
        return entry && typeof entry.type === 'string' ? entry.type : '';
    };

    const readGroup = async (sub: 'book' | 'adventure') => {
        const dir = path.join(contentsDir, sub);
        let files: string[] = [];
        try {
            files = (await fs.readdir(dir)).filter(file => file.endsWith('.json'));
        } catch {
            return [];
        }
        const rows: { id: string; zh: string; en: string; order: number; dataType: string; stype: string }[] = [];
        for (const file of files) {
            const id = path.basename(file, '.json');
            try {
                const raw = await fs.readFile(path.join(dir, file), 'utf-8');
                const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
                const displayName = data.displayName || {};
                rows.push({
                    id,
                    zh: displayName.zh || displayName.en || id,
                    en: displayName.en || '',
                    order: typeof data.order === 'number' ? data.order : 9999,
                    dataType: data.dataType || sub,
                    stype: typeOf(id),
                });
            } catch {
                rows.push({ id, zh: id, en: '', order: 9999, dataType: sub, stype: typeOf(id) });
            }
        }
        return rows.sort((a, b) => (a.order - b.order) || a.zh.localeCompare(b.zh, 'zh-Hans-CN'));
    };

    const books = await readGroup('book');
    const adventures = await readGroup('adventure');
    const isPartnered = (row: { stype: string }) => row.stype === 'partnered';
    const isHomebrew = (row: { stype: string }) => row.stype === 'homebrew';

    const linkOf = (row: { id: string; dataType: string }) =>
        `[[Data:contents/${row.dataType === 'adventure' ? 'adventure' : 'book'}/${row.id}.json]]`;

    const lines: string[] = [];
	lines.push('__TOC__');
    for (const row of books.filter(row => !isPartnered(row) && !isHomebrew(row))) {
        lines.push(`* ${row.zh}：${linkOf(row)}`);
    }
    const normalAdventures = adventures.filter(row => !isPartnered(row) && !isHomebrew(row));
    if (normalAdventures.length > 0) {
        lines.push('== 模组目录 ==');
        for (const row of normalAdventures) {
            lines.push(`* ${row.zh}：${linkOf(row)}`);
        }
    }
    const partnered = [...books, ...adventures].filter(isPartnered);
    if (partnered.length > 0) {
        lines.push('== 合作方资源 ==');
        for (const row of partnered) {
            lines.push(`* ${row.zh}：${linkOf(row)}`);
        }
    }
    const homebrew = [...books, ...adventures].filter(isHomebrew);
    if (homebrew.length > 0) {
        lines.push('== 自制资源 ==');
        for (const row of homebrew) {
            lines.push(`* ${row.zh}：${linkOf(row)}`);
        }
    }

    const outputPath = path.join('./output_page', '目录列表.wiki');
    await writePage(outputPath, lines.join('\n') + '\n');
    console.log(
        `已生成 ${outputPath}，记录了 ${books.length} 本书、${adventures.length} 本模组` +
        `（合作方 ${partnered.length}、自制 ${homebrew.length}）`
    );
};

const main = async () => {
    console.log('开始生成书籍和冒险页面...');
    try {
        if (process.argv.includes('--homepages-only')) {
            await loadBookConfigs();
            await generatePublicationHomepages();
            await flushPendingWrites();
            return;
        }
        const result = await generateAll();
        console.log(`生成完成！中文: ${result.totalZh}，英文: ${result.totalEn}`);
        console.log(`处理书籍: ${result.processedBooks}，处理冒险: ${result.processedAdventures}`);

        const wikiPageMapPath = './output/_json-page-wiki.json';
        let wikiPageMap: any[] = [];
        try {
            const content = await fs.readFile(wikiPageMapPath, 'utf-8');
            wikiPageMap = JSON.parse(content);
            console.log(`读取 wiki 页面映射 ${wikiPageMapPath}，${wikiPageMap.length} 个条目`);
        } catch {
            console.log(`未找到 ${wikiPageMapPath}，跳过合并`);
        }

        const mergedMap = [...wikiPageMap, ...pageJsonMap];
        const jsonPageOutputPath = './output/json-page.json';
        await fs.writeFile(jsonPageOutputPath, JSON.stringify(mergedMap, null, 2), 'utf-8');
        console.log(`已生成 ${jsonPageOutputPath}，记录了 ${mergedMap.length} 个页面映射`);

        // 根据 replace-logs.json 记录本次有更新/新增的 json 文件，筛选出对应重新生成的 wiki 页面
        const replaceLogsPath = './output/replace-logs.json';
        let changedJsonPaths = new Set<string>();
        try {
            const logsContent = await fs.readFile(replaceLogsPath, 'utf-8');
            const logs = JSON.parse(logsContent);
            const changedFiles = logs.changedOutputFiles;
            if (Array.isArray(changedFiles)) {
                for (const item of changedFiles) {
                    if (item && typeof item.filePath === 'string') {
                        changedJsonPaths.add(item.filePath);
                    }
                }
            }
        } catch {
            console.log(`未找到 ${replaceLogsPath}，跳过更新 wiki 文件清单生成`);
        }

        // 即使本次没有变更也写出文件，避免下游读到上一次运行遗留的 updated-wiki-files.json
        // （prepareData --page 会先删除整个 output_page 目录，缺失文件同样会让上传脚本报错）
        const updatedWikiFiles = mergedMap.filter((entry) => entry && changedJsonPaths.has(entry.jsonPath)).map((entry) => ({
            wikiPath: entry.wikiPath,
            jsonPath: entry.jsonPath,
            pageId: entry.pageId,
            bookId: entry.bookId,
            locale: entry.locale,
        })).sort((a, b) => a.wikiPath.localeCompare(b.wikiPath));

        const updatedWikiOutputPath = './output_page/updated-wiki-files.json';
        await writePage(updatedWikiOutputPath, JSON.stringify({
            generatedAt: new Date().toISOString(),
            count: updatedWikiFiles.length,
            wikiFiles: updatedWikiFiles,
        }, null, 2));
        console.log(`已生成 ${updatedWikiOutputPath}，记录了 ${updatedWikiFiles.length} 个更新或新增的 wiki 文件`);

        await generateContentsListPage();
    } catch (error) {
        console.error('生成页面失败:', error);
        process.exit(1);
    }
};

await main();
