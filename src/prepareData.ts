import './bootstrap.js';
import { beginPages, finishPages, isBuildingPages } from './pageOutput.js';
import { runWithConcurrency } from './parallelUtils.js';
import { isRules2024Source } from './rules2024.js';
import {
    BookContents,
    BookFile,
    BookFileEntry,
    BookHeader,
    WikiBookData,
    WikiBookEntry,
} from './types/books';
import { promises as fs } from 'fs';
import { createHash } from 'crypto';
import path from 'path';
import chalk from 'chalk';

// 全局错误处理：捕获未处理的 Promise 拒绝和异常
process.on('unhandledRejection', (reason: any) => {
    console.error('[Unhandled Rejection]', reason);
    process.exit(1);
});

process.on('uncaughtException', (error: Error) => {
    console.error('[Uncaught Exception]', error);
    process.exit(1);
});
import { FeatFile, FeatFileEntry, WikiFeatData, WikiFeatEntry } from './types/feat';
import {
    ItemBaseFile,
    ItemFile,
    ItemFileEntry,
    ItemFluffContent,
    ItemFluffEntry,
    ItemFluffFile,
    ItemGroup,
    ItemMastery,
    MagicVariantEntry,
    MagicVariantFile,
    MagicVariantRequire,
    ItemProperty,
    ItemType,
    WikiItemData,
    WikiItemMasteryData,
    WikiItemPropertyData,
    WikiItemTypeData,
} from './types/items';
import { parseContent, tagParser } from './contentGen.js';
import config, { mwUtil } from './config.js';
import {
    buildGroupedBlock,
    classifyI18nKeys,
    getEnglishOnlyKeys,
    i18nKeyRules,
    splitRecordByI18n,
} from './i18n.js';
import * as XSLX from 'xlsx';
import {
    SpellClassEntry,
    SpellFile,
    SpellFileEntry,
    SpellFluffContent,
    SpellFluffEntry,
    SpellFluffFile,
    WikiSpellData,
} from './types/spells';
import {
    MonsterFile,
    MonsterFileEntry,
    MonsterFluffEntry,
    MonsterFluffFile,
    WikiBestiaryData,
} from './types/bestiary';
import {
    getBestiaryId,
    normalizeMonsterReferenceSources,
    resolveMonsterFluffContent,
    splitBestiaryRecord,
} from './bestiaryUtils.js';
import { WikiPageGenerator } from './wikiPageGenerator.js';
import { genericProfiles } from './exporters/profiles.js';
import { runGenericFileExporter } from './exporters/genericFileExporter.js';
import { runAdventureExporter } from './exporters/adventureExporter.js';
import { runRaceExporter } from './exporters/raceExporter.js';
import { runBackgroundExporter } from './exporters/backgroundExporter.js';
import { runHazardExporter } from './exporters/hazardExporter.js';
import { runTrapExporter } from './exporters/trapExporter.js';
import { runClassExporter } from './exporters/classExporter.js';
import { runSpellExporter } from './exporters/spellExporter.js';
import { runBestiaryExporter } from './exporters/bestiaryExporter.js';
import { runItemExporter } from './exporters/itemExporter.js';
import { runFeatExporter } from './exporters/featExporter.js';
import { buildReprintInfo, escapeFileName, loadSubraceReplacementByNameMap, sectionTextIdMap, SubraceReplacement } from './exporters/shared.js';
import { normalizeEntityJson } from './placeholderTags.js';
import { generateContents } from './generate-contents.js';
import { pushAll } from './arrayUtils.js';
import { transformOutputJson } from './entryTransforms.js';
import { splitBooks } from './split-books.js';
import { isHomebrewMode, isPartneredMode, mergeHomebrewBilingual, loadHomebrewByKeys, mergeHomebrewData, HOMEBREW_FILE_MAP, collectHomebrewItemSources, isHomebrewSource, isPartneredSource, collectNonPartneredSourceIds } from './homebrewLoader.js';
import { namelistRegistry } from './namelistRegistry.js';

interface InputChangedArray {
    name: string;
    type: 'added' | 'modified' | 'removed';
    count?: number;
    changedUids?: string[];
    addedUids?: string[];
    removedUids?: string[];
}

interface InputChangedFile {
    filePath: string;
    locale: 'zh' | 'en';
    status: 'added' | 'modified' | 'deleted';
    changedArrays: InputChangedArray[];
}

interface InputReplaceLogs {
    commit: {
        hash: string;
        message: string;
        author: string;
        date: string;
    };
    previousCommit: {
        hash: string;
        message: string;
        author: string;
        date: string;
    };
    changedFiles: InputChangedFile[];
    generatedAt: string;
}

interface InputHomebrewReplaceLogs {
    en?: {
        commit?: { hash: string; message: string; author: string; date: string };
        previousCommit?: { hash: string; message: string; author: string; date: string };
        changedFiles?: InputChangedFile[];
        generatedAt?: string;
    };
    zh?: {
        commit?: { hash: string; message: string; author: string; date: string };
        previousCommit?: { hash: string; message: string; author: string; date: string };
        changedFiles?: InputChangedFile[];
        generatedAt?: string;
    };
    generatedAt?: string;
}

interface OutputChangedFile {
    filePath: string;
    dataType: string;
    source: string;
}

interface OutputReplaceLogs {
    inputCommit: string;
    inputCommitMessage: string;
    changedOutputFiles: OutputChangedFile[];
    generatedAt: string;
}

let inputReplaceLogs: InputReplaceLogs | null = null;
let changedUidsSet: Set<string> | null = null;
let changedHomebrewSources: Set<string> | null = null;
const changedOutputFiles: OutputChangedFile[] = [];

const getCommonParentDir = (path1: string, path2: string): string => {
    const dir1 = path.dirname(path1);
    const dir2 = path.dirname(path2);
    const parts1 = dir1.split(/[\\/]/);
    const parts2 = dir2.split(/[\\/]/);
    const commonParts: string[] = [];
    const minLength = Math.min(parts1.length, parts2.length);
    for (let i = 0; i < minLength; i++) {
        if (parts1[i] === parts2[i]) {
            commonParts.push(parts1[i]);
        } else {
            break;
        }
    }
    return commonParts.length > 0 ? commonParts.join('/') : dir1;
};

const inputArrayToCollectionMap: Record<string, string> = {
    'items-base.json:itemProperty': 'itemProperty',
    'items-base.json:itemType': 'itemType',
    'items-base.json:itemMastery': 'itemMastery',
    'items-base.json:itemEntry': 'itemEntry',
    'items-base.json:itemTypeAdditionalEntries': 'itemTypeAdditionalEntries',
    'books.json:book': 'book',
    'feats.json:feat': 'feat',
    'spells.json:spell': 'spell',
};

const buildChangedUidsSet = (logs: InputReplaceLogs): Set<string> => {
    const uidSet = new Set<string>();
    for (const file of logs.changedFiles) {
        for (const arr of file.changedArrays) {
            if (arr.changedUids) {
                for (const uid of arr.changedUids) {
                    uidSet.add(uid);
                }
            }
            if (arr.addedUids) {
                for (const uid of arr.addedUids) {
                    uidSet.add(uid);
                }
            }
            if (arr.removedUids) {
                for (const uid of arr.removedUids) {
                    uidSet.add(uid);
                }
            }
            const mapKey = `${file.filePath}:${arr.name}`;
            const collectionName = inputArrayToCollectionMap[mapKey];
            if (collectionName) {
                uidSet.add(`__collection__:${collectionName}`);
            }
            if (!arr.changedUids && !arr.addedUids && !arr.removedUids) {
                uidSet.add(`__file__:${file.filePath}:${arr.name}`);
            }
        }
    }
    return uidSet;
};

const loadInputReplaceLogs = async (): Promise<void> => {
    const commonParentDir = getCommonParentDir(config.DATA_ZH_DIR, config.DATA_EN_DIR);
    const inputPath = path.join(commonParentDir, 'replace-logs.json');
    try {
        const content = await fs.readFile(inputPath, 'utf-8');
        const parsed = JSON.parse(content) as InputReplaceLogs;
        inputReplaceLogs = parsed;
        changedUidsSet = buildChangedUidsSet(parsed);
        console.log(chalk.cyan(`[prepareData] 已加载 ${inputPath}，检测到 ${parsed.changedFiles.length} 个变更文件，${changedUidsSet.size} 个变更 UID`));
    } catch {
        inputReplaceLogs = null;
        changedUidsSet = null;
        console.log(chalk.cyan(`[prepareData] 未找到 ${inputPath}，跳过变更跟踪`));
    }
};

const readHomebrewChangedFile = async (baseDir: string, relativePath: string): Promise<Record<string, any> | null> => {
    const normalized = relativePath.replace(/\\/g, '/');
    const filePath = path.join(baseDir, ...normalized.split('/'));
    try {
        const content = await fs.readFile(filePath, 'utf-8');
        return JSON.parse(content) as Record<string, any>;
    } catch {
        return null;
    }
};

const extractSourceIdsFromHomebrewFile = (data: Record<string, any>): string[] => {
    const ids = new Set<string>();
    const metaSources = data._meta?.sources;
    if (Array.isArray(metaSources)) {
        for (const s of metaSources) {
            if (s?.json) ids.add(String(s.json));
        }
    }
    for (const [key, value] of Object.entries(data)) {
        if (key.startsWith('_') || key.startsWith('$')) continue;
        if (!Array.isArray(value)) continue;
        for (const item of value) {
            if (!item || typeof item !== 'object') continue;
            if (item.source) ids.add(String(item.source));
            // adventure / book 的输出目录使用条目的 id 作为目录名
            if ((key === 'adventure' || key === 'book') && item.id) ids.add(String(item.id));
        }
    }
    return [...ids];
};

const buildChangedHomebrewSources = async (logs: InputHomebrewReplaceLogs): Promise<Set<string>> => {
    const sources = new Set<string>();
    const addSource = (id: string): void => {
        if (!id) return;
        sources.add(id);
        sources.add(escapeFileName(id));
    };

    const files = new Set<string>();
    for (const f of logs.en?.changedFiles ?? []) files.add(f.filePath);
    for (const f of logs.zh?.changedFiles ?? []) files.add(f.filePath);

    for (const filePath of files) {
        const normalized = filePath.replace(/\\/g, '/');
        // 跳过自动生成的索引与元数据文件，它们不对应任何数据来源
        if (normalized.startsWith('_generated/') || normalized.startsWith('_meta/')) continue;
        if (normalized.endsWith('_all.json')) continue;
        if (!normalized.endsWith('.json')) continue;

        const [enData, zhData] = await Promise.all([
            readHomebrewChangedFile(config.HOMEBREW_EN_DIR, normalized),
            readHomebrewChangedFile(config.HOMEBREW_ZH_DIR, normalized),
        ]);

        let extracted = 0;
        for (const data of [enData, zhData]) {
            if (!data) continue;
            for (const id of extractSourceIdsFromHomebrewFile(data)) {
                addSource(id);
                extracted++;
            }
        }

        if (extracted === 0) {
            // 文件不存在（可能已被删除），退化为用文件名近似匹配
            const base = normalized.split('/').pop();
            if (base) addSource(base.slice(0, -'.json'.length));
        }
    }

    return sources;
};

const loadInputHomebrewReplaceLogs = async (): Promise<void> => {
    const commonParentDir = getCommonParentDir(config.DATA_ZH_DIR, config.DATA_EN_DIR);
    const inputPath = path.join(commonParentDir, 'replace-logs-homebrew.json');
    try {
        const content = await fs.readFile(inputPath, 'utf-8');
        const parsed = JSON.parse(content) as InputHomebrewReplaceLogs;
        changedHomebrewSources = await buildChangedHomebrewSources(parsed);
        const changedFileCount = (parsed.en?.changedFiles?.length ?? 0) + (parsed.zh?.changedFiles?.length ?? 0);
        console.log(chalk.cyan(`[prepareData] 已加载 ${inputPath}，检测到 ${changedFileCount} 个变更文件，${changedHomebrewSources.size} 个变更来源`));
    } catch {
        changedHomebrewSources = null;
        console.log(chalk.cyan(`[prepareData] 未找到 ${inputPath}，跳过 homebrew 变更跟踪`));
    }
};

const isUidChanged = (uid: string): boolean => {
    if (!inputReplaceLogs || !changedUidsSet) return false;
    return changedUidsSet.has(uid);
};

const registerChangedOutputFile = (filePath: string, dataType: string, source: string): void => {
    const existingIndex = changedOutputFiles.findIndex(f => f.filePath === filePath);
    if (existingIndex === -1) {
        changedOutputFiles.push({ filePath, dataType, source });
    }
};

const trackOutputFile = (filePath: string, dataType: string, source: string, uid?: string): void => {
    if (!inputReplaceLogs) return;

    if (uid !== undefined && uid !== '__collection__') {
        if (!isUidChanged(uid)) {
            return;
        }
    } else if (uid === '__collection__') {
        if (!isUidChanged(`__collection__:${dataType}`)) {
            return;
        }
    }

    registerChangedOutputFile(filePath, dataType, source);
};

const collectChangedHomebrewOutputFiles = async (): Promise<void> => {
    if (!changedHomebrewSources || changedHomebrewSources.size === 0) return;

    const outputRoot = './output';
    let topDirs: string[] = [];
    try {
        topDirs = (await fs.readdir(outputRoot)).filter(name => !name.startsWith('.'));
    } catch {
        return;
    }

    for (const top of topDirs) {
        const topPath = path.join(outputRoot, top);
        try {
            if (!(await fs.stat(topPath)).isDirectory()) continue;
        } catch {
            continue;
        }

        let entries: string[] = [];
        try {
            entries = await fs.readdir(topPath);
        } catch {
            continue;
        }

        // 一层：output/<type>/<sourceId>/... （管理器、通用导出器、adventure/book 页面输出）
        for (const entry of entries) {
            if (!changedHomebrewSources.has(entry)) continue;
            const sourcePath = path.join(topPath, entry);
            try {
                if (!(await fs.stat(sourcePath)).isDirectory()) continue;
                const files = await fs.readdir(sourcePath);
                for (const file of files) {
                    if (!file.endsWith('.json')) continue;
                    registerChangedOutputFile(`${top}/${entry}/${file}`, top, entry);
                }
            } catch {
                continue;
            }
        }

        // 二层：output/contents/<book|adventure>/<id>.json
        for (const entry of entries) {
            const subPath = path.join(topPath, entry);
            try {
                if (!(await fs.stat(subPath)).isDirectory()) continue;
                const subFiles = await fs.readdir(subPath);
                for (const file of subFiles) {
                    if (!file.endsWith('.json')) continue;
                    const id = file.slice(0, -'.json'.length);
                    if (changedHomebrewSources.has(id)) {
                        registerChangedOutputFile(`${top}/${entry}/${file}`, top, id);
                    }
                }
            } catch {
                continue;
            }
        }
    }
};

/**
 * 官方 adventure/book 的章节输出由 split-books.ts 生成，该模块从不调用 trackOutputFile，
 * 因此这些文件不会进入 output/replace-logs.json。
 * input/replace-logs.json 中章节级变更 UID 形如 `章节id|出版物id`（如 `0a6|AUD`），
 * 与 output/{book,adventure}/<出版物id>/<章节id>.json 内的 id 完全对应，
 * 这里据此只登记真正发生变更的章节文件（不做整本书的粗粒度标记）。
 */
const collectChangedBookChapterOutputFiles = async (): Promise<void> => {
    if (!inputReplaceLogs) return;

    /** 出版物 id（小写） -> 变更的章节 UID 集合 */
    const changedSections = new Map<string, Set<string>>();
    /** 无法定位到章节、只能整体标记的出版物 id（小写） */
    const wholeBooks = new Set<string>();

    for (const file of inputReplaceLogs.changedFiles || []) {
        const filePath = String(file.filePath || '').replace(/\\/g, '/');
        // 只处理 book/book-xxx.json 与 adventure/adventure-xxx.json（章节内容文件）
        const chapterMatch = /^(?:book|adventure)\/(?:book|adventure)-(.+)\.json$/i.exec(filePath);
        if (!chapterMatch) continue;

        const bookIdLower = chapterMatch[1].toLowerCase();
        for (const arr of file.changedArrays || []) {
            const uids = [...(arr.changedUids || []), ...(arr.addedUids || []), ...(arr.removedUids || [])];
            if (uids.length === 0) {
                // 只有数组级/文件级变更（如 content），无法精确到章节，整体标记
                wholeBooks.add(bookIdLower);
                continue;
            }
            let set = changedSections.get(bookIdLower);
            if (!set) {
                set = new Set<string>();
                changedSections.set(bookIdLower, set);
            }
            for (const uid of uids) {
                if (uid.includes('|')) set.add(uid);
            }
        }
    }

    if (changedSections.size === 0 && wholeBooks.size === 0) return;

    for (const bookType of ['book', 'adventure'] as const) {
        const rootDir = path.join('./output', bookType);
        let dirs: string[];
        try {
            dirs = await fs.readdir(rootDir);
        } catch {
            continue;
        }

        for (const dir of dirs) {
            const dirLower = dir.toLowerCase();
            const isWholeBook = wholeBooks.has(dirLower);
            const sectionUids = changedSections.get(dirLower);
            if (!isWholeBook && !sectionUids) continue;

            const absoluteDir = path.join(rootDir, dir);
            let files: string[];
            try {
                files = await fs.readdir(absoluteDir);
            } catch {
                continue;
            }

            // 输出文件名由章节 id 经 escapeFileName 得到，可直接比对文件名，
            // 避免为 1 万多个章节文件逐个读取 + JSON.parse（约 1~2s）。
            const expectedFileNames = sectionUids
                ? new Set([...sectionUids].map((uid) => `${escapeFileName(uid.slice(0, uid.indexOf('|')))}.json`))
                : null;

            for (const fileName of files) {
                if (!fileName.endsWith('.json')) continue;
                const relativePath = `${bookType}/${dir}/${fileName}`;

                if (isWholeBook) {
                    registerChangedOutputFile(relativePath, bookType, dir);
                    continue;
                }

                if (expectedFileNames?.has(fileName)) {
                    registerChangedOutputFile(relativePath, bookType, dir);
                }
            }
        }
    }
};

const generateOutputReplaceLogs = async (): Promise<void> => {
    if (!inputReplaceLogs && !changedHomebrewSources) return;

    // homebrew 变更通过输出目录扫描补齐（adventure 等由 split-books 生成的输出不会调用 trackOutputFile）
    if (changedHomebrewSources) {
        await collectChangedHomebrewOutputFiles();
    }

    // 官方 adventure/book 章节同样由 split-books 生成、不经过 trackOutputFile，这里按章节 UID 精确回填
    await collectChangedBookChapterOutputFiles();

    const outputReplaceLogs: OutputReplaceLogs = {
        inputCommit: inputReplaceLogs?.commit?.hash ?? '',
        inputCommitMessage: inputReplaceLogs?.commit?.message ?? '',
        changedOutputFiles: changedOutputFiles,
        generatedAt: new Date().toISOString()
    };

    const outputPath = path.join('./output', 'replace-logs.json');
    await fs.writeFile(outputPath, JSON.stringify(outputReplaceLogs, null, 2), 'utf-8');
    console.log(chalk.cyan(`[prepareData] 已生成 output/replace-logs.json，记录了 ${changedOutputFiles.length} 个输出文件变更`));
};

const CONFIG_CONTENTS_DIR = './config/contents';
const OUTPUT_CONTENTS_DIR = './output/contents';

/**
 * 生成图鉴名称列表文件
 * @param type 图鉴类型，如 'item' 或 'spell'
 * @param items 物品或法术数据数组
 * @param outputDir 输出目录
 */
async function generateCollectionNameList(type: string, items: any[], outputDir: string) {
    try {
        const data = items.map(item => ({
            id: item.id || '',
            src: item.mainSource?.source || '',
            name_en: item.displayName?.en || '',
            name_zh: item.displayName?.zh || item.displayName?.en || '',
            ...(item.ishomebrew ? { ishomebrew: true } : {}),
            ...(item.ispartnered ? { ispartnered: true } : {})
        }));
        
        const output = {
            type: type,
            data: data
        };
        
        const outputPath = path.join(outputDir, `${type}namelist.json`);
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        console.log(`已生成 ${type}namelist.json 文件：${outputPath}`);
    } catch (error) {
        console.error(`生成 ${type}namelist.json 文件失败:`, error);
    }
}

/**
 * 从 parser.js 中提取过时源数据列表
 * @param parserJsPath parser.js 文件路径
 * @returns 过时源数据的 Set
 */
async function getLegacySources(parserJsPath: string): Promise<Set<string>> {
    // 默认的过时源数据列表（当无法从 parser.js 获取时使用）
    const legacySources = new Set<string>([
        'PHB',    // 玩家手册 (2014)
        'MM',     // 怪物手册 (2014)
        'DMG',    // 城主指南 (2014)
        'VGM',    // 瓦罗怪物指南
        'MTF',    // 魔邓肯的众敌卷册
    ]);
    
    try {
        const content = await fs.readFile(parserJsPath, 'utf-8');
        
        // 1. 匹配 Parser.SOURCES_LEGACY_WOTC = new Set([...])，支持多行
        const match = content.match(/Parser\.SOURCES_LEGACY_WOTC\s*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)/);
        if (match && match[1]) {
            // 清空默认列表
            legacySources.clear();
            
            // 2. 提取 Set 中的变量名（如 Parser.SRC_PHB）
            const varRegex = /Parser\.SRC_\w+/g;
            let varMatch;
            const legacyVars: string[] = [];
            while ((varMatch = varRegex.exec(match[1])) !== null) {
                legacyVars.push(varMatch[0]);
            }
            
            // 3. 构建变量名到书籍ID的映射
            const srcVarRegex = /(Parser\.SRC_\w+)\s*=\s*['"]([^'"]+)['"]/g;
            const varToId: Record<string, string> = {};
            let srcMatch;
            while ((srcMatch = srcVarRegex.exec(content)) !== null) {
                varToId[srcMatch[1]] = srcMatch[2];
            }
            
            // 4. 根据变量名获取书籍ID
            for (const legacyVar of legacyVars) {
                const bookId = varToId[legacyVar];
                if (bookId) {
                    legacySources.add(bookId);
                }
            }
            
            console.log(`从 parser.js 获取到 ${legacySources.size} 个过时源数据: ${Array.from(legacySources).join(', ')}`);
        } else {
            console.log(`parser.js 中未找到 SOURCES_LEGACY_WOTC，使用默认列表`);
        }
    } catch (error) {
        console.warn(`无法读取 parser.js 获取过时源数据列表，使用默认列表:`, error);
    }
    return legacySources;
}

/**
 * 生成 Sources.json 文件
 * @param bookMgr BookMgr 实例
 * @param featMgr FeatMgr 实例
 * @param spellMgr SpellMgr 实例
 * @param baseItemMgr BaseItemMgr 实例
 * @param itemMgr ItemMgr 实例
 * @param magicVariantMgr MagicVariantMgr 实例
 * @param bestiaryMgr BestiaryMgr 实例
 * @param outputDir 输出目录
 */
async function loadConfigContentsNames(): Promise<Record<string, { zh: string; en: string }>> {
    const names: Record<string, { zh: string; en: string }> = {};
    try {
        const files = await fs.readdir(CONFIG_CONTENTS_DIR);
        for (const file of files) {
            if (path.extname(file).toLowerCase() === '.json') {
                const bookId = path.basename(file, '.json');
                const filePath = path.join(CONFIG_CONTENTS_DIR, file);
                try {
                    let content = await fs.readFile(filePath, 'utf-8');
                    if (content.charCodeAt(0) === 0xFEFF) {
                        content = content.slice(1);
                    }
                    const data = JSON.parse(content);
                    if (data.displayName) {
                        names[bookId] = {
                            zh: data.displayName.zh || '',
                            en: data.displayName.en || ''
                        };
                    }
                } catch (err) {
                    console.warn(`[generateSourcesJson] 读取 ${file} 失败:`, err);
                }
            }
        }
    } catch (err) {
        console.warn('[generateSourcesJson] 读取 config/contents 目录失败:', err);
    }

    // output/contents 是本次运行生成的最新目录，中文名/英文名优先采用其中的非空值
    for (const type of ['book', 'adventure']) {
        const dir = path.join(OUTPUT_CONTENTS_DIR, type);
        try {
            const files = await fs.readdir(dir);
            for (const file of files) {
                if (path.extname(file).toLowerCase() !== '.json') continue;
                const bookId = path.basename(file, '.json');
                try {
                    let content = await fs.readFile(path.join(dir, file), 'utf-8');
                    if (content.charCodeAt(0) === 0xFEFF) {
                        content = content.slice(1);
                    }
                    const data = JSON.parse(content);
                    const prev = names[bookId] || { zh: '', en: '' };
                    names[bookId] = {
                        zh: data.displayName?.zh || prev.zh,
                        en: data.displayName?.en || prev.en,
                    };
                } catch (err) {
                    console.warn(`[generateSourcesJson] 读取 output/contents/${type}/${file} 失败:`, err);
                }
            }
        } catch {
            // 没有 output/contents 目录时忽略
        }
    }
    return names;
}

async function loadCollectionSources(
    homebrewDir: string,
    result: Record<string, { name_en: string; name_zh: string; published: string; partnered: boolean }>,
    locale: 'en' | 'zh'
): Promise<void> {
    const collectionDir = path.join(homebrewDir, 'collection');
    try {
        const files = await fs.readdir(collectionDir);
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            try {
                const content = await fs.readFile(path.join(collectionDir, file), 'utf-8');
                const data = JSON.parse(content);
                const sources = data._meta?.sources;
                if (!Array.isArray(sources)) continue;
                for (const source of sources) {
                    if (!source.json) continue;
                    const existing = result[source.json];
                    const isPartnered = source.partnered === true;
                    if (locale === 'en') {
                        result[source.json] = {
                            name_en: source.full || source.json,
                            name_zh: existing?.name_zh || source.full || source.json,
                            published: source.published || '',
                            partnered: existing ? (existing.partnered || isPartnered) : isPartnered,
                        };
                    } else {
                        result[source.json] = {
                            name_en: existing?.name_en || source.full || source.json,
                            name_zh: source.full || source.json,
                            published: source.published || '',
                            partnered: existing ? (existing.partnered || isPartnered) : isPartnered,
                        };
                    }
                }
            } catch {
                // 忽略单个文件错误
            }
        }
    } catch {
        // collection 目录可能不存在，忽略
    }
}

async function generateSourcesJson(
    bookMgr: BookMgr,
    featMgr: FeatMgr,
    spellMgr: SpellMgr,
    baseItemMgr: BaseItemMgr,
    itemMgr: ItemMgr,
    magicVariantMgr: MagicVariantMgr,
    bestiaryMgr: BestiaryMgr,
    raceData: Record<string, any>[],
    classData: Record<string, any>[],
    backgroundData: Record<string, any>[],
    hazardData: Record<string, any>[],
    trapData: Record<string, any>[],
    genericProfileData: Record<string, Record<string, any>[]>,
    outputDir: string,
    /** 来自 NamelistRegistry 的来源分类信息，用于填充 have 字段；优先级高于管理器遍历结果 */
    registrySourceCategories?: Map<string, Set<string>>
) {
    try {
        const enBooks = bookMgr.raw.en?.book || [];
        const zhBooks = bookMgr.raw.zh?.book || [];

        // 从 config/contents 加载书名
        const configContentsNames = await loadConfigContentsNames();

        // 加载 adventures.json
        const adventureFilePath = path.join(config.DATA_ZH_DIR, 'adventures.json');
        let enAdventures: any[] = [];
        try {
            const content = await fs.readFile(adventureFilePath, 'utf-8');
            const adventureData = JSON.parse(content);
            enAdventures = adventureData.adventure || [];
        } catch (error) {
            // adventures.json 可能不存在，使用空数组
        }

        // 从 parser.js 中获取过时源数据列表
        // parser.js 在 DATA_EN_DIR 的同级目录 js/ 下
        const dataEnDir = path.dirname(config.DATA_EN_DIR);
        const parserJsPath = path.join(dataEnDir, 'js/parser.js');
        const legacySources = await getLegacySources(parserJsPath);

        // 扫描 homebrew collection 目录，收集合集来源信息
        const collectionSources: Record<string, { name_en: string; name_zh: string; published: string; partnered: boolean }> = {};
        await loadCollectionSources(config.HOMEBREW_EN_DIR, collectionSources, 'en');
        await loadCollectionSources(config.HOMEBREW_ZH_DIR, collectionSources, 'zh');

        // 收集每个来源包含的类别
        const sourceTypes: Record<string, Set<string>> = {};

        // 初始化每个扩展来源
        for (const enBook of enBooks) {
            sourceTypes[enBook.id] = new Set();
        }

        // 初始化每个模组来源
        for (const adv of enAdventures) {
            sourceTypes[adv.id] = new Set();
        }

        // 初始化每个合集来源
        for (const sourceId of Object.keys(collectionSources)) {
            sourceTypes[sourceId] = new Set();
        }

        // 收集专长来源
        for (const item of featMgr.db.values()) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('feat');
            }
        }

        // 收集法术来源
        for (const item of spellMgr.db.values()) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('spell');
            }
        }

        // 收集基础物品来源
        for (const item of baseItemMgr.db.values()) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('item');
            }
        }

        // 收集物品来源
        for (const item of itemMgr.db.values()) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('item');
            }
        }

        // 收集魔法变体来源
        for (const item of magicVariantMgr.db.values()) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('item');
            }
        }

        // 收集怪物来源
        for (const item of bestiaryMgr.db.values()) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('bestiary');
            }
        }

        // 收集种族来源
        for (const item of raceData) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('race');
            }
        }

        // 收集职业来源
        for (const item of classData) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('class');
            }
        }

        // 收集背景来源
        for (const item of backgroundData) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('background');
            }
        }

        // 收集危险来源
        for (const item of hazardData) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('hazard');
            }
        }

        // 收集陷阱来源
        for (const item of trapData) {
            const sourceId = item.mainSource?.source;
            if (sourceId && sourceTypes[sourceId]) {
                sourceTypes[sourceId].add('trap');
            }
        }

        // 收集其他通用数据类型来源
        for (const [dataType, items] of Object.entries(genericProfileData)) {
            for (const item of items) {
                const sourceId = item.mainSource?.source;
                if (sourceId && sourceTypes[sourceId]) {
                    sourceTypes[sourceId].add(dataType);
                }
            }
        }

        // 用 NamelistRegistry 的数据覆盖/补充 have 字段
        // 注册表数据来自实际写入的文件，比管理器迭代更准确
        if (registrySourceCategories) {
            for (const [sourceId, categories] of registrySourceCategories) {
                if (!sourceTypes[sourceId]) {
                    sourceTypes[sourceId] = new Set();
                }
                for (const cat of categories) {
                    sourceTypes[sourceId].add(cat);
                }
            }
        }

        const data: Record<string, any> = {};

        // 生成扩展来源数据
        for (const enBook of enBooks) {
            const id = enBook.id;
            const zhBook = zhBooks.find(b => b.id === id);
            const configName = configContentsNames[id];

            data[id] = {
                id: id,
                src: id,
                type: 'book',
                name_en: configName?.en || enBook.name,
                source_published: enBook.published || '',
                name_zh: configName?.zh || (zhBook ? zhBook.name : enBook.name),
                newest: !legacySources.has(id),
                Rules2024: isRules2024Source(id),
                have: Array.from(sourceTypes[id] || [])
            };
        }

        // 生成模组来源数据
        for (const adv of enAdventures) {
            const id = adv.id;
            const configName = configContentsNames[id];

            data[id] = {
                id: id,
                type: 'adventure',
                name_en: configName?.en || adv.name,
                source_published: adv.published || '',
                name_zh: configName?.zh || adv.name,
                newest: !legacySources.has(id),
                Rules2024: isRules2024Source(id),
                have: Array.from(sourceTypes[id] || [])
            };
        }

        // 生成 collection 来源数据（来自 homebrew collection 目录）
        // 根据运行模式过滤：
        //   npm run start（非 homebrew）：不输出任何 collection 来源
        //   npm run start:partnered：只输出合作方（partnered）collection 来源
        //   npm run start:homebrew：输出所有 collection 来源
        for (const [id, sourceInfo] of Object.entries(collectionSources)) {
            if (!isHomebrewMode) continue; // 非 homebrew 模式跳过所有 collection
            if (isPartneredMode && !sourceInfo.partnered) continue; // partnered 模式跳过纯 homebrew
            data[id] = {
                id: id,
                type: sourceInfo.partnered ? 'partnered' : 'homebrew',
                name_en: sourceInfo.name_en,
                source_published: sourceInfo.published,
                name_zh: sourceInfo.name_zh,
                newest: !legacySources.has(id),
                Rules2024: isRules2024Source(id),
                have: Array.from(sourceTypes[id] || [])
            };
        }

        const output = {
            type: 'sources',
            data: data
        };

        const outputPath = path.join(outputDir, 'Sources.json');
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        console.log(`已生成 Sources.json 文件：${outputPath}`);
    } catch (error) {
        console.error(`生成 Sources.json 文件失败:`, error);
    }
}

/**
 * 直接在字符串上替换 {=bonusWeapon} 和 {=bonusWeaponDamage}
 */
const replaceBonusInString = (str: string, itemData: any): string => {
    if (typeof str !== 'string') return str;
    
    let result = str;
    
    // 处理 {=bonusWeapon}
    if (result.includes('{=bonusWeapon}')) {
        // 获取 bonusWeapon 值，优先级：
        // 1. zh.inherits.bonusWeapon 或 en.inherits.bonusWeapon（同块）
        // 2. itemData.bonusWeapon
        // 3. itemData.weapon.bonusWeapon
        // 4. itemData.bonus.weapon
        let bonusValue: number | undefined;
        
        // 检查 zh.inherits.bonusWeapon
        if (itemData.zh && itemData.zh.inherits && itemData.zh.inherits.bonusWeapon !== undefined) {
            bonusValue = Number(itemData.zh.inherits.bonusWeapon);
        }
        // 检查 en.inherits.bonusWeapon
        else if (itemData.en && itemData.en.inherits && itemData.en.inherits.bonusWeapon !== undefined) {
            bonusValue = Number(itemData.en.inherits.bonusWeapon);
        }
        // 检查 itemData.bonusWeapon
        else if (itemData.bonusWeapon !== undefined) {
            bonusValue = Number(itemData.bonusWeapon);
        }
        // 检查 itemData.weapon.bonusWeapon
        else if (itemData.weapon && itemData.weapon.bonusWeapon !== undefined) {
            bonusValue = Number(itemData.weapon.bonusWeapon);
        }
        // 检查 itemData.bonus.weapon
        else if (itemData.bonus && itemData.bonus.weapon !== undefined) {
            bonusValue = Number(itemData.bonus.weapon);
        }
        
        // 替换为 {@bonusweapon +数值} 格式
        if (bonusValue !== undefined && !isNaN(bonusValue)) {
            const sign = bonusValue >= 0 ? '+' : '';
            result = result.replace(/{=bonusWeapon}/g, `{@bonusweapon ${sign}${bonusValue}}`);
        }
    }
    
    // 处理 {=bonusWeaponDamage}
    if (result.includes('{=bonusWeaponDamage}')) {
        // 获取 bonusWeaponDamage 值，优先级：
        // 1. zh.inherits.bonusWeaponDamage 或 en.inherits.bonusWeaponDamage（同块）
        // 2. itemData.bonusWeaponDamage
        // 3. itemData.bonus.WeaponDamage
        let bonusValue: number | undefined;
        
        // 检查 zh.inherits.bonusWeaponDamage
        if (itemData.zh && itemData.zh.inherits && itemData.zh.inherits.bonusWeaponDamage !== undefined) {
            bonusValue = Number(itemData.zh.inherits.bonusWeaponDamage);
        }
        // 检查 en.inherits.bonusWeaponDamage
        else if (itemData.en && itemData.en.inherits && itemData.en.inherits.bonusWeaponDamage !== undefined) {
            bonusValue = Number(itemData.en.inherits.bonusWeaponDamage);
        }
        // 检查 itemData.bonusWeaponDamage
        else if (itemData.bonusWeaponDamage !== undefined) {
            bonusValue = Number(itemData.bonusWeaponDamage);
        }
        // 检查 itemData.bonus.WeaponDamage
        else if (itemData.bonus && itemData.bonus.WeaponDamage !== undefined) {
            bonusValue = Number(itemData.bonus.WeaponDamage);
        }
        
        // 替换为 {@bonusweapon +数值} 格式
        if (bonusValue !== undefined && !isNaN(bonusValue)) {
            const sign = bonusValue >= 0 ? '+' : '';
            result = result.replace(/{=bonusWeaponDamage}/g, `{@bonusweapon ${sign}${bonusValue}}`);
        }
    }
    
    // 处理 {=bonusAc}
    if (result.includes('{=bonusAc}')) {
        // 获取 bonusAc 值，优先级：
        // 1. zh.inherits.bonusAc 或 en.inherits.bonusAc（同块）
        // 2. itemData.bonusAc
        // 3. itemData.bonus.ac
        let bonusValue: number | undefined;
        
        // 检查 zh.inherits.bonusAc
        if (itemData.zh && itemData.zh.inherits && itemData.zh.inherits.bonusAc !== undefined) {
            bonusValue = Number(itemData.zh.inherits.bonusAc);
        }
        // 检查 en.inherits.bonusAc
        else if (itemData.en && itemData.en.inherits && itemData.en.inherits.bonusAc !== undefined) {
            bonusValue = Number(itemData.en.inherits.bonusAc);
        }
        // 检查 itemData.bonusAc
        else if (itemData.bonusAc !== undefined) {
            bonusValue = Number(itemData.bonusAc);
        }
        // 检查 itemData.bonus.ac
        else if (itemData.bonus && itemData.bonus.ac !== undefined) {
            bonusValue = Number(itemData.bonus.ac);
        }
        
        // 替换为 {@bonusAc +数值} 格式
        if (bonusValue !== undefined && !isNaN(bonusValue)) {
            const sign = bonusValue >= 0 ? '+' : '';
            result = result.replace(/{=bonusAc}/g, `{@bonusAc ${sign}${bonusValue}}`);
        }
    }
    
    return result;
};

/**
 * 处理物品数据中的 bonus 替换（直接修改原始对象）
 */
const processBonusReplacements = (itemData: any): any => {
    // 处理 zh 部分
    if (itemData.zh) {
        // 处理 entries
        if (itemData.zh.entries) {
            if (Array.isArray(itemData.zh.entries)) {
                itemData.zh.entries = itemData.zh.entries.map((entry: any) => {
                    if (typeof entry === 'string') {
                        return replaceBonusInString(entry, itemData);
                    }
                    return entry;
                });
            } else if (typeof itemData.zh.entries === 'string') {
                itemData.zh.entries = replaceBonusInString(itemData.zh.entries, itemData);
            }
        }
        
        // 处理 html
        if (typeof itemData.zh.html === 'string') {
            itemData.zh.html = replaceBonusInString(itemData.zh.html, itemData);
        }
        
        // 处理 entries_en
        if (itemData.zh.entries_en) {
            if (Array.isArray(itemData.zh.entries_en)) {
                itemData.zh.entries_en = itemData.zh.entries_en.map((entry: any) => {
                    if (typeof entry === 'string') {
                        return replaceBonusInString(entry, itemData);
                    }
                    return entry;
                });
            } else if (typeof itemData.zh.entries_en === 'string') {
                itemData.zh.entries_en = replaceBonusInString(itemData.zh.entries_en, itemData);
            }
        }
        
        // 处理 html_en
        if (typeof itemData.zh.html_en === 'string') {
            itemData.zh.html_en = replaceBonusInString(itemData.zh.html_en, itemData);
        }
        
        // 处理 inherits 部分
        if (itemData.zh.inherits) {
            // 处理 inherits.entries
            if (itemData.zh.inherits.entries) {
                if (Array.isArray(itemData.zh.inherits.entries)) {
                    itemData.zh.inherits.entries = itemData.zh.inherits.entries.map((entry: any) => {
                        if (typeof entry === 'string') {
                            return replaceBonusInString(entry, itemData);
                        }
                        return entry;
                    });
                } else if (typeof itemData.zh.inherits.entries === 'string') {
                    itemData.zh.inherits.entries = replaceBonusInString(itemData.zh.inherits.entries, itemData);
                }
            }
        }
    }
    
    // 处理 en 部分
    if (itemData.en) {
        // 处理 entries
        if (itemData.en.entries) {
            if (Array.isArray(itemData.en.entries)) {
                itemData.en.entries = itemData.en.entries.map((entry: any) => {
                    if (typeof entry === 'string') {
                        return replaceBonusInString(entry, itemData);
                    }
                    return entry;
                });
            } else if (typeof itemData.en.entries === 'string') {
                itemData.en.entries = replaceBonusInString(itemData.en.entries, itemData);
            }
        }
        
        // 处理 html
        if (typeof itemData.en.html === 'string') {
            itemData.en.html = replaceBonusInString(itemData.en.html, itemData);
        }
        
        // 处理 inherits 部分
        if (itemData.en.inherits) {
            // 处理 inherits.entries
            if (itemData.en.inherits.entries) {
                if (Array.isArray(itemData.en.inherits.entries)) {
                    itemData.en.inherits.entries = itemData.en.inherits.entries.map((entry: any) => {
                        if (typeof entry === 'string') {
                            return replaceBonusInString(entry, itemData);
                        }
                        return entry;
                    });
                } else if (typeof itemData.en.inherits.entries === 'string') {
                    itemData.en.inherits.entries = replaceBonusInString(itemData.en.inherits.entries, itemData);
                }
            }
        }
    }
    
    return itemData;
};

export const createOutputFolders = async (generatePages: boolean, clean: boolean = false) => {
    console.log(`createOutputFolders 被调用，generatePages: ${generatePages}, clean: ${clean}`);
    if (!generatePages) {
        // npm run start: 默认不清理 output 目录，仅创建缺失的文件夹
        // 如果指定 --clean 参数，则清空并重建
        console.log('创建 output 目录...');
        if (clean) {
            try {
                await fs.access('./output');
                // 只删除需要重新生成的文件夹，保留 contents、book、adventure
                const dirsToClear = ['collection', 'item', 'spell', 'generated', 'bestiary', 'namelist', 'race', 'class', 'feat'];
                for (const dir of dirsToClear) {
                    const dirPath = path.join('./output', dir);
                    try {
                        await fs.access(dirPath);
                        await fs.rm(dirPath, { recursive: true, force: true });
                    } catch (error) {
                        // 目录不存在，跳过
                    }
                }
            } catch (error) {
                // output 目录不存在，跳过
            }
        }
        const dirs = ['collection', 'item', 'spell', 'generated', 'bestiary', 'namelist', 'contents', 'book', 'adventure', 'class', 'race', 'feat'];
        for (const dir of dirs) {
            const dirPath = path.join('./output', dir);
            try {
                await fs.access(dirPath);
            } catch (error) {
                await fs.mkdir(dirPath, { recursive: true });
                console.log(`  已创建目录: ${dirPath}`);
            }
        }
    } else {
        // npm run page: 只创建 output_page 目录
        console.log('创建 output_page 目录...');
        if (!isBuildingPages()) await fs.rm('./output_page', { recursive: true, force: true });
        const pageDirs = ['法术', '物品', '怪物'];
        for (const dir of pageDirs) {
            const dirPath = path.join('./output_page', dir);
            try {
                await fs.access(dirPath);
            } catch (error) {
                await fs.mkdir(dirPath, { recursive: true });
                console.log(`  已创建目录: ${dirPath}`);
            }
        }
    }
    console.log('createOutputFolders 完成');
    return true;
};

export const escapeId = (id: string): string => {
    let output = id;
    // replace "|" with "@"
    output = output.replace(/\|/g, '@');
    // replace "/" with " " (single space)
    output = output.replace(/\//g, ' ');
    return output;
};

/**
 * 从 reprintedAs 提取来源信息，用于 allSources
 */
export const parseReprintedAsSources = (
    reprintedAs?: (string | { uid: string; tag?: string })[]
): { source: string; page: number }[] => {
    if (!reprintedAs) return [];
    return reprintedAs.map(entry => {
        const str = typeof entry === 'string' ? entry : entry.uid;
        const source = str.split('|').pop() || '';
        return { source, page: 0 };
    });
};

/**
 * 标准化 reprintedAs 为字符串数组
 */
export const normalizeReprintedAs = (
    reprintedAs?: (string | { uid: string; tag?: string })[]
): string[] => {
    if (!reprintedAs) return [];
    return reprintedAs.map(entry =>
        typeof entry === 'string' ? entry : entry.uid
    );
};

const applyWeaponDerived = (
    block: Record<string, any> | undefined,
    item: ItemFileEntry
) => {
    if (!block) return;
    if (item.weaponCategory && block.category === undefined) {
        block.category = item.weaponCategory;
    }
    const dmgs = [item.dmg1, item.dmg2].filter(d => d !== undefined) as string[];
    if (dmgs.length > 0 && block.dmgs === undefined) {
        block.dmgs = dmgs;
    }
    // 处理range字段，将"20/60"格式转换为{normal: number, long: number}
    if (item.range && block.range === undefined) {
        const [min, max] = item.range.split('/');
        block.range = { normal: Number(min), long: Number(max) };
    } else if (typeof block.range === 'string' && block.range.includes('/')) {
        const [min, max] = block.range.split('/');
        block.range = { normal: Number(min), long: Number(max) };
    }
    // 添加bonusWeapon到weapon块
    if (item.bonusWeapon !== undefined) {
        block.bonusWeapon = item.bonusWeapon;
    }
    // 添加critThreshold到weapon块
    if (item.critThreshold !== undefined) {
        block.critThreshold = item.critThreshold;
    }
};

const extractTranslator = (
    common: Record<string, any>,
    enOut: Record<string, any>,
    zhOut: Record<string, any>,
    zhRaw?: { translator?: string } | null,
    enRaw?: { translator?: string } | null
): string | undefined => {
    const candidates = [
        common.translator,
        zhOut.translator,
        enOut.translator,
        zhRaw?.translator,
        enRaw?.translator,
    ];
    delete common.translator;
    delete zhOut.translator;
    delete enOut.translator;

    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') {
            return candidate.trim();
        }
    }
    return undefined;
};

const hasTextContent = (value: unknown): boolean => {
    if (typeof value === 'string') return true;
    if (Array.isArray(value)) return value.some(hasTextContent);
    if (value && typeof value === 'object') {
        return Object.values(value as Record<string, unknown>).some(hasTextContent);
    }
    return false;
};

const appendEnglishShadowFields = (
    zhOut: Record<string, any>,
    enOut: Record<string, any>
) => {
    for (const [key, zhValue] of Object.entries(zhOut)) {
        if (key.endsWith('_en')) continue;
        const enValue = enOut[key];
        if (enValue === undefined) continue;
        if (!hasTextContent(zhValue) && !hasTextContent(enValue)) continue;
        const enKey = `${key}_en`;
        if (zhOut[enKey] === undefined) {
            zhOut[enKey] = enValue;
        }
    }
};

const resolveCaseInsensitiveOutputFileName = (
    usedFileNames: Set<string>,
    preferredFileName: string,
    uniqueSeed: string
): string => {
    const normalize = (value: string) => value.toLocaleLowerCase('en-US');
    const preferredKey = normalize(preferredFileName);
    if (!usedFileNames.has(preferredKey)) {
        usedFileNames.add(preferredKey);
        return preferredFileName;
    }

    const ext = path.extname(preferredFileName);
    const base = ext ? preferredFileName.slice(0, -ext.length) : preferredFileName;
    const hash = createHash('sha1').update(uniqueSeed).digest('hex').slice(0, 8);
    let counter = 1;
    while (true) {
        const suffix = counter === 1 ? hash : `${hash}_${counter}`;
        const nextFileName = `${base}_${suffix}${ext}`;
        const nextKey = normalize(nextFileName);
        if (!usedFileNames.has(nextKey)) {
            usedFileNames.add(nextKey);
            return nextFileName;
        }
        counter += 1;
    }
};

const buildSuperiorfork = (
    hierarchy: {
        origin?: string;
        superior?: string;
        fork?: number;
    },
    inheritsreq = false
): WikiItemData['superiorfork'] | undefined => {
    const superiorfork: NonNullable<WikiItemData['superiorfork']> = {};
    if (typeof hierarchy.origin === 'string' && hierarchy.origin.trim() !== '') {
        superiorfork.origin = hierarchy.origin;
    }
    if (typeof hierarchy.superior === 'string' && hierarchy.superior.trim() !== '') {
        superiorfork.superior = hierarchy.superior;
    }
    if (typeof hierarchy.fork === 'number') {
        superiorfork.fork = hierarchy.fork;
    }
    if (inheritsreq) {
        superiorfork.inheritsreq = true;
    }
    return Object.keys(superiorfork).length > 0 ? superiorfork : undefined;
};

class Logger {
    logs: {
        source: string;
        message: string;
    }[] = [];
    log(source: string, message: string) {
        this.logs.push({ source, message });
    }
    async generateFile() {
        const outputPath = './output/logs.json';
        const output = {
            type: 'logs',
            data: this.logs,
        };
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
    }
}
export const logger = new Logger();

class ItemFluffMgr {
    map: { zh: Map<string, ItemFluffEntry>; en: Map<string, ItemFluffEntry> } = {
        zh: new Map(),
        en: new Map(),
    };

    private getEntryId(
        entry: { ENG_name?: string; name: string; source?: string },
        fallbackSource?: string
    ): string | undefined {
        const source = entry.source || fallbackSource;
        if (!source) return undefined;
        const name = entry.ENG_name ? entry.ENG_name.trim() : (entry.name || '').trim();
        if (!name) return undefined;
        return `${name}|${source}`;
    }

    loadData(zh: ItemFluffFile | null, en: ItemFluffFile | null) {
        for (const item of en?.itemFluff || []) {
            const id = this.getEntryId(item);
            if (id) this.map.en.set(id, item);
        }
        for (const item of zh?.itemFluff || []) {
            const id = this.getEntryId(item);
            if (id) this.map.zh.set(id, item);
        }
    }

    private resolveEntry(
        lang: 'zh' | 'en',
        id: string,
        visited: Set<string> = new Set()
    ): ItemFluffEntry | undefined {
        if (visited.has(id)) return undefined;
        visited.add(id);
        const entry = this.map[lang].get(id);
        if (!entry) return undefined;
        if (entry.entries || entry.images) return entry;
        if (entry._copy) {
            const copyId = this.getEntryId(entry._copy, entry.source);
            if (!copyId) return entry;
            return this.resolveEntry(lang, copyId, visited) || entry;
        }
        return entry;
    }

    private toContent(lang: 'zh' | 'en', id: string): ItemFluffContent | undefined {
        const entry = this.resolveEntry(lang, id);
        if (!entry) return undefined;
        const { entries, images } = entry;
        if (!entries && !images) return undefined;
        return { entries, images };
    }

    getFull(id: string): { en?: ItemFluffContent; zh?: ItemFluffContent } | undefined {
        const fullEn = this.toContent('en', id);
        const fullZh = this.toContent('zh', id);
        if (!fullEn && !fullZh) return undefined;
        return {
            en: fullEn,
            zh: fullZh,
        };
    }
}

export const itemFluffMgr = new ItemFluffMgr();

type I18nEntry =
    | {
        lang: 'en';
        id: string;
        name_en: string;
        source: string;
    }
    | {
        lang: 'zh';
        id: string;
        name_en: string;
        name_zh: string;
        source: string;
    };

type I18nJoinedEntry = {
    id: string;
    name_en: string;
    zh_name?: string;
    zh_name_engname?: string;
    source: string;
};

class IdMgr {
    dataset: Record<string, any> = {};

    workBook: XSLX.WorkBook = XSLX.utils.book_new();

    constructor() { }

    static matchArrays(a: string[], b: string[]): boolean {
        return a.some(itemA => b.includes(itemA));
    }

    compare<T>(
        dataType: string,
        data: {
            en: T[];
            zh: T[];
        },
        fn: {
            getId: (item?: T | null) => string;
            getZhTitle: (item: T) => string | null;
            getEnTitle: (item: T) => string | null;
        }
    ) {
        this.dataset[dataType] = {
            needZh: [],
            needEn: [],
            matched: [],
        };
        const dataSet = this.dataset[dataType];

        // 使用 Map 加速查找，避免 O(n²)
        const enMap = new Map<string, T>();
        const zhMap = new Map<string, T>();
        for (const item of data.en) enMap.set(fn.getId(item), item);
        for (const item of data.zh) zhMap.set(fn.getId(item), item);
        const enIds = enMap.keys();
        const zhIdSet = new Set(zhMap.keys());
        const enIdSet = new Set(enMap.keys());

        for (const enId of enIds) {
            if (!zhIdSet.has(enId)) {
                dataSet.needZh.push({
                    id: enId,
                    en: fn.getEnTitle(enMap.get(enId)!),
                    zh: null,
                });
            }
        }
        for (const zhId of zhMap.keys()) {
            if (!enIdSet.has(zhId)) {
                dataSet.needEn.push({
                    id: zhId,
                    en: null,
                    zh: fn.getZhTitle(zhMap.get(zhId)!),
                });
            }
        }
        for (const [enId, enItem] of enMap) {
            const zhItem = zhMap.get(enId);
            if (zhItem) {
                dataSet.matched.push({
                    id: enId,
                    en: fn.getEnTitle(enItem),
                    zh: fn.getZhTitle(zhItem),
                });
            }
        }

        const sheetData: string[][] = [];

        // if a sheet with the same name already exists, append data to it (without header)

        for (const item of dataSet.matched) {
            sheetData.push([item.id, item.en || '', item.zh || '']);
        }
        for (const item of dataSet.needEn) {
            sheetData.push([item.id, item.en || '', item.zh || '']);
        }
        for (const item of dataSet.needZh) {
            sheetData.push([item.id, item.en || '', item.zh || '']);
        }

        const currentSheet = this.workBook.Sheets[dataType];
        if (currentSheet) {
            XSLX.utils.sheet_add_aoa(currentSheet, sheetData, { origin: -1 });
        } else {
            const header = ['ID', 'EN Title', 'ZH Title'];
            sheetData.unshift(header);
            const sheet = XSLX.utils.aoa_to_sheet(sheetData);
            XSLX.utils.book_append_sheet(this.workBook, sheet, dataType);
        }
    }

    async generateFiles() {
        const outputPath = './output/idMgr.json';
        const output = {
            type: 'idMgr',
            dataset: this.dataset,
        };
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        try {
            await XSLX.writeFile(this.workBook, './output/idMgr.xlsx');
        } catch (error) {
            if (error instanceof Error) {
                console.error('生成ID管理器Excel文件失败:', error.name);
            }
            console.error('生成ID管理器Excel文件失败:', error);
        }
    }
}
export const idMgr = new IdMgr();

interface DataMgr<T> {
    getId: (item: T) => string;
}

class BookMgr implements DataMgr<BookFileEntry> {
    raw: {
        zh: BookFile | null;
        en: BookFile | null;
    } = {
            zh: null,
            en: null,
        };
    db: Map<string, WikiBookData> = new Map();
    constructor() { }
    getId(book: BookFileEntry): string {
        return book.id;
    }
    static parseBookHeader(contents?: BookContents[]): BookHeader[] {
        if (!contents) return [];
        const headers: BookHeader[] = [];
        for (const content of contents) {
            const header: BookHeader = {
                name: content.name,
                subHeaders: [],
            };
            if (content.headers) {
                for (const subHeader of content.headers) {
                    if (!header.subHeaders) {
                        header.subHeaders = [];
                    }
                    if (typeof subHeader === 'string') {
                        header.subHeaders.push({ name: subHeader });
                    } else {
                        header.subHeaders.push({
                            name: subHeader.header,
                        });
                    }
                }
            }
            headers.push(header);
        }
        return headers;
    }
    static parseBookEntry(entry?: BookFileEntry): WikiBookEntry | null {
        if (!entry) return null;
        return {
            name: entry.name,
            headers: BookMgr.parseBookHeader(entry.contents),
        };
    }

    loadData(zh: BookFile, en: BookFile) {
        this.raw.zh = zh;
        this.raw.en = en;
        this.db.clear();

        idMgr.compare(
            'book',
            { en: en.book, zh: zh.book },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        for (const enBook of en.book) {
            const id = this.getId(enBook);
            const zhBook = zh.book.find(b => this.getId(b) === id);
            if (!zhBook) {
                logger.log('BookMgr', `未找到中文版本的出版物：${enBook.name} (${id})`);
            }

            const bookData: WikiBookData = {
                dataType: 'book',
                uid: `book_${id}`,
                id: id,
                mainSource: {
                    source: enBook.source,
                    page: 0,
                },
                allSources: [],
                displayName: {
                    zh: (() => {
                        if (!zhBook) return null;
                        const zhName = zhBook.name || '';
                        if (zhName.trim() === enBook.name.trim()) return null;
                        return zhBook.name;
                    })(),
                    en: enBook.name,
                },
                group: enBook.group,
                published: enBook.published,
                zh: BookMgr.parseBookEntry(zhBook),
                en: BookMgr.parseBookEntry(enBook)!,
            };

            this.db.set(id, bookData);
        }
    }
    async generateFiles() {
        const outputPath = './output/collection/bookCollection.json';
        const output = {
            type: 'bookCollection',
            data: Array.from(this.db.values()),
        };
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        trackOutputFile('collection/bookCollection.json', 'book', 'collection', '__collection__');
    }
}
export const bookMgr = new BookMgr();

class FeatMgr implements DataMgr<FeatFileEntry> {
    raw: {
        zh: FeatFile | null;
        en: FeatFile | null;
    } = {
            zh: null,
            en: null,
        };
    db: Map<string, WikiFeatData> = new Map();
    reprintMap: Map<string, string[]> = new Map(); // target -> sources

    constructor() { }
    getId(feat: FeatFileEntry): string {
        const name = feat.ENG_name ? feat.ENG_name.trim() : (feat.name || '').trim();
        return `${name}|${feat.source}`;
    }
    loadData(zh: FeatFile, en: FeatFile) {
        this.raw.zh = zh;
        this.raw.en = en;
        this.db.clear();

        const subraceNameMap = loadSubraceReplacementByNameMap();

        idMgr.compare(
            'feat',
            { en: en.feat, zh: zh.feat },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        for (const enFeat of en.feat) {
            const id = this.getId(enFeat);
            const reprintedAs = normalizeReprintedAs(enFeat.reprintedAs);
            for (const target of reprintedAs) {
                if (!this.reprintMap.has(target)) {
                    this.reprintMap.set(target, []);
                }
                this.reprintMap.get(target)!.push(id);
            }
        }

        const featMap = new Map<string, FeatFileEntry>();
        for (const enFeat of en.feat) {
            featMap.set(this.getId(enFeat), enFeat);
        }
        const zhMap = new Map<string, FeatFileEntry>();
        for (const zhFeat of zh.feat) {
            zhMap.set(this.getId(zhFeat), zhFeat);
        }
        const allIds = new Set<string>([...featMap.keys(), ...zhMap.keys()]);
        const pairs = [...allIds].map(id => ({
            en: featMap.get(id) || null,
            zh: zhMap.get(id) || null,
        }));
        const keySets = classifyI18nKeys(pairs, i18nKeyRules);

        for (const enFeat of en.feat) {
            const id = this.getId(enFeat);
            const zhFeat = zhMap.get(id);

            const relatedVersions = new Set<string>();
            normalizeReprintedAs(enFeat.reprintedAs).forEach(t => relatedVersions.add(t));
            this.reprintMap.get(id)?.forEach(s => relatedVersions.add(s));

            const split = splitRecordByI18n(enFeat, zhFeat, keySets, {
                emptyZhValue: '',
                englishOnlyKeys: getEnglishOnlyKeys('feat'),
            });
            const common = { ...split.common };
            delete (common as any).basicRules2024;
            const enOut: WikiFeatEntry = {
                ...split.en,
                name: enFeat.name,
            };
            const zhOut: WikiFeatEntry = {
                ...split.zh,
                name: zhFeat?.name || '',
            };

            const enEntries = enOut.entries ?? enFeat.entries ?? [];
            if (Array.isArray(enEntries)) {
                enOut.entries = enEntries;
                enOut.html = parseContent(enEntries);
            } else if (enEntries === '') {
                enOut.entries = enEntries;
                enOut.html = '';
            } else {
                enOut.entries = [];
                enOut.html = '';
            }
            const zhEntries =
                zhOut.entries !== undefined
                    ? zhOut.entries
                    : zhFeat
                        ? zhFeat.entries
                        : [];
            if (Array.isArray(zhEntries)) {
                zhOut.entries = zhEntries;
                zhOut.html = parseContent(zhEntries);
            } else {
                zhOut.entries = [];
                zhOut.html = '';
            }

            delete common.name;
            delete common.source;
            delete common.page;

            const translator = extractTranslator(common, enOut, zhOut, zhFeat, enFeat);

            const allSources = (() => {
                const sources: { source: string; page: number }[] = [];
                const seen = new Set<string>();
                const addSource = (source: string, page: number) => {
                    if (!source) return;
                    const key = `${source}|${page}`;
                    if (seen.has(key)) return;
                    seen.add(key);
                    sources.push({ source, page });
                };
                addSource(enFeat.source, enFeat.page || 0);
                if (enFeat.additionalSources) {
                    for (const extra of enFeat.additionalSources) {
                        addSource(extra.source, extra.page || 0);
                    }
                }
                for (const extra of parseReprintedAsSources(enFeat.reprintedAs)) {
                    addSource(extra.source, extra.page);
                }
                return sources;
            })();

            const featData: WikiFeatData = {
                dataType: 'feat',
                uid: `feat_${id}`,
                id: id,
                ...(isHomebrewSource(enFeat.source) ? { ishomebrew: true } : {}),
                ...(isPartneredSource(enFeat.source) ? { ispartnered: true } : {}),
                Rules2024: isRules2024Source(enFeat.source),
                ...common,
                translator,
                displayName: {
                    zh: (() => {
                        if (!zhFeat) return null;
                        const zhName = zhFeat.name || '';
                        if (zhName.trim() === enFeat.name.trim()) return null;
                        return zhFeat.name;
                    })(),
                    en: enFeat.name,
                },
                mainSource: {
                    source: enFeat.source,
                    page: enFeat.page || 0,
                },
                allSources,
                relatedVersions: relatedVersions.size > 0 ? [...relatedVersions] : undefined,
                ...(buildReprintInfo(enFeat.reprintedAs, this.reprintMap.get(id) || []) as any),
                en: enOut,
                zh: Object.keys(zhOut).length > 0 ? zhOut : null,
            };

            const applySubraceReplacementToPrereq = (prereq: any[], isZh: boolean) => {
                if (!Array.isArray(prereq)) return;
                for (const entry of prereq) {
                    if (!entry || typeof entry !== 'object') continue;
                    if (Array.isArray(entry.race)) {
                        for (const raceEntry of entry.race) {
                            if (raceEntry && typeof raceEntry === 'object' && typeof raceEntry.subrace === 'string') {
                                const key = isZh ? raceEntry.subrace : raceEntry.subrace.toLowerCase();
                                const replacement = subraceNameMap.get(key);
                                if (replacement) {
                                    raceEntry.subrace = isZh ? replacement.fullName : replacement.fullENGName;
                                }
                            }
                        }
                    }
                }
            };
            const convertLevelObjToClass = (prereq: any[]) => {
                if (!Array.isArray(prereq)) return;
                for (const entry of prereq) {
                    if (!entry || typeof entry !== 'object') continue;
                    if (entry.level && typeof entry.level === 'object' && entry.level.class && typeof entry.level.class === 'object') {
                        const levelNum = entry.level.level;
                        const classObj = entry.level.class;
                        classObj.level = levelNum;
                        entry.class = [classObj];
                        delete entry.level;
                    }
                }
            };
            if (featData.en?.prerequisite) {
                applySubraceReplacementToPrereq(featData.en.prerequisite, false);
                convertLevelObjToClass(featData.en.prerequisite);
            }
            if (featData.zh?.prerequisite) {
                applySubraceReplacementToPrereq(featData.zh.prerequisite, true);
                convertLevelObjToClass(featData.zh.prerequisite);
            }

            this.db.set(id, featData);
        }
    }


    async generateFiles() {
        const outputPath = './output/collection/featCollection.json';

        const output = {
            type: 'featCollection',
            data: Array.from(this.db.values()),
        };
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        trackOutputFile('collection/featCollection.json', 'feat', 'collection', '__collection__');

        const outputDir = './output/feat';
        for (const [id, featData] of this.db) {
            const sourceId = escapeFileName(featData.mainSource.source);
            const sourceDir = path.join(outputDir, sourceId);
            await fs.mkdir(sourceDir, { recursive: true });

            const baseName = escapeFileName(mwUtil.getMwTitle(
                featData.displayName.en || featData.displayName.zh || id
            ));
            const fileName = `${baseName}.json`;
            const filePath = path.join(sourceDir, fileName);
            await fs.writeFile(filePath, normalizeEntityJson(JSON.stringify(featData, null, 2)), 'utf-8');
            trackOutputFile(`feat/${sourceId}/${fileName}`, 'feat', sourceId, id);
        }
    }
}
export const featMgr = new FeatMgr();

class ItemPropertyMgr implements DataMgr<ItemProperty> {
    raw: {
        zh: ItemProperty[] | null;
        en: ItemProperty[] | null;
    } = {
            zh: null,
            en: null,
        };
    db: Map<string, WikiItemPropertyData> = new Map();
    constructor() { }
    getId(item: ItemProperty) {
        return `${item.abbreviation.trim()}|${item.source}`;
    }
    loadData(zh: ItemBaseFile, en: ItemBaseFile) {
        this.raw.zh = zh.itemProperty || null;
        this.raw.en = en.itemProperty || null;
        if (!this.raw.zh) {
            console.warn(chalk.yellow(`未找到中文物品属性数据`));
        }
        if (!this.raw.en) {
            console.warn(chalk.yellow(`未找到英文物品属性数据`));
        }
        this.db.clear();

        const getPropertyName = (item: ItemProperty) => {
            if (item.entries && item.entries.length > 0) {
                const firstEntry = item.entries[0];
                if (
                    typeof firstEntry !== 'string' &&
                    firstEntry.type == 'entries' &&
                    firstEntry.name
                ) {
                    return firstEntry.name;
                }
            }
            if (item.name) {
                return item.name;
            }
            return item.abbreviation;
        };

        idMgr.compare(
            'itemProperty',
            { en: en.itemProperty, zh: zh.itemProperty },
            {
                getId: item => this.getId(item!),
                getEnTitle: getPropertyName,
                getZhTitle: getPropertyName,
            }
        );

        for (const enProperty of en.itemProperty) {
            const id = this.getId(enProperty);
            const zhProperty = zh.itemProperty?.find(p => this.getId(p) === id);
            if (!zhProperty) {
                logger.log(
                    'ItemPropertyMgr',
                    `未找到中文物品属性：${enProperty.abbreviation} (${id})`
                );
            }
            const propertyData: WikiItemPropertyData = {
                dataType: 'itemProperty',
                uid: `itemProperty_${id}`,
                id: id,
                abbreviation: enProperty.abbreviation,
                mainSource: {
                    source: enProperty.source,
                    page: enProperty.page || 0,
                },
                allSources: [],
                displayName: {
                    zh: (() => {
                        if (!zhProperty) return null;
                        const zhName = getPropertyName(zhProperty) || '';
                        const enName = getPropertyName(enProperty) || '';
                        if (zhName.trim() === enName.trim()) return null;
                        return getPropertyName(zhProperty);
                    })(),
                    en: getPropertyName(enProperty),
                },
                zh: zhProperty
                    ? {
                        entries: zhProperty.entries || [],
                        name: getPropertyName(zhProperty),
                        html: parseContent(zhProperty.entries || []),
                    }
                    : null,
                en: {
                    entries: enProperty.entries || [],
                    name: getPropertyName(enProperty),
                    html: parseContent(enProperty.entries || []),
                },
            };

            this.db.set(id, propertyData);
        }
    }
    async generateFiles() {
        const outputPath = './output/collection/itemPropertyCollection.json';

        const output = {
            type: 'itemPropertyCollection',
            data: Array.from(this.db.values()),
        };
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        trackOutputFile('collection/itemPropertyCollection.json', 'itemProperty', 'collection', '__collection__');
    }
}
export const itemPropertyMgr = new ItemPropertyMgr();

class ItemTypeMgr implements DataMgr<ItemType> {
    raw: { zh: ItemBaseFile | null; en: ItemBaseFile | null } = {
        zh: null,
        en: null,
    };
    db: Map<string, WikiItemTypeData> = new Map();
    constructor() { }
    getId(item: ItemType) {
        if (typeof item.source !== 'string') {
            console.warn(`unexpected itemType source type: ${typeof item.source}`, item.source);
        }
        return `${item.abbreviation}|${item.source}`;
    }
    loadData(zh: ItemBaseFile, en: ItemBaseFile) {
        this.raw.zh = zh;
        this.raw.en = en;
        this.db.clear();

        idMgr.compare(
            'itemType',
            { en: en.itemType, zh: zh.itemType },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        for (const enType of en.itemType) {
            const id = this.getId(enType);
            const zhType = zh.itemType.find(t => this.getId(t) === id);
            if (!zhType) {
                logger.log('ItemTypeMgr', `未找到中文物品类型：${enType.abbreviation} (${id})`);
            }
            const typeData: WikiItemTypeData = {
                dataType: 'itemType',
                uid: `itemType_${id}`,
                id: id,
                abbreviation: enType.abbreviation,
                mainSource: {
                    source: enType.source,
                    page: enType.page || 0,
                },
                allSources: [],
                displayName: {
                    zh: (() => {
                        if (!zhType) return null;
                        const zhName = zhType.name || '';
                        if (zhName.trim() === enType.name.trim()) return null;
                        return zhType.name;
                    })(),
                    en: enType.name,
                },
                zh: zhType
                    ? {
                        name: zhType.name,
                        entries: zhType.entries || [],
                        html: parseContent(zhType.entries || []),
                    }
                    : null,
                en: {
                    name: enType.name,
                    entries: enType.entries || [],
                    html: parseContent(enType.entries || []),
                },
            };

            this.db.set(id, typeData);
        }
    }

    // 从 baseItemMgr 收集各类型对应的基础物品列表
    // 匹配逻辑与 requires 中 type key 的匹配逻辑一致
    collectBaseItems(baseItemMgr: BaseItemMgr) {
        // 创建类型到物品ID列表的映射
        // 支持精确匹配（如 "M|PHB"）和前缀匹配（如 "M" 匹配 "M|PHB"、"M|XPHB"）
        const exactTypeToItemsMap = new Map<string, string[]>();
        const prefixTypeToItemsMap = new Map<string, string[]>();

        for (const [itemId, itemData] of baseItemMgr.db) {
            // 只处理基础物品
            if (!itemData.isBaseItem) continue;

            // 获取物品的类型
            const itemType = itemData.type;
            if (!itemType) continue;

            // 精确匹配：使用完整的 type（如 "M|PHB"）
            if (!exactTypeToItemsMap.has(itemType)) {
                exactTypeToItemsMap.set(itemType, []);
            }
            exactTypeToItemsMap.get(itemType)!.push(itemId);

            // 前缀匹配：提取类型缩写（如 "M"）
            const typeAbbr = itemType.split('|')[0];
            if (!prefixTypeToItemsMap.has(typeAbbr)) {
                prefixTypeToItemsMap.set(typeAbbr, []);
            }
            prefixTypeToItemsMap.get(typeAbbr)!.push(itemId);
        }

        // 将收集到的基础物品列表更新到每个类型数据中
        for (const [typeId, typeData] of this.db) {
            const abbreviation = typeData.abbreviation;
            let baseItemList: string[] = [];

            // 首先尝试精确匹配（如 "M|PHB"）
            const exactMatch = exactTypeToItemsMap.get(typeId);
            if (exactMatch) {
                baseItemList = exactMatch;
            } else {
                // 如果精确匹配失败，尝试前缀匹配（如 "M" 匹配所有 "M|xxx"）
                const prefixMatch = prefixTypeToItemsMap.get(abbreviation);
                if (prefixMatch) {
                    baseItemList = prefixMatch;
                }
            }

            if (baseItemList.length > 0) {
                typeData.baseItemList = baseItemList;
            }
        }
    }

    async generateFiles() {
        const outputPath = './output/collection/itemTypeCollection.json';
        try {
            await fs.access(outputPath);
            await fs.unlink(outputPath);
        } catch (error) {
            // do nothing, file does not exist
        }

        // 收集所有数据
        const data = Array.from(this.db.values());

        // 为只有旧版来源（PHB/DMG）的类别创建新版副本（XPHB/XDMG）
        const additionalTypes: WikiItemTypeData[] = [];
        const typeMap = new Map<string, WikiItemTypeData[]>();

        // 按 abbreviation 分组
        for (const typeData of data) {
            const abbr = typeData.abbreviation;
            if (!typeMap.has(abbr)) {
                typeMap.set(abbr, []);
            }
            typeMap.get(abbr)!.push(typeData);
        }

        // 检查每个类别，补全缺失的新版或旧版来源
        for (const [abbr, types] of typeMap) {
            const hasXPHB = types.some(t => t.mainSource.source === 'XPHB');
            const hasXDMG = types.some(t => t.mainSource.source === 'XDMG');
            const hasPHB = types.some(t => t.mainSource.source === 'PHB');
            const hasDMG = types.some(t => t.mainSource.source === 'DMG');

            // 双向补全：PHB <-> XPHB
            if (hasPHB && !hasXPHB) {
                // 有 PHB 但没有 XPHB，创建 XPHB 副本
                const phbType = types.find(t => t.mainSource.source === 'PHB')!;
                const xphbType = this.createNewVersionType(phbType, 'XPHB');
                additionalTypes.push(xphbType);
            } else if (!hasPHB && hasXPHB) {
                // 有 XPHB 但没有 PHB，创建 PHB 副本
                const xphbType = types.find(t => t.mainSource.source === 'XPHB')!;
                const phbType = this.createNewVersionType(xphbType, 'PHB');
                additionalTypes.push(phbType);
            }

            // 双向补全：DMG <-> XDMG
            if (hasDMG && !hasXDMG) {
                // 有 DMG 但没有 XDMG，创建 XDMG 副本
                const dmgType = types.find(t => t.mainSource.source === 'DMG')!;
                const xdmgType = this.createNewVersionType(dmgType, 'XDMG');
                additionalTypes.push(xdmgType);
            } else if (!hasDMG && hasXDMG) {
                // 有 XDMG 但没有 DMG，创建 DMG 副本
                const xdmgType = types.find(t => t.mainSource.source === 'XDMG')!;
                const dmgType = this.createNewVersionType(xdmgType, 'DMG');
                additionalTypes.push(dmgType);
            }
        }

        // 合并原始数据和新增数据
        const allData = [...data, ...additionalTypes];

        // 添加 WI|XDMG 类别（奇物）
        const wiXdmgType: WikiItemTypeData = {
            dataType: 'itemType',
            uid: 'itemType_WI|XDMG',
            id: 'WI|XDMG',
            abbreviation: 'WI',
            mainSource: {
                source: 'XDMG',
                page: 217,
            },
            allSources: [],
            displayName: {
                zh: '奇物',
                en: 'Wondrous Items',
            },
            zh: {
                name: '奇物',
                entries: ['奇物类别的物品包括但不限于诸如靴子、腰带、斗篷、护符、徽章、头饰之类的可着装物品。背包、毛毯、小型塑像、号角、乐器等物品也都归于此类。'],
                html: '奇物类别的物品包括但不限于诸如靴子、腰带、斗篷、护符、徽章、头饰之类的可着装物品。背包、毛毯、小型塑像、号角、乐器等物品也都归于此类。',
            },
            en: {
                name: 'Wondrous Items',
                entries: ['Wondrous Items include wearable items such as boots, belts, capes, amulets, brooches, and circlets. Bags, carpets, figurines, horns, musical instruments, and more also fall into this category.'],
                html: 'Wondrous Items include wearable items such as boots, belts, capes, amulets, brooches, and circlets. Bags, carpets, figurines, horns, musical instruments, and more also fall into this category.',
            },
        };
        allData.push(wiXdmgType);

        const output = {
            type: 'itemTypeCollection',
            data: allData,
        };
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        trackOutputFile('collection/itemTypeCollection.json', 'itemType', 'collection', '__collection__');
    }

    // 创建新版或旧版来源的类别副本
    private createNewVersionType(originalType: WikiItemTypeData, newSource: 'PHB' | 'DMG' | 'XPHB' | 'XDMG'): WikiItemTypeData {
        const newId = `${originalType.abbreviation}|${newSource}`;

        // 深拷贝原始数据
        const newType: WikiItemTypeData = JSON.parse(JSON.stringify(originalType));

        // 更新 ID 和来源信息
        newType.uid = `itemType_${newId}`;
        newType.id = newId;
        newType.mainSource = {
            source: newSource,
            page: originalType.mainSource.page,
        };

        // 如果有 baseItemList，保留它
        if (originalType.baseItemList) {
            newType.baseItemList = originalType.baseItemList;
        }

        return newType;
    }
}
export const itemTypeMgr = new ItemTypeMgr();

class ItemMasteryMgr implements DataMgr<ItemMastery> {
    raw: {
        zh: ItemMastery[];
        en: ItemMastery[];
    } = {
            zh: [],
            en: [],
        };
    db: Map<string, WikiItemMasteryData> = new Map();
    constructor() { }
    getId(item: ItemMastery) {
        const name = item.ENG_name ? item.ENG_name.trim() : (item.name || '').trim();
        return `${name}|${item.source}`;
    }
    loadData(zh: ItemBaseFile, en: ItemBaseFile) {
        this.raw.zh = zh.itemMastery || [];
        this.raw.en = en.itemMastery || [];
        this.db.clear();

        idMgr.compare(
            'itemMastery',
            { en: this.raw.en, zh: this.raw.zh },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        const zhMap = new Map<string, ItemMastery>();
        for (const item of this.raw.zh) {
            zhMap.set(this.getId(item), item);
        }

        for (const enMastery of this.raw.en) {
            const id = this.getId(enMastery);
            const zhMastery = zhMap.get(id);
            if (!zhMastery) {
                logger.log('ItemMasteryMgr', `未找到中文武器精通词条：${enMastery.name} (${id})`);
            }

            const masteryData: WikiItemMasteryData = {
                dataType: 'itemMastery',
                uid: `itemMastery_${id}`,
                id: id,
                mainSource: {
                    source: enMastery.source,
                    page: enMastery.page || 0,
                },
                allSources: [],
                displayName: {
                    zh: zhMastery ? zhMastery.name : null,
                    en: enMastery.name,
                },
                zh: zhMastery
                    ? {
                        name: zhMastery.name,
                        entries: zhMastery.entries || [],
                        html: parseContent(zhMastery.entries || []),
                    }
                    : null,
                en: {
                    name: enMastery.name,
                    entries: enMastery.entries || [],
                    html: parseContent(enMastery.entries || []),
                },
                srd52: enMastery.srd52,
                Rules2024: isRules2024Source(enMastery.source),
                freeRules2024: enMastery.freeRules2024,
            };

            this.db.set(id, masteryData);
        }
    }
    async generateFiles() {
        const outputPath = './output/collection/itemMasteryCollection.json';
        const output = {
            type: 'itemMasteryCollection',
            data: Array.from(this.db.values()),
        };
        await fs.writeFile(outputPath, JSON.stringify(output, null, 2), 'utf-8');
        trackOutputFile('collection/itemMasteryCollection.json', 'itemMastery', 'collection', '__collection__');
    }
}
export const itemMasteryMgr = new ItemMasteryMgr();

class BaseItemMgr implements DataMgr<ItemFileEntry> {
    raw: {
        zh: ItemBaseFile | null;
        en: ItemBaseFile | null;
    } = {
            zh: null,
            en: null,
        };
    db: Map<string, WikiItemData> = new Map();
    constructor() { }
    getId(item: ItemFileEntry): string {
        if (item.ENG_name) {
            return `${item.ENG_name.trim()}|${item.source}`;
        }
        if (!item.name) {
            return `unnamed|${item.source || 'unknown'}`;
        }
        return `${item.name.trim()}|${item.source}`;
    }

    static getItemType(item: ItemFileEntry): { type: string; subTypes?: string[] } {
        let type = 'unknown';
        let subTypes: string[] = [];
        if (item.weapon) {
            type = 'weapon';
            if (item.sword) {
                subTypes.push('sword');
            }
            if (item.crossbow) {
                subTypes.push('crossbow');
            }
            if (item.axe) {
                subTypes.push('axe');
            }
            if (item.staff) {
                subTypes.push('staff');
            }
            if (item.club) {
                subTypes.push('club');
            }
            if (item.spear) {
                subTypes.push('spear');
            }
            if (item.dagger) {
                subTypes.push('dagger');
            }
            if (item.hammer) {
                subTypes.push('hammer');
            }
            if (item.bow) {
                subTypes.push('bow');
            }
            if (item.mace) {
                subTypes.push('mace');
            }
            if (item.firearm) {
                subTypes.push('firearm');
            }
            if (item.polearm) {
                subTypes.push('polearm');
            }
            if (item.lance) {
                subTypes.push('lance');
            }
            if (item.rapier) {
                subTypes.push('rapier');
            }
            if (item.tattoo) {
                subTypes.push('tattoo');
            }
        } else if (item.ammoType) {
            type = 'ammo';
            if (item.arrow) {
                subTypes.push('arrow');
            }
            if (item.bolt) {
                subTypes.push('bolt');
            }
            if (item.cellEnergy) {
                subTypes.push('cellEnergy');
            }
            if (item.bulletFirearm) {
                subTypes.push('bulletFirearm');
            }
            if (item.bulletSling) {
                subTypes.push('bulletSling');
            }
        } else if (item.armor) {
            type = 'armor';
            //   subType = 'armor';
        } else if (item.poison) {
            type = 'poison';
            if (item.poisonTypes) {
                subTypes.push(...item.poisonTypes);
            }
        } else if (item.net) {
            type = 'net';
        } else {
            type = 'other';
        }
        return { type, subTypes: subTypes.length > 0 ? subTypes : undefined };
    }
    static getItemSources(item: ItemFileEntry): { source: string; page: number }[] {
        const sources: { source: string; page: number }[] = [];
        if (item.source) {
            sources.push({ source: item.source, page: item.page || 0 });
        }
        if (item.additionalSources) {
            sources.push(...item.additionalSources);
        }
        sources.push(...parseReprintedAsSources(item.reprintedAs));
        return sources;
    }
    reprintMap: Map<string, string[]> = new Map(); // target -> sources
    loadData(zh: ItemBaseFile, en: ItemBaseFile) {
        this.raw.zh = zh;
        this.raw.en = en;
        this.db.clear();

        idMgr.compare(
            'baseitem',
            { en: en.baseitem, zh: zh.baseitem },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        // 第一遍：建立 reprintMap
        for (const enItem of en.baseitem) {
            const id = this.getId(enItem);
            const reprintedAs = normalizeReprintedAs(enItem.reprintedAs);
            for (const target of reprintedAs) {
                if (!this.reprintMap.has(target)) {
                    this.reprintMap.set(target, []);
                }
                this.reprintMap.get(target)!.push(id);
            }
        }

        const itemMap = new Map<string, ItemFileEntry>();
        for (const enItem of en.baseitem) {
            itemMap.set(this.getId(enItem), enItem);
        }
        const zhMap = new Map<string, ItemFileEntry>();
        for (const zhItem of zh.baseitem) {
            zhMap.set(this.getId(zhItem), zhItem);
        }
        const allIds = new Set<string>([
            ...itemMap.keys(),
            ...zhMap.keys(),
        ]);
        const pairs = [...allIds].map(id => ({
            en: itemMap.get(id) || null,
            zh: zhMap.get(id) || null,
        }));
        const keySets = classifyI18nKeys(pairs, i18nKeyRules);

        const collectRelatedIds = (startId: string): string[] => {
            const visited = new Set<string>();
            const stack = [startId];
            while (stack.length > 0) {
                const currentId = stack.pop()!;
                if (visited.has(currentId)) continue;
                visited.add(currentId);

                const current = itemMap.get(currentId);
                if (current) {
                    for (const nextId of normalizeReprintedAs(current.reprintedAs)) {
                        if (!visited.has(nextId)) stack.push(nextId);
                    }
                }
                for (const nextId of this.reprintMap.get(currentId) || []) {
                    if (!visited.has(nextId)) stack.push(nextId);
                }
            }
            return [...visited];
        };

        const buildAllSources = (ids: string[]) => {
            const sources: { source: string; page: number }[] = [];
            const seen = new Set<string>();
            const addSource = (source: string, page: number) => {
                if (!source) return;
                const key = `${source}|${page}`;
                if (seen.has(key)) return;
                seen.add(key);
                sources.push({ source, page });
            };

            for (const relatedId of ids) {
                const relatedItem = itemMap.get(relatedId);
                if (!relatedItem) {
                    const fallbackSource = relatedId.split('|').pop();
                    if (fallbackSource) addSource(fallbackSource, 0);
                    continue;
                }
                for (const extra of BaseItemMgr.getItemSources(relatedItem)) {
                    addSource(extra.source, extra.page);
                }
            }
            return sources;
        };

        // 第二遍：生成数据
        for (const enItem of en.baseitem) {
            const id = this.getId(enItem);
            const zhItem = zhMap.get(id);
            if (!zhItem) {
                logger.log('BaseItemMgr', `未找到中文版本的物品：${enItem.name} (${id})`);
            }

            // 收集所有相关版本
            const relatedVersions = new Set<string>();
            normalizeReprintedAs(enItem.reprintedAs).forEach(t => relatedVersions.add(t));
            this.reprintMap.get(id)?.forEach(s => relatedVersions.add(s));

            const allSources = buildAllSources(collectRelatedIds(id));

            const split = splitRecordByI18n(enItem, zhItem, keySets, {
                emptyZhValue: '',
                skipKeys: [
                    ...i18nKeyRules.weaponKeys,
                    ...i18nKeyRules.armorKeys,
                    'recharge',
                    'rechargeAmount',
                    'charges',
                ],
                englishOnlyKeys: getEnglishOnlyKeys('item'),
            });
            const weaponGroup = buildGroupedBlock(
                enItem,
                zhItem,
                i18nKeyRules.weaponKeys,
                keySets.localizedKeys,
                ''
            );
            const armorGroup = buildGroupedBlock(
                enItem,
                zhItem,
                i18nKeyRules.armorKeys,
                keySets.localizedKeys,
                ''
            );

            const common = { ...split.common };
            delete (common as any).basicRules2024;
            
            // 确保ItemGroup的items字段被包含在common对象中，并为没有来源的物品添加|DMG后缀
            if ('items' in enItem && Array.isArray(enItem.items)) {
                common.items = enItem.items.map((item: string) => {
                    if (typeof item === 'string' && !item.includes('|')) {
                        return `${item}|DMG`;
                    }
                    return item;
                });
            }
            
            // 删除外面的bonusWeapon和critThreshold，只在weapon块中保留
            delete common.bonusWeapon;
            delete common.critThreshold;
            
            // 合并所有武器相关的键到第一层weapon块中
            const weaponBlock: Record<string, any> = {};
            
            // 添加common中的武器相关键
            if (weaponGroup.common) {
                Object.assign(weaponBlock, weaponGroup.common);
            }
            
            // 添加en中的武器相关键
            if (weaponGroup.en) {
                Object.assign(weaponBlock, weaponGroup.en);
            }
            
            // 应用武器派生数据
            applyWeaponDerived(weaponBlock, enItem);
            
            // 如果有武器数据，添加到common中
            if (Object.keys(weaponBlock).length > 0) {
                common.weapon = weaponBlock;
            }
            
            // 合并所有护甲相关的键到第一层armor块中
            const armorBlock: Record<string, any> = {};
            
            // 添加common中的护甲相关键
            if (armorGroup.common) {
                Object.assign(armorBlock, armorGroup.common);
            }
            
            // 添加en中的护甲相关键
            if (armorGroup.en) {
                Object.assign(armorBlock, armorGroup.en);
            }
            
            // 如果有护甲数据，添加到common中
            if (Object.keys(armorBlock).length > 0) {
                common.armor = armorBlock;
            }

            const enOut = { ...split.en };
            const zhOut = { ...split.zh };
            
            // 从enOut和zhOut中删除weapon和armor字段
            delete enOut.weapon;
            delete enOut.armor;
            delete zhOut.weapon;
            delete zhOut.armor;

            const enEntries = enOut.entries ?? [];
            if (Array.isArray(enEntries)) {
                enOut.html = parseContent(enEntries);
            } else if (enEntries === '') {
                enOut.html = '';
            }
            const zhEntries = zhOut.entries;
            if (Array.isArray(zhEntries)) {
                zhOut.html = parseContent(zhEntries);
            } else if (zhEntries === '') {
                zhOut.html = '';
            }
            const translator = extractTranslator(
                common,
                enOut,
                zhOut,
                zhItem as { translator?: string } | undefined,
                enItem as { translator?: string } | undefined
            );
            // 取消将英文内容添加到 zh 对象中的功能
            // appendEnglishShadowFields(zhOut, enOut);

            const itemData: WikiItemData = {
                dataType: 'item',
                uid: `item_${id}`,
                id: id,
                ...(isHomebrewSource(enItem.source) ? { ishomebrew: true } : {}),
                ...(isPartneredSource(enItem.source) ? { ispartnered: true } : {}),
                Rules2024: isRules2024Source((enItem as any).source),
                ...common,
                translator,
                isBaseItem: true,
                fork: 0,
                full: itemFluffMgr.getFull(id),
                displayName: {
                    zh: (() => {
                        if (!zhItem) return null;
                        const zhName = zhItem.name || '';
                        const enName = enItem.name || '';
                        if (zhName.trim() === enName.trim()) return null;
                        return zhItem.name;
                    })(),
                    en: enItem.name,
                },
                mainSource: {
                    source: enItem.source,
                    page: enItem.page || 0,
                },
                allSources,
                relatedVersions: relatedVersions.size > 0 ? [...relatedVersions] : undefined,
                ...(buildReprintInfo(enItem.reprintedAs, this.reprintMap.get(id) || []) as any),
                zh: Object.keys(zhOut).length > 0 ? zhOut : null,
                en: enOut,
                charge: enItem.charges
                    ? {
                        max: enItem.charges,
                        rechargeAt: enItem.recharge,
                        rechargeAmount: enItem.rechargeAmount,
                    }
                    : undefined,
                bonus: {
                    weapon: Number(enItem.bonusWeapon) || undefined,
                    weaponAttack: Number(enItem.bonusWeaponAttack) || undefined,
                    weaponDamage: Number(enItem.bonusWeaponDamage) || undefined,
                    spellAttack: Number(enItem.bonusSpellAttack) || undefined,
                    spellSaveDc: Number(enItem.bonusSpellSaveDc) || undefined,
                    ac: Number(enItem.bonusAc) || undefined,
                    savingThrow: Number(enItem.bonusSavingThrow) || undefined,
                    abilityCheck: Number(enItem.bonusAbilityCheck) || undefined,
                    proficiencyBonus: Number(enItem.bonusProficiencyBonus) || undefined,
                },
            };

            this.db.set(id, itemData);
        }
    }
    async generateFiles() {
        const outputDir = './output/item';
        const writeTasks: { filePath: string; content: string; trackPath: string; sourceId: string; uid: string }[] = [];
        const dirsToCreate = new Set<string>();

        // for each item in the db, write a file.
        for (const [id, itemData] of this.db) {
            const baseName = escapeFileName(mwUtil.getMwTitle(
                itemData.displayName.en || itemData.displayName.zh || id
            ));
            const sourceId = escapeFileName(itemData.mainSource?.source || 'UNKNOWN');
            const sourceDir = path.join(outputDir, sourceId);
            dirsToCreate.add(sourceDir);
            
            const fileName = `${baseName}.json`;
            const filePath = path.join(sourceDir, fileName);

            // 如果物品没有 type 字段，添加默认值 WI|XDMG
            if (!itemData.type) {
                itemData.type = 'WI|XDMG';
            }

            // 添加 navpills 和 isnavpill
            const navpills = (itemData as any).navpills;
            const isnavpill = isnavpillIds.has(id);

            // 创建处理过的数据对象
            const processedData: any = { ...itemData };
            
            // 删除 navpills（如果存在），后面会重新添加到正确位置
            delete processedData.navpills;
            
            // 重新构建对象，调整顺序
            const reorderedData: Record<string, any> = {};
            const keys = Object.keys(processedData);
            let insertedFullFields = false;
            
            for (const key of keys) {
                reorderedData[key] = processedData[key];
                // 在 full 字段前插入 navpills 和 isnavpill
                if (key === 'full' && !insertedFullFields) {
                    if (navpills) reorderedData.navpills = true;
                    if (isnavpill) reorderedData.isnavpill = true;
                    insertedFullFields = true;
                }
            }
            
            // 如果没有触发 full 字段的判断，则在最后添加
            if (!insertedFullFields) {
                if (navpills) reorderedData.navpills = true;
                if (isnavpill) reorderedData.isnavpill = true;
            }

            // 添加 itemtype 字段（type 去掉 | 后面的部分）
            reorderedData.itemtype = reorderedData.type.split('|')[0];

            // 添加 simpletype 字段（简略分类）
            const simpletype = this.getSimpleType(reorderedData.type);
            reorderedData.simpletype = simpletype;

            // 添加 MItype 字段（当 rarity 为指定值时）
            const validRarities = ['common', 'uncommon', 'rare', 'very rare', 'legendary', 'artifact', 'varies'];
            if (reorderedData.rarity && validRarities.includes(reorderedData.rarity)) {
                reorderedData.MItype = simpletype;
                // 添加 MagicItem 字段
                reorderedData.MagicItem = true;
            }

            // 替换 {=bonusWeapon} 和 {=bonusWeaponDamage} 为 {@bonusweapon +数值}
            const finalProcessedData = processBonusReplacements(reorderedData);

            writeTasks.push({
                filePath,
                content: JSON.stringify(finalProcessedData, null, 2),
                trackPath: `item/${sourceId}/${fileName}`,
                sourceId,
                uid: id,
            });
        }

        // 预创建所有目录
        for (const dir of dirsToCreate) {
            await fs.mkdir(dir, { recursive: true });
        }

        // 分批并行写入文件（每批 100 个）
        const BATCH_SIZE = 100;
        for (let i = 0; i < writeTasks.length; i += BATCH_SIZE) {
            const batch = writeTasks.slice(i, i + BATCH_SIZE);
            await Promise.all(batch.map(task =>
                fs.writeFile(task.filePath, normalizeEntityJson(task.content), 'utf-8')
                    .then(() => trackOutputFile(task.trackPath, 'item', task.sourceId, task.uid))
            ));
        }
    }

    // 获取物品的简略分类
    private getSimpleType(type: string): string {
        const typeAbbr = type.split('|')[0];
        
        // 【装备】
        // 武器
        if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
            return '武器';
        }
        // 护甲
        if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
            return '护甲';
        }
        // 工具
        if (typeAbbr === 'T' || typeAbbr === 'AT') {
            return '工具';
        }
        // 冒险装备
        if (typeAbbr === 'G') {
            return '冒险装备';
        }
        // 坐骑与载具
        if (typeAbbr === 'VEH' || typeAbbr === 'MNT' || typeAbbr === 'AIR' || typeAbbr === 'SHP' || typeAbbr === 'SPC' || typeAbbr === 'TAH') {
            return '坐骑与载具';
        }
        // 服务
        if (typeAbbr === 'FD') {
            return '食物和饮品';
        }
        
        // 【宝藏】
        // 钱币
        if (typeAbbr === '$C') {
            return '钱币';
        }
        // 贸易金属条
        if (typeAbbr === 'TB') {
            return '贸易金属条';
        }
        // 商业货物
        if (typeAbbr === 'TG') {
            return '商业货物';
        }
        // 宝石
        if (typeAbbr === '$G') {
            return '宝石';
        }
        // 艺术品
        if (typeAbbr === '$A') {
            return '艺术品';
        }
        
        // 【魔法物品】
        // 护甲
        if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
            return '护甲';
        }
        // 药水
        if (typeAbbr === 'P') {
            return '药水';
        }
        // 戒指
        if (typeAbbr === 'RG') {
            return '戒指';
        }
        // 权杖
        if (typeAbbr === 'RD') {
            return '权杖';
        }
        // 卷轴
        if (typeAbbr === 'SC') {
            return '卷轴';
        }
        // 法杖
        if (typeAbbr === 'SCF') {
            return '法杖';
        }
        // 魔杖
        if (typeAbbr === 'WD') {
            return '魔杖';
        }
        // 武器
        if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
            return '武器';
        }
        // 奇物
        if (typeAbbr === 'OTH' || typeAbbr === 'INS' || typeAbbr === 'WI') {
            return '奇物';
        }
        
        return '其他';
    }
}
export const baseItemMgr = new BaseItemMgr();
class ItemMgr implements DataMgr<ItemFileEntry> {
    raw: {
        zh: ItemFile | null;
        en: ItemFile | null;
    } = {
            zh: null,
            en: null,
        };
    db: Map<string, WikiItemData> = new Map();
    baseItems: BaseItemMgr;
    reprintMap: Map<string, string[]> = new Map(); // target -> sources

    constructor(baseItems: BaseItemMgr) {
        this.baseItems = baseItems;
    }

    getId(item: ItemFileEntry): string {
        if (item.ENG_name) {
            return `${item.ENG_name.trim()}|${item.source}`;
        }
        if (!item.name) {
            return `unnamed|${item.source || 'unknown'}`;
        }
        return `${item.name.trim()}|${item.source}`;
    }
    loadData(zh: ItemFile, en: ItemFile) {
        this.raw.zh = zh;
        this.raw.en = en;
        this.db.clear();

        const enItems = [...(en.item || []), ...(en.itemGroup || [])];
        const zhItems = [...(zh.item || []), ...(zh.itemGroup || [])];

        idMgr.compare(
            'item',
            { en: enItems, zh: zhItems },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        // 第一遍：建立 reprintMap
        for (const enItem of enItems) {
            const id = this.getId(enItem);
            const reprintedAs = normalizeReprintedAs(enItem.reprintedAs);
            for (const target of reprintedAs) {
                if (!this.reprintMap.has(target)) {
                    this.reprintMap.set(target, []);
                }
                this.reprintMap.get(target)!.push(id);
            }
        }

        const itemMap = new Map<string, ItemFileEntry | ItemGroup>();
        for (const enItem of enItems) {
            itemMap.set(this.getId(enItem), enItem);
        }
        const zhMap = new Map<string, ItemFileEntry | ItemGroup>();
        for (const zhItem of zhItems) {
            zhMap.set(this.getId(zhItem), zhItem);
        }
        const allIds = new Set<string>([
            ...itemMap.keys(),
            ...zhMap.keys(),
        ]);
        const pairs = [...allIds].map(id => ({
            en: itemMap.get(id) || null,
            zh: zhMap.get(id) || null,
        }));
        const keySets = classifyI18nKeys(pairs, i18nKeyRules);

        const collectRelatedIds = (startId: string): string[] => {
            const visited = new Set<string>();
            const stack = [startId];
            while (stack.length > 0) {
                const currentId = stack.pop()!;
                if (visited.has(currentId)) continue;
                visited.add(currentId);

                const current = itemMap.get(currentId);
                if (current) {
                    for (const nextId of normalizeReprintedAs(current.reprintedAs)) {
                        if (!visited.has(nextId)) stack.push(nextId);
                    }
                }
                for (const nextId of this.reprintMap.get(currentId) || []) {
                    if (!visited.has(nextId)) stack.push(nextId);
                }
            }
            return [...visited];
        };

        const buildAllSources = (ids: string[]) => {
            const sources: { source: string; page: number }[] = [];
            const seen = new Set<string>();
            const addSource = (source: string, page: number) => {
                if (!source) return;
                const key = `${source}|${page}`;
                if (seen.has(key)) return;
                seen.add(key);
                sources.push({ source, page });
            };

            for (const relatedId of ids) {
                const relatedItem = itemMap.get(relatedId);
                if (!relatedItem) {
                    const fallbackSource = relatedId.split('|').pop();
                    if (fallbackSource) addSource(fallbackSource, 0);
                    continue;
                }
                for (const extra of BaseItemMgr.getItemSources(relatedItem)) {
                    addSource(extra.source, extra.page);
                }
            }
            return sources;
        };

        // 建立从childId到所有可能parentId列表的映射
        const parentsByChild = new Map<string, string[]>();
        
        // 从 itemGroup 中收集 parent-child 关系
        for (const group of en.itemGroup || []) {
            const parentId = this.getId(group);
            for (const childId of group.items || []) {
                // 为没有来源后缀的物品添加|DMG后缀，确保格式一致
                let processedChildId = childId;
                if (typeof processedChildId === 'string' && !processedChildId.includes('|')) {
                    processedChildId = `${processedChildId}|DMG`;
                }
                if (!parentsByChild.has(processedChildId)) {
                    parentsByChild.set(processedChildId, []);
                }
                parentsByChild.get(processedChildId)!.push(parentId);
            }
        }
        
        // 从普通 item 中收集 parent-child 关系（处理有 items 字段的物品）
        for (const item of en.item || []) {
            if ('items' in item && Array.isArray(item.items)) {
                const parentId = this.getId(item);
                for (const childId of item.items) {
                    // 为没有来源后缀的物品添加|DMG后缀，确保格式一致
                    let processedChildId = childId;
                    if (typeof processedChildId === 'string' && !processedChildId.includes('|')) {
                        processedChildId = `${processedChildId}|DMG`;
                    }
                    if (!parentsByChild.has(processedChildId)) {
                        parentsByChild.set(processedChildId, []);
                    }
                    parentsByChild.get(processedChildId)!.push(parentId);
                }
            }
        }

        // 优先选择名字不含(*)的parent
        const selectBestParent = (parents: string[]): string => {
            // 首先尝试找不含(*)的
            const nonStarParents = parents.filter(p => !p.includes('*'));
            if (nonStarParents.length > 0) {
                return nonStarParents[0];
            }
            // 如果都有(*)，返回第一个
            return parents[0];
        };

        const getParent = (id: string): string | undefined => {
            const parents = parentsByChild.get(id);
            if (!parents || parents.length === 0) return undefined;
            return selectBestParent(parents);
        };

        const getTopSuperior = (id: string): string | undefined => {
            const firstParent = getParent(id);
            if (!firstParent) return undefined;
            const visited = new Set<string>([id]);
            let current = firstParent;
            while (true) {
                const nextParents = parentsByChild.get(current);
                if (!nextParents || nextParents.length === 0 || visited.has(current)) break;
                visited.add(current);
                current = selectBestParent(nextParents);
            }
            return current;
        };

        const getForkDepth = (id: string): number => {
            const visited = new Set<string>([id]);
            let depth = 0;
            let current = id;
            while (true) {
                const nextParents = parentsByChild.get(current);
                if (!nextParents || nextParents.length === 0) break;
                const parent = selectBestParent(nextParents);
                if (visited.has(parent)) break;
                visited.add(parent);
                depth += 1;
                current = parent;
            }
            return depth;
        };

        // 第二遍：生成数据
        for (const enItem of enItems) {
            const id = this.getId(enItem);
            const origin = getParent(id);
            const superior = getTopSuperior(id);
            const fork = getForkDepth(id);

            const zhItem = zhMap.get(id);
            if (!zhItem) {
                logger.log('ItemMgr', `${id}: 未找到中文版本的物品：${enItem.name} `);
            }
            // 收集所有相关版本
            const relatedVersions = new Set<string>();
            normalizeReprintedAs(enItem.reprintedAs).forEach(t => relatedVersions.add(t));
            this.reprintMap.get(id)?.forEach(s => relatedVersions.add(s));

            const allSources = buildAllSources(collectRelatedIds(id));

            const split = splitRecordByI18n(enItem, zhItem, keySets, {
                emptyZhValue: '',
                skipKeys: [
                    ...i18nKeyRules.weaponKeys,
                    ...i18nKeyRules.armorKeys,
                    'recharge',
                    'rechargeAmount',
                    'charges',
                ],
                englishOnlyKeys: getEnglishOnlyKeys('item'),
            });
            const weaponGroup = buildGroupedBlock(
                enItem,
                zhItem,
                i18nKeyRules.weaponKeys,
                keySets.localizedKeys,
                ''
            );
            const armorGroup = buildGroupedBlock(
                enItem,
                zhItem,
                i18nKeyRules.armorKeys,
                keySets.localizedKeys,
                ''
            );

            const common = { ...split.common };
            delete (common as any).basicRules2024;
            
            // 确保ItemGroup的items字段被包含在common对象中，并为没有来源的物品添加|DMG后缀
            if ('items' in enItem && Array.isArray(enItem.items)) {
                common.items = enItem.items.map((item: string) => {
                    if (typeof item === 'string' && !item.includes('|')) {
                        return `${item}|DMG`;
                    }
                    return item;
                });
            }
            
            // 删除外面的bonusWeapon和critThreshold，只在weapon块中保留
            delete common.bonusWeapon;
            delete common.critThreshold;
            
            // 合并所有武器相关的键到第一层weapon块中
            const weaponBlock: Record<string, any> = {};
            
            // 添加common中的武器相关键
            if (weaponGroup.common) {
                Object.assign(weaponBlock, weaponGroup.common);
            }
            
            // 添加en中的武器相关键
            if (weaponGroup.en) {
                Object.assign(weaponBlock, weaponGroup.en);
            }
            
            // 应用武器派生数据
            applyWeaponDerived(weaponBlock, enItem);
            
            // 如果有武器数据，添加到common中
            if (Object.keys(weaponBlock).length > 0) {
                common.weapon = weaponBlock;
            }
            
            // 合并所有护甲相关的键到第一层armor块中
            const armorBlock: Record<string, any> = {};
            
            // 添加common中的护甲相关键
            if (armorGroup.common) {
                Object.assign(armorBlock, armorGroup.common);
            }
            
            // 添加en中的护甲相关键
            if (armorGroup.en) {
                Object.assign(armorBlock, armorGroup.en);
            }
            
            // 如果有护甲数据，添加到common中
            if (Object.keys(armorBlock).length > 0) {
                common.armor = armorBlock;
            }

            const enOut = { ...split.en };
            const zhOut = { ...split.zh };
            
            // 从enOut和zhOut中删除weapon和armor字段
            delete enOut.weapon;
            delete enOut.armor;
            delete zhOut.weapon;
            delete zhOut.armor;

            const enEntries = enOut.entries ?? [];
            if (Array.isArray(enEntries)) {
                enOut.html = parseContent(enEntries);
            } else if (enEntries === '') {
                enOut.html = '';
            }
            const zhEntries = zhOut.entries;
            if (Array.isArray(zhEntries)) {
                zhOut.html = parseContent(zhEntries);
            } else if (zhEntries === '') {
                zhOut.html = '';
            }
            const translator = extractTranslator(
                common,
                enOut,
                zhOut,
                zhItem as { translator?: string } | undefined,
                enItem as { translator?: string } | undefined
            );
            // 取消将英文内容添加到 zh 对象中的功能
            // appendEnglishShadowFields(zhOut, enOut);
            const superiorfork = buildSuperiorfork({ origin, superior, fork });

            const itemData: WikiItemData = {
                dataType: 'item',
                uid: `item_${id} `,
                id: id,
                ...(isHomebrewSource(enItem.source) ? { ishomebrew: true } : {}),
                ...(isPartneredSource(enItem.source) ? { ispartnered: true } : {}),
                Rules2024: isRules2024Source((enItem as any).source),
                ...common,
                translator,
                isBaseItem: false,
                ...(superiorfork ? { superiorfork } : {}),
                full: itemFluffMgr.getFull(id),
                displayName: {
                    zh: (() => {
                        if (!zhItem) return null;
                        const zhName = zhItem.name || '';
                        const enName = enItem.name || '';
                        if (zhName.trim() === enName.trim()) return null;
                        return zhItem.name;
                    })(),
                    en: enItem.name,
                },
                mainSource: {
                    source: enItem.source,
                    page: enItem.page || 0,
                },
                allSources,
                relatedVersions: relatedVersions.size > 0 ? [...relatedVersions] : undefined,
                ...(buildReprintInfo(enItem.reprintedAs, this.reprintMap.get(id) || []) as any),
                zh: Object.keys(zhOut).length > 0 ? zhOut : null,
                en: enOut,

                charge: enItem.charges
                    ? {
                        max: enItem.charges,
                        rechargeAt: enItem.recharge,
                        rechargeAmount: enItem.rechargeAmount,
                    }
                    : undefined,
                bonus: {
                    weapon: Number(enItem.bonusWeapon) || undefined,
                    weaponAttack: Number(enItem.bonusWeaponAttack) || undefined,
                    weaponDamage: Number(enItem.bonusWeaponDamage) || undefined,
                    spellAttack: Number(enItem.bonusSpellAttack) || undefined,
                    spellSaveDc: Number(enItem.bonusSpellSaveDc) || undefined,
                    ac: Number(enItem.bonusAc) || undefined,
                    savingThrow: Number(enItem.bonusSavingThrow) || undefined,
                    abilityCheck: Number(enItem.bonusAbilityCheck) || undefined,
                    proficiencyBonus: Number(enItem.bonusProficiencyBonus) || undefined,
                },
            };

            this.db.set(id, itemData);
            
            // 如果该物品也是基础物品，更新 baseItemMgr 中的 superiorfork
            const baseItem = this.baseItems.db.get(id);
            if (baseItem && superiorfork) {
                baseItem.superiorfork = superiorfork;
            }
        }
        
        // 遍历 parentsByChild 映射，更新 baseItemMgr.db 中所有有父物品的基础物品的 superiorfork
        for (const [childId, parents] of parentsByChild) {
            const baseItem = this.baseItems.db.get(childId);
            if (baseItem && !baseItem.superiorfork) {
                const origin = selectBestParent(parents);
                const superior = getTopSuperior(childId);
                const fork = getForkDepth(childId);
                const superiorfork = buildSuperiorfork({ origin, superior, fork });
                if (superiorfork) {
                    baseItem.superiorfork = superiorfork;
                }
            }
        }
    }
    async generateFiles() {
        const outputDir = './output/item';
        const writeTasks: { filePath: string; content: string; trackPath: string; sourceId: string; uid: string }[] = [];
        const dirsToCreate = new Set<string>();

        for (const [id, itemData] of this.db) {
            const baseName = escapeFileName(mwUtil.getMwTitle(
                itemData.displayName.en || itemData.displayName.zh || id
            ));
            const sourceId = escapeFileName(itemData.mainSource?.source || 'UNKNOWN');
            const sourceDir = path.join(outputDir, sourceId);
            dirsToCreate.add(sourceDir);
            
            const fileName = `${baseName}.json`;
            const filePath = path.join(sourceDir, fileName);

            // 如果物品没有 type 字段，添加默认值 WI|XDMG
            if (!itemData.type) {
                itemData.type = 'WI|XDMG';
            }

            // 添加 navpills 和 isnavpill
            const navpills = (itemData as any).navpills;
            const isnavpill = isnavpillIds.has(id);

            // 创建处理过的数据对象
            const processedData: any = { ...itemData };
            
            // 删除 navpills（如果存在），后面会重新添加到正确位置
            delete processedData.navpills;
            
            // 重新构建对象，调整顺序
            const reorderedData: Record<string, any> = {};
            const keys = Object.keys(processedData);
            let insertedFullFields = false;
            
            for (const key of keys) {
                reorderedData[key] = processedData[key];
                // 在 full 字段前插入 navpills 和 isnavpill
                if (key === 'full' && !insertedFullFields) {
                    if (navpills) reorderedData.navpills = true;
                    if (isnavpill) reorderedData.isnavpill = true;
                    insertedFullFields = true;
                }
            }
            
            // 如果没有触发 full 字段的判断，则在最后添加
            if (!insertedFullFields) {
                if (navpills) reorderedData.navpills = true;
                if (isnavpill) reorderedData.isnavpill = true;
            }

            // 添加 itemtype 字段（type 去掉 | 后面的部分）
            reorderedData.itemtype = reorderedData.type.split('|')[0];

            // 添加 simpletype 字段（简略分类）
            const typeAbbr = reorderedData.type.split('|')[0];
            let simpletype = '其他';
            
            // 【装备】
            if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
                simpletype = '武器';
            } else if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
                simpletype = '护甲';
            } else if (typeAbbr === 'T' || typeAbbr === 'AT') {
                simpletype = '工具';
            } else if (typeAbbr === 'G') {
                simpletype = '冒险用品';
            } else if (typeAbbr === 'VEH' || typeAbbr === 'MNT' || typeAbbr === 'AIR' || typeAbbr === 'SHP' || typeAbbr === 'SPC' || typeAbbr === 'TAH') {
                simpletype = '坐骑与载具';
            } else if (typeAbbr === 'FD') {
                simpletype = '食物和饮品';
            }
            // 【宝藏】
            else if (typeAbbr === '$C') {
                simpletype = '钱币';
            } else if (typeAbbr === 'TB') {
                simpletype = '贸易金属条';
            } else if (typeAbbr === 'TG') {
                simpletype = '商业货物';
            } else if (typeAbbr === '$G') {
                simpletype = '宝石';
            } else if (typeAbbr === '$A') {
                simpletype = '艺术品';
            }
            // 【魔法物品】
            else if (typeAbbr === 'P') {
                simpletype = '药水';
            } else if (typeAbbr === 'RG') {
                simpletype = '戒指';
            } else if (typeAbbr === 'RD') {
                simpletype = '权杖';
            } else if (typeAbbr === 'SC') {
                simpletype = '卷轴';
            } else if (typeAbbr === 'SCF') {
                simpletype = '法杖';
            } else if (typeAbbr === 'WD') {
                simpletype = '魔杖';
            } else if (typeAbbr === 'OTH' || typeAbbr === 'INS' || typeAbbr === 'WI') {
                simpletype = '奇物';
            }
            
            reorderedData.simpletype = simpletype;

            // 添加 MItype 字段（当 rarity 为指定值时）
            const validRarities = ['common', 'uncommon', 'rare', 'very rare', 'legendary', 'artifact', 'varies'];
            if (reorderedData.rarity && validRarities.includes(reorderedData.rarity)) {
                reorderedData.MItype = simpletype;
                // 添加 MagicItem 字段
                reorderedData.MagicItem = true;
            }

            // 替换 {=bonusWeapon} 和 {=bonusWeaponDamage} 为 {@bonusweapon +数值}
            const finalProcessedData = processBonusReplacements(reorderedData);

            writeTasks.push({
                filePath,
                content: JSON.stringify(finalProcessedData, null, 2),
                trackPath: `item/${sourceId}/${fileName}`,
                sourceId,
                uid: id,
            });
        }

        // 预创建所有目录
        for (const dir of dirsToCreate) {
            await fs.mkdir(dir, { recursive: true });
        }

        // 分批并行写入文件（每批 100 个）
        const BATCH_SIZE = 100;
        for (let i = 0; i < writeTasks.length; i += BATCH_SIZE) {
            const batch = writeTasks.slice(i, i + BATCH_SIZE);
            await Promise.all(batch.map(task =>
                fs.writeFile(task.filePath, normalizeEntityJson(task.content), 'utf-8')
                    .then(() => trackOutputFile(task.trackPath, 'item', task.sourceId, task.uid))
            ));
        }
    }

    // 获取物品的简略分类
    private getSimpleType(type: string): string {
        const typeAbbr = type.split('|')[0];
        
        // 【装备】
        // 武器
        if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
            return '武器';
        }
        // 护甲
        if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
            return '护甲';
        }
        // 工具
        if (typeAbbr === 'T' || typeAbbr === 'AT') {
            return '工具';
        }
        // 冒险装备
        if (typeAbbr === 'G') {
            return '冒险用品';
        }
        // 坐骑与载具
        if (typeAbbr === 'VEH' || typeAbbr === 'MNT' || typeAbbr === 'AIR' || typeAbbr === 'SHP' || typeAbbr === 'SPC' || typeAbbr === 'TAH') {
            return '坐骑与载具';
        }
        // 服务
        if (typeAbbr === 'FD') {
            return '食物和饮品';
        }
        
        // 【宝藏】
        // 钱币
        if (typeAbbr === '$C') {
            return '钱币';
        }
        // 贸易金属条
        if (typeAbbr === 'TB') {
            return '贸易金属条';
        }
        // 商业货物
        if (typeAbbr === 'TG') {
            return '商业货物';
        }
        // 宝石
        if (typeAbbr === '$G') {
            return '宝石';
        }
        // 艺术品
        if (typeAbbr === '$A') {
            return '艺术品';
        }
        
        // 【魔法物品】
        // 护甲
        if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
            return '护甲';
        }
        // 药水
        if (typeAbbr === 'P') {
            return '药水';
        }
        // 戒指
        if (typeAbbr === 'RG') {
            return '戒指';
        }
        // 权杖
        if (typeAbbr === 'RD') {
            return '权杖';
        }
        // 卷轴
        if (typeAbbr === 'SC') {
            return '卷轴';
        }
        // 法杖
        if (typeAbbr === 'SCF') {
            return '法杖';
        }
        // 魔杖
        if (typeAbbr === 'WD') {
            return '魔杖';
        }
        // 武器
        if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
            return '武器';
        }
        // 奇物
        if (typeAbbr === 'OTH' || typeAbbr === 'INS' || typeAbbr === 'WI') {
            return '奇物';
        }
        
        return '其他';
    }
}
export const itemMgr = new ItemMgr(baseItemMgr);

class MagicVariantMgr implements DataMgr<MagicVariantEntry> {
    raw: {
        zh: MagicVariantEntry[];
        en: MagicVariantEntry[];
    } = {
            zh: [],
            en: [],
        };
    db: Map<string, WikiItemData> = new Map();
    reprintMap: Map<string, string[]> = new Map(); // target -> sources
    baseItems: BaseItemMgr;
    items: ItemMgr;

    constructor(baseItems: BaseItemMgr, items: ItemMgr) {
        this.baseItems = baseItems;
        this.items = items;
    }

    private getSource(item: MagicVariantEntry): string {
        return (
            item.inherits?.source ||
            item.source ||
            (item.type ? item.type.split('|').pop() || '' : '')
        );
    }

    private getEntries(item: MagicVariantEntry) {
        if (item.entries && item.entries.length > 0) return item.entries;
        return item.inherits?.entries || [];
    }

    private getReprintedAs(item: MagicVariantEntry): string[] {
        return normalizeReprintedAs(item.reprintedAs || item.inherits?.reprintedAs);
    }

    private getVariantDisplayName(item: MagicVariantEntry, baseName: string): string {
        const prefix = item.inherits?.namePrefix || '';
        const suffix = item.inherits?.nameSuffix || '';
        return `${prefix}${baseName}${suffix}`.trim();
    }

    private getVariantMergeData(item: MagicVariantEntry) {
        const result: Record<string, any> = {
            ...(item.inherits || {}),
            entries: this.getEntries(item),
        };
        if (item.translator) {
            result.translator = item.translator;
        }
        return result;
    }

    private getBaseSourcePriority(source?: string): number {
        const normalized = String(source || '').toUpperCase();
        if (normalized === 'XPHB') return 0;
        if (normalized === 'PHB') return 1;
        return 2;
    }

    private isExactWeaponGenericRequires(requires?: MagicVariantRequire[]): boolean {
        if (!requires || requires.length !== 1) return false;
        const only = requires[0];
        const keys = Object.keys(only);
        return keys.length === 1 && only.weapon === true;
    }

    private isValueMatch(
        baseValue: any,
        expected: any,
        key: string
    ): boolean {
        if (expected === undefined) return true;
        if (Array.isArray(expected)) {
            if (Array.isArray(baseValue)) {
                return expected.some(v => baseValue.includes(v));
            }
            return expected.includes(baseValue);
        }
        if (typeof expected === 'boolean') {
            return Boolean(baseValue) === expected;
        }
        if (key === 'name' || key === 'source' || key === 'weaponCategory') {
            return String(baseValue || '').toLowerCase() === String(expected).toLowerCase();
        }
        if (key === 'property') {
            const baseProps = Array.isArray(baseValue) ? baseValue : [];
            return baseProps.includes(expected);
        }
        if (key === 'type') {
            // type 支持精确匹配或前缀匹配（如 "M" 匹配 "M|PHB"、"M|XPHB"）
            const baseStr = String(baseValue || '');
            const expectedStr = String(expected);
            return baseStr === expectedStr || baseStr.startsWith(expectedStr + '|');
        }
        return baseValue === expected;
    }

    private matchesConstraint(baseItem: ItemFileEntry, constraint: MagicVariantRequire): boolean {
        const entries = Object.entries(constraint);
        if (entries.length === 0) return false;
        for (const [key, expected] of entries) {
            const actual = (baseItem as Record<string, any>)[key];
            if (!this.isValueMatch(actual, expected, key)) return false;
        }
        return true;
    }

    private matchesRequires(baseItem: ItemFileEntry, requires?: MagicVariantRequire[]): boolean {
        if (!requires || requires.length === 0) return false;
        return requires.some(req => this.matchesConstraint(baseItem, req));
    }

    private matchesExcludes(baseItem: ItemFileEntry, excludes?: MagicVariantRequire): boolean {
        if (!excludes) return false;
        return this.matchesConstraint(baseItem, excludes);
    }

    private getBaseCandidates(
        enItem: MagicVariantEntry,
        baseEnItems: ItemFileEntry[]
    ): ItemFileEntry[] {
        const requires = enItem.requires;
        if (!requires || requires.length === 0) return [];

        let candidates: ItemFileEntry[];
        if (this.isExactWeaponGenericRequires(requires)) {
            const weaponTypes = new Set(['M', 'M|PHB', 'M|XPHB', 'R', 'R|PHB', 'R|XPHB']);
            candidates = baseEnItems.filter(
                it => Boolean(it.weapon) && weaponTypes.has(String(it.type || ''))
            );
        } else {
            candidates = baseEnItems.filter(it => this.matchesRequires(it, requires));
        }

        if (enItem.excludes) {
            candidates = candidates.filter(it => !this.matchesExcludes(it, enItem.excludes));
        }
        return candidates;
    }

    private mergeVariantWithBase(
        baseItem: ItemFileEntry,
        variantData: Record<string, any>,
        mergedName: string,
        source: string,
        page: number,
        baseItemRef: string
    ): Record<string, any> {
        const blockedKeys = new Set([
            'name',
            'ENG_name',
            'type',
            'source',
            'page',
            'requires',
            'excludes',
            'inherits',
            'reprintedAs',
            'entries',
        ]);

        const out: Record<string, any> = { ...baseItem };
        for (const [key, value] of Object.entries(variantData)) {
            if (value === undefined || blockedKeys.has(key)) continue;
            out[key] = value;
        }

        out.name = mergedName;
        out.source = source;
        out.page = page;
        out.type = baseItem.type;
        out.entries = variantData.entries ?? [];
        out.baseItem = baseItemRef;

        if (variantData.bonusWeapon !== undefined && out.bonusWeapon === undefined) {
            out.bonusWeapon = variantData.bonusWeapon;
        }
        if (variantData.critThreshold !== undefined && out.critThreshold === undefined) {
            out.critThreshold = variantData.critThreshold;
        }

        return out;
    }

    private buildVariantItemData(
        enItem: Record<string, any>,
        zhItem: Record<string, any> | null | undefined,
        opts: {
            id: string;
            source: string;
            page: number;
            allSources: { source: string; page: number }[];
            relatedVersions?: Set<string>;
            rarity?: string;
            origin?: string;
            superior?: string;
            fork?: number;
            full?: {
                en?: ItemFluffContent;
                zh?: ItemFluffContent;
            };
        }
    ): WikiItemData {
        const localKeySets = classifyI18nKeys([{ en: enItem, zh: zhItem || null }], i18nKeyRules);
        const split = splitRecordByI18n(enItem, zhItem, localKeySets, {
            emptyZhValue: '',
            skipKeys: [
                ...i18nKeyRules.weaponKeys,
                ...i18nKeyRules.armorKeys,
                'recharge',
                'rechargeAmount',
                'charges',
            ],
            englishOnlyKeys: getEnglishOnlyKeys('magicvariant'),
        });
        const weaponGroup = buildGroupedBlock(
            enItem,
            zhItem,
            i18nKeyRules.weaponKeys,
            localKeySets.localizedKeys,
            ''
        );
        const armorGroup = buildGroupedBlock(
            enItem,
            zhItem,
            i18nKeyRules.armorKeys,
            localKeySets.localizedKeys,
            ''
        );

        const common = { ...split.common };
            delete (common as any).basicRules2024;
        delete common.bonusWeapon;
        delete common.critThreshold;

        const weaponBlock: Record<string, any> = {};
        if (weaponGroup.common) {
            Object.assign(weaponBlock, weaponGroup.common);
        }
        if (weaponGroup.en) {
            Object.assign(weaponBlock, weaponGroup.en);
        }
        applyWeaponDerived(weaponBlock, enItem as ItemFileEntry);
        if (Object.keys(weaponBlock).length > 0) {
            common.weapon = weaponBlock;
        }

        const armorBlock: Record<string, any> = {};
        if (armorGroup.common) {
            Object.assign(armorBlock, armorGroup.common);
        }
        if (armorGroup.en) {
            Object.assign(armorBlock, armorGroup.en);
        }
        if (Object.keys(armorBlock).length > 0) {
            common.armor = armorBlock;
        }

        const enOut = { ...split.en };
        const zhOut = { ...split.zh };
        delete enOut.weapon;
        delete enOut.armor;
        delete zhOut.weapon;
        delete zhOut.armor;

        const enEntries = enOut.entries ?? [];
        if (Array.isArray(enEntries)) {
            enOut.html = parseContent(enEntries);
        } else if (enEntries === '') {
            enOut.html = '';
        }
        const zhEntries = zhOut.entries;
        if (Array.isArray(zhEntries)) {
            zhOut.html = parseContent(zhEntries);
        } else if (zhEntries === '') {
            zhOut.html = '';
        }

        const translator = extractTranslator(
            common,
            enOut,
            zhOut,
            zhItem as { translator?: string } | undefined,
            enItem as { translator?: string } | undefined
        );

        // 处理 inherits 相关逻辑
        // 判断是否是衍生文件：有 origin 字段且 origin 与当前 id 不同，并且有 baseItem 字段（表示是在 inherits 基础上新生成的）
        const isInheritsDerived = opts.origin && opts.origin !== opts.id && enItem.baseItem;
        // 判断是否是基础 inherits 文件：有 inherits 字段但不是衍生文件
        const isInheritsBase = enItem.inherits && !isInheritsDerived;

        // 对于基础 inherits 文件，在 zh.inherits 中添加 ENG_namePrefix
        if (isInheritsBase && zhOut.inherits) {
            const enNamePrefix = enOut.inherits?.namePrefix;
            if (enNamePrefix) {
                zhOut.inherits.ENG_namePrefix = enNamePrefix;
            }
        }

        // 对于衍生文件，添加 inheritsreq: true 并删除英文影子字段
        if (isInheritsDerived) {
            // 删除 zh 中的英文影子字段
            delete zhOut.namePrefix_en;
            delete zhOut.entries_en;
            delete zhOut.html_en;
            delete zhOut.baseItem_en;
            delete zhOut.ENG_name;
            delete zhOut.ENG_namePrefix;
            // 删除最上层的 value 字段
            delete common.value;
        }

        // 只有非 inherits 相关的文件才添加英文影子字段
        if (!isInheritsBase && !isInheritsDerived) {
            // 取消将英文内容添加到 zh 对象中的功能
            // appendEnglishShadowFields(zhOut, enOut);
        }

        const superiorfork = buildSuperiorfork(
            {
                superior: opts.superior,
                origin: opts.origin,
                fork: opts.fork,
            },
            isInheritsDerived
        );

        return {
            dataType: 'item',
            uid: `item_${opts.id}`,
            id: opts.id,
            ...(isHomebrewSource(opts.source) ? { ishomebrew: true } : {}),
            ...(isPartneredSource(opts.source) ? { ispartnered: true } : {}),
            Rules2024: isRules2024Source(enItem.source),
            ...common,
            translator,
            rarity: opts.rarity ?? enItem.rarity,
            isBaseItem: false,
            ...(superiorfork ? { superiorfork } : {}),
            full: opts.full,
            displayName: {
                zh: (() => {
                    if (!zhItem) return null;
                    if (String(zhItem.name || '').trim() === String(enItem.name || '').trim()) return null;
                    return String(zhItem.name || '');
                })(),
                en: String(enItem.name || ''),
            },
            mainSource: {
                source: opts.source,
                page: opts.page,
            },
            allSources: opts.allSources,
            relatedVersions:
                opts.relatedVersions && opts.relatedVersions.size > 0
                    ? [...opts.relatedVersions]
                    : undefined,
            zh: Object.keys(zhOut).length > 0 ? zhOut : null,
            en: enOut,
            charge: enItem.charges
                ? {
                    max: enItem.charges,
                    rechargeAt: enItem.recharge,
                    rechargeAmount: enItem.rechargeAmount,
                }
                : undefined,
            bonus: {
                weapon: Number(enItem.bonusWeapon) || undefined,
                weaponAttack: Number(enItem.bonusWeaponAttack) || undefined,
                weaponDamage: Number(enItem.bonusWeaponDamage) || undefined,
                spellAttack: Number(enItem.bonusSpellAttack) || undefined,
                spellSaveDc: Number(enItem.bonusSpellSaveDc) || undefined,
                ac: Number(enItem.bonusAc) || undefined,
                savingThrow: Number(enItem.bonusSavingThrow) || undefined,
                abilityCheck: Number(enItem.bonusAbilityCheck) || undefined,
                proficiencyBonus: Number(enItem.bonusProficiencyBonus) || undefined,
            },
        };
    }

    private getParentByChildMap(): Map<string, string[]> {
        const parentsByChild = new Map<string, string[]>();
        if (!this.items.raw.en) return parentsByChild;
        const enItems = [...(this.items.raw.en.item || []), ...(this.items.raw.en.itemGroup || [])];
        for (const parent of enItems) {
            const parentId = this.items.getId(parent);
            const children = (parent as ItemGroup).items || [];
            for (const childId of children) {
                // 为没有来源后缀的物品添加|DMG后缀，确保格式一致
                let processedChildId = childId;
                if (typeof processedChildId === 'string' && !processedChildId.includes('|')) {
                    processedChildId = `${processedChildId}|DMG`;
                }
                if (!parentsByChild.has(processedChildId)) {
                    parentsByChild.set(processedChildId, []);
                }
                parentsByChild.get(processedChildId)!.push(parentId);
            }
        }
        return parentsByChild;
    }

    // 优先选择名字不含(*)的parent
    private selectBestParent(parents: string[]): string {
        // 首先尝试找不含(*)的
        const nonStarParents = parents.filter(p => !p.includes('*'));
        if (nonStarParents.length > 0) {
            return nonStarParents[0];
        }
        // 如果都有(*)，返回第一个
        return parents[0];
    }

    private getParent(id: string, parentsByChild: Map<string, string[]>): string | undefined {
        const parents = parentsByChild.get(id);
        if (!parents || parents.length === 0) return undefined;
        return this.selectBestParent(parents);
    }

    private getTopSuperior(id: string, parentsByChild: Map<string, string[]>): string | undefined {
        const firstParent = this.getParent(id, parentsByChild);
        if (!firstParent) return undefined;
        const visited = new Set<string>([id]);
        let current = firstParent;
        while (true) {
            const nextParents = parentsByChild.get(current);
            if (!nextParents || nextParents.length === 0 || visited.has(current)) break;
            visited.add(current);
            current = this.selectBestParent(nextParents);
        }
        return current;
    }

    private getForkDepth(id: string, parentsByChild: Map<string, string[]>): number {
        const visited = new Set<string>([id]);
        let depth = 0;
        let current = id;
        while (true) {
            const nextParents = parentsByChild.get(current);
            if (!nextParents || nextParents.length === 0) break;
            const parent = this.selectBestParent(nextParents);
            if (visited.has(parent)) break;
            visited.add(parent);
            depth += 1;
            current = parent;
        }
        return depth;
    }

    getId(item: MagicVariantEntry): string {
        const name = item.ENG_name ? item.ENG_name.trim() : item.name.trim();
        const source = this.getSource(item);
        return `${name}|${source}`;
    }

    loadData(zh: MagicVariantFile | null, en: MagicVariantFile | null) {
        this.raw.zh = zh?.magicvariant || [];
        this.raw.en = en?.magicvariant || [];
        this.db.clear();

        idMgr.compare(
            'magicvariant',
            { en: this.raw.en, zh: this.raw.zh },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        // 第一遍：建立 reprintMap
        for (const enItem of this.raw.en) {
            const id = this.getId(enItem);
            const reprintedAs = this.getReprintedAs(enItem);
            for (const target of reprintedAs) {
                if (!this.reprintMap.has(target)) {
                    this.reprintMap.set(target, []);
                }
                this.reprintMap.get(target)!.push(id);
            }
        }

        const variantMap = new Map<string, MagicVariantEntry>();
        for (const enItem of this.raw.en) {
            variantMap.set(this.getId(enItem), enItem);
        }
        const zhMap = new Map<string, MagicVariantEntry>();
        for (const zhItem of this.raw.zh) {
            zhMap.set(this.getId(zhItem), zhItem);
        }
        const baseEnItems = this.baseItems.raw.en?.baseitem || [];
        const baseZhById = new Map<string, ItemFileEntry>();
        for (const baseZh of this.baseItems.raw.zh?.baseitem || []) {
            baseZhById.set(this.baseItems.getId(baseZh), baseZh);
        }
        const parentsByChild = this.getParentByChildMap();
        const occupiedIds = new Set<string>([
            ...this.baseItems.db.keys(),
            ...this.items.db.keys(),
        ]);
        const templateSuperiorMap = new Map<string, string | undefined>();
        const templateForkMap = new Map<string, number>();

        const collectRelatedIds = (startId: string): string[] => {
            const visited = new Set<string>();
            const stack = [startId];
            while (stack.length > 0) {
                const currentId = stack.pop()!;
                if (visited.has(currentId)) continue;
                visited.add(currentId);

                const current = variantMap.get(currentId);
                if (current) {
                    for (const nextId of this.getReprintedAs(current)) {
                        if (!visited.has(nextId)) stack.push(nextId);
                    }
                }
                for (const nextId of this.reprintMap.get(currentId) || []) {
                    if (!visited.has(nextId)) stack.push(nextId);
                }
            }
            return [...visited];
        };

        const buildAllSources = (ids: string[]) => {
            const sources: { source: string; page: number }[] = [];
            const seen = new Set<string>();
            const addSource = (source: string, page: number) => {
                if (!source) return;
                const key = `${source}|${page}`;
                if (seen.has(key)) return;
                seen.add(key);
                sources.push({ source, page });
            };

            for (const relatedId of ids) {
                const relatedItem = variantMap.get(relatedId);
                if (!relatedItem) {
                    const fallbackSource = relatedId.split('|').pop();
                    if (fallbackSource) addSource(fallbackSource, 0);
                    continue;
                }
                const source = this.getSource(relatedItem);
                addSource(source, relatedItem.inherits?.page || relatedItem.page || 0);
                for (const extra of parseReprintedAsSources(this.getReprintedAs(relatedItem))) {
                    addSource(extra.source, extra.page);
                }
            }
            return sources;
        };

        // 第二遍：生成数据
        for (const enItem of this.raw.en) {
            const id = this.getId(enItem);
            const zhItem = zhMap.get(id);
            if (!zhItem) {
                logger.log('MagicVariantMgr', `${id}: 未找到中文版本的变体物品：${enItem.name} `);
            }

            const relatedVersions = new Set<string>();
            this.getReprintedAs(enItem).forEach(t => relatedVersions.add(t));
            this.reprintMap.get(id)?.forEach(s => relatedVersions.add(s));

            const source = this.getSource(enItem);
            const allSources = buildAllSources(collectRelatedIds(id));
            const directParent = this.getParent(id, parentsByChild);
            const topSuperior = this.getTopSuperior(id, parentsByChild);
            const forkDepth = this.getForkDepth(id, parentsByChild);
            // 只有当物品有上层物品时，才保持 Math.max(1, ...) 的逻辑
            // 否则直接使用计算出的 fork depth
            const templateFork = directParent ? Math.max(1, forkDepth) : forkDepth;

            const templateData = this.buildVariantItemData(enItem, zhItem, {
                id,
                source,
                page: enItem.inherits?.page || enItem.page || 0,
                allSources,
                relatedVersions,
                rarity: enItem.inherits?.rarity || enItem.rarity,
                origin: directParent,
                superior: topSuperior,
                fork: templateFork,
            });
            this.db.set(id, templateData);
            occupiedIds.add(id);
            templateSuperiorMap.set(id, topSuperior);
            templateForkMap.set(id, templateFork);

            const candidates = this.getBaseCandidates(enItem, baseEnItems)
                .sort((a, b) => this.getBaseSourcePriority(a.source) - this.getBaseSourcePriority(b.source));
            if (candidates.length === 0) continue;

            const templateEnMerge = this.getVariantMergeData(enItem);
            const templateZhMerge = zhItem ? this.getVariantMergeData(zhItem) : null;
            const chosenByName = new Map<string, ItemFileEntry>();

            for (const baseEn of candidates) {
                const derivedName = this.getVariantDisplayName(enItem, baseEn.name);
                const key = derivedName.toLowerCase();
                if (!chosenByName.has(key)) {
                    chosenByName.set(key, baseEn);
                }
            }

            for (const [, baseEn] of chosenByName) {
                const baseId = this.baseItems.getId(baseEn);
                const baseZh = baseZhById.get(baseId);
                const derivedNameEn = this.getVariantDisplayName(enItem, baseEn.name);
                const derivedNameZh = this.getVariantDisplayName(
                    zhItem || enItem,
                    baseZh?.name || baseEn.name
                );

                const page = enItem.inherits?.page || enItem.page || 0;
                const mergedEn = this.mergeVariantWithBase(
                    baseEn,
                    templateEnMerge,
                    derivedNameEn,
                    source,
                    page,
                    `${String(baseEn.name || '').toLowerCase()}|${String(baseEn.source || '').toLowerCase()}`
                );
                const mergedZh = baseZh
                    ? this.mergeVariantWithBase(
                        baseZh,
                        templateZhMerge || templateEnMerge,
                        derivedNameZh,
                        source,
                        page,
                        `${(baseZh.name || baseEn.name)}|${String(baseEn.source || '').toLowerCase()}`
                    )
                    : undefined;

                const derivedId = `${derivedNameEn}|${source}`;
                if (occupiedIds.has(derivedId) || this.db.has(derivedId)) {
                    logger.log('MagicVariantMgr', `${id}: 跳过重复衍生物品 ${derivedId}`);
                    continue;
                }

                const derivedAllSources = [...allSources];
                const seenSource = new Set(allSources.map(s => `${s.source}|${s.page}`));
                for (const extra of BaseItemMgr.getItemSources(baseEn)) {
                    const key = `${extra.source}|${extra.page}`;
                    if (seenSource.has(key)) continue;
                    seenSource.add(key);
                    derivedAllSources.push(extra);
                }

                const templateSuperior = templateSuperiorMap.get(id);
                const templateFork = templateForkMap.get(id) ?? 1;
                
                // 判断是否是 inherits 衍生文件（有 inherits 字段的模板生成的衍生文件）
                const isInheritsDerived = enItem.inherits;
                
                // 对于 inherits 衍生文件，full 从 inherits 母本文件（模板）继承
                // 否则从基础物品继承
                const full = isInheritsDerived 
                    ? itemFluffMgr.getFull(id)  // 从 inherits 母本文件获取 fluff
                    : this.baseItems.db.get(baseId)?.full;  // 从基础物品获取 fluff
                
                const derivedData = this.buildVariantItemData(mergedEn, mergedZh, {
                    id: derivedId,
                    source,
                    page,
                    allSources: derivedAllSources,
                    relatedVersions: new Set<string>([id]),
                    rarity: mergedEn.rarity,
                    origin: id,
                    superior: templateSuperior || id,
                    fork: templateFork + 1,
                    full,
                });

                this.db.set(derivedId, derivedData);
                occupiedIds.add(derivedId);
            }
        }
    }

    async generateFiles() {
        const outputDir = './output/item';
        const writeTasks: { filePath: string; content: string; trackPath: string; sourceId: string; uid: string }[] = [];
        const dirsToCreate = new Set<string>();

        for (const [id, itemData] of this.db) {
            const baseName = escapeFileName(mwUtil.getMwTitle(
                itemData.displayName.en || itemData.displayName.zh || id
            ));
            const sourceId = escapeFileName(itemData.mainSource?.source || 'UNKNOWN');
            const sourceDir = path.join(outputDir, sourceId);
            dirsToCreate.add(sourceDir);
            
            const fileName = `${baseName}.json`;
            const filePath = path.join(sourceDir, fileName);

            // 如果物品没有 type 字段，添加默认值 WI|XDMG
            if (!itemData.type) {
                itemData.type = 'WI|XDMG';
            }

            // 添加 navpills 和 isnavpill
            const navpills = (itemData as any).navpills;
            const isnavpill = isnavpillIds.has(id);

            // 创建处理过的数据对象
            const processedData: any = { ...itemData };
            
            // 删除 navpills（如果存在），后面会重新添加到正确位置
            delete processedData.navpills;
            
            // 重新构建对象，调整顺序
            const reorderedData: Record<string, any> = {};
            const keys = Object.keys(processedData);
            let insertedFullFields = false;
            
            for (const key of keys) {
                reorderedData[key] = processedData[key];
                // 在 full 字段前插入 navpills 和 isnavpill
                if (key === 'full' && !insertedFullFields) {
                    if (navpills) reorderedData.navpills = true;
                    if (isnavpill) reorderedData.isnavpill = true;
                    insertedFullFields = true;
                }
            }
            
            // 如果没有触发 full 字段的判断，则在最后添加
            if (!insertedFullFields) {
                if (navpills) reorderedData.navpills = true;
                if (isnavpill) reorderedData.isnavpill = true;
            }

            // 添加 itemtype 字段（type 去掉 | 后面的部分）
            reorderedData.itemtype = reorderedData.type.split('|')[0];

            // 添加 simpletype 字段（简略分类）
            const typeAbbr = reorderedData.type.split('|')[0];
            let simpletype = '其他';
            
            // 【装备】
            if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
                simpletype = '武器';
            } else if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
                simpletype = '护甲';
            } else if (typeAbbr === 'T' || typeAbbr === 'AT') {
                simpletype = '工具';
            } else if (typeAbbr === 'G') {
                simpletype = '冒险用品';
            } else if (typeAbbr === 'VEH' || typeAbbr === 'MNT' || typeAbbr === 'AIR' || typeAbbr === 'SHP' || typeAbbr === 'SPC' || typeAbbr === 'TAH') {
                simpletype = '坐骑与载具';
            } else if (typeAbbr === 'FD') {
                simpletype = '食物和饮品';
            }
            // 【宝藏】
            else if (typeAbbr === '$C') {
                simpletype = '钱币';
            } else if (typeAbbr === 'TB') {
                simpletype = '贸易金属条';
            } else if (typeAbbr === 'TG') {
                simpletype = '商业货物';
            } else if (typeAbbr === '$G') {
                simpletype = '宝石';
            } else if (typeAbbr === '$A') {
                simpletype = '艺术品';
            }
            // 【魔法物品】
            else if (typeAbbr === 'P') {
                simpletype = '药水';
            } else if (typeAbbr === 'RG') {
                simpletype = '戒指';
            } else if (typeAbbr === 'RD') {
                simpletype = '权杖';
            } else if (typeAbbr === 'SC') {
                simpletype = '卷轴';
            } else if (typeAbbr === 'SCF') {
                simpletype = '法杖';
            } else if (typeAbbr === 'WD') {
                simpletype = '魔杖';
            } else if (typeAbbr === 'OTH' || typeAbbr === 'INS' || typeAbbr === 'WI') {
                simpletype = '奇物';
            }
            
            reorderedData.simpletype = simpletype;

            // 添加 MItype 字段（当 rarity 为指定值时）
            const validRarities = ['common', 'uncommon', 'rare', 'very rare', 'legendary', 'artifact', 'varies'];
            if (reorderedData.rarity && validRarities.includes(reorderedData.rarity)) {
                reorderedData.MItype = simpletype;
                // 添加 MagicItem 字段
                reorderedData.MagicItem = true;
            }

            // 替换 {=bonusWeapon} 和 {=bonusWeaponDamage} 为 {@bonusweapon +数值}
            const finalProcessedData = processBonusReplacements(reorderedData);

            writeTasks.push({
                filePath,
                content: JSON.stringify(finalProcessedData, null, 2),
                trackPath: `item/${sourceId}/${fileName}`,
                sourceId,
                uid: id,
            });
        }

        // 预创建所有目录
        for (const dir of dirsToCreate) {
            await fs.mkdir(dir, { recursive: true });
        }

        // 分批并行写入文件（每批 100 个）
        const BATCH_SIZE = 100;
        for (let i = 0; i < writeTasks.length; i += BATCH_SIZE) {
            const batch = writeTasks.slice(i, i + BATCH_SIZE);
            await Promise.all(batch.map(task =>
                fs.writeFile(task.filePath, normalizeEntityJson(task.content), 'utf-8')
                    .then(() => trackOutputFile(task.trackPath, 'item', task.sourceId, task.uid))
            ));
        }
    }

    // 获取物品的简略分类
    private getSimpleType(type: string): string {
        const typeAbbr = type.split('|')[0];
        
        // 【装备】
        // 武器
        if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
            return '武器';
        }
        // 护甲
        if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
            return '护甲';
        }
        // 工具
        if (typeAbbr === 'T' || typeAbbr === 'AT') {
            return '工具';
        }
        // 冒险装备
        if (typeAbbr === 'G') {
            return '冒险用品';
        }
        // 坐骑与载具
        if (typeAbbr === 'VEH' || typeAbbr === 'MNT' || typeAbbr === 'AIR' || typeAbbr === 'SHP' || typeAbbr === 'SPC' || typeAbbr === 'TAH') {
            return '坐骑与载具';
        }
        // 服务
        if (typeAbbr === 'FD') {
            return '食物和饮品';
        }
        
        // 【宝藏】
        // 钱币
        if (typeAbbr === '$C') {
            return '钱币';
        }
        // 贸易金属条
        if (typeAbbr === 'TB') {
            return '贸易金属条';
        }
        // 商业货物
        if (typeAbbr === 'TG') {
            return '商业货物';
        }
        // 宝石
        if (typeAbbr === '$G') {
            return '宝石';
        }
        // 艺术品
        if (typeAbbr === '$A') {
            return '艺术品';
        }
        
        // 【魔法物品】
        // 护甲
        if (typeAbbr === 'LA' || typeAbbr === 'MA' || typeAbbr === 'HA' || typeAbbr === 'S') {
            return '护甲';
        }
        // 药水
        if (typeAbbr === 'P') {
            return '药水';
        }
        // 戒指
        if (typeAbbr === 'RG') {
            return '戒指';
        }
        // 权杖
        if (typeAbbr === 'RD') {
            return '权杖';
        }
        // 卷轴
        if (typeAbbr === 'SC') {
            return '卷轴';
        }
        // 法杖
        if (typeAbbr === 'SCF') {
            return '法杖';
        }
        // 魔杖
        if (typeAbbr === 'WD') {
            return '魔杖';
        }
        // 武器
        if (typeAbbr === 'M' || typeAbbr === 'R' || typeAbbr === 'A' || typeAbbr === 'AF') {
            return '武器';
        }
        // 奇物
        if (typeAbbr === 'OTH' || typeAbbr === 'INS' || typeAbbr === 'WI') {
            return '奇物';
        }
        
        return '其他';
    }
}
export const magicVariantMgr = new MagicVariantMgr(baseItemMgr, itemMgr);

class SpellMgr implements DataMgr<SpellFileEntry> {
    raw: {
        zh: SpellFileEntry[];
        en: SpellFileEntry[];
    } = {
            zh: [],
            en: [],
        };
    db: Map<string, WikiSpellData> = new Map();
    spellSources: Record<string, Record<string, { class?: SpellClassEntry[] }>> = {};
    reprintMap: Map<string, string[]> = new Map(); // target -> sources that reprint to it
    fluff: { zh: Map<string, SpellFluffEntry>; en: Map<string, SpellFluffEntry> } = {
        zh: new Map(),
        en: new Map(),
    };

    constructor() { }
    async loadSources(filePath: string) {
        try {
            const data = await fs.readFile(filePath, 'utf-8');
            this.spellSources = JSON.parse(data);
        } catch {
            this.spellSources = {};
        }
    }
    getClasses(source: string, name: string): SpellClassEntry[] | undefined {
        return this.spellSources[source]?.[name]?.class;
    }
    loadFluff(zh: SpellFluffFile | null, en: SpellFluffFile | null) {
        for (const item of en?.spellFluff || []) {
            const name = item.ENG_name ? item.ENG_name.trim() : (item.name || '').trim();
            if (!name) continue;
            const id = `${name}|${item.source}`;
            this.fluff.en.set(id, item);
        }
        for (const item of zh?.spellFluff || []) {
            const name = item.ENG_name ? item.ENG_name.trim() : (item.name || '').trim();
            if (!name) continue;
            const id = `${name}|${item.source}`;
            this.fluff.zh.set(id, item);
        }
    }
    getId(spell: SpellFileEntry): string {
        if (spell.ENG_name) {
            return `${spell.ENG_name.trim()}|${spell.source}`;
        }
        return `${(spell.name || '').trim()}|${spell.source}`;
    }
    loadData(zh: SpellFile | null, en: SpellFile | null) {
        this.raw.zh.push(...(zh?.spell || []));
        this.raw.en.push(...(en?.spell || []));

        idMgr.compare(
            'spell',
            { zh: zh?.spell || [], en: en?.spell || [] },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        // 第一遍：建立 reprintMap
        for (const enSpell of this.raw.en) {
            const id = this.getId(enSpell);
            const reprintedAs = normalizeReprintedAs(enSpell.reprintedAs);
            for (const target of reprintedAs) {
                if (!this.reprintMap.has(target)) {
                    this.reprintMap.set(target, []);
                }
                this.reprintMap.get(target)!.push(id);
            }
        }

        const spellMap = new Map<string, SpellFileEntry>();
        for (const enSpell of this.raw.en) {
            spellMap.set(this.getId(enSpell), enSpell);
        }
        const zhMap = new Map<string, SpellFileEntry>();
        for (const zhSpell of this.raw.zh) {
            zhMap.set(this.getId(zhSpell), zhSpell);
        }
        const allIds = new Set<string>([
            ...spellMap.keys(),
            ...zhMap.keys(),
        ]);
        const pairs = [...allIds].map(id => ({
            en: spellMap.get(id) || null,
            zh: zhMap.get(id) || null,
        }));
        const keySets = classifyI18nKeys(pairs, i18nKeyRules);

        const collectRelatedIds = (startId: string): string[] => {
            const visited = new Set<string>();
            const stack = [startId];
            while (stack.length > 0) {
                const currentId = stack.pop()!;
                if (visited.has(currentId)) continue;
                visited.add(currentId);

                const current = spellMap.get(currentId);
                if (current) {
                    for (const nextId of normalizeReprintedAs(current.reprintedAs)) {
                        if (!visited.has(nextId)) stack.push(nextId);
                    }
                }
                for (const nextId of this.reprintMap.get(currentId) || []) {
                    if (!visited.has(nextId)) stack.push(nextId);
                }
            }
            return [...visited];
        };

        const buildAllSources = (ids: string[]) => {
            const sources: { source: string; page: number }[] = [];
            const seen = new Set<string>();
            const addSource = (source: string, page: number) => {
                if (!source) return;
                const key = `${source}|${page}`;
                if (seen.has(key)) return;
                seen.add(key);
                sources.push({ source, page });
            };

            for (const relatedId of ids) {
                const relatedSpell = spellMap.get(relatedId);
                if (!relatedSpell) {
                    const fallbackSource = relatedId.split('|').pop();
                    if (fallbackSource) addSource(fallbackSource, 0);
                    continue;
                }
                addSource(relatedSpell.source, relatedSpell.page || 0);
                for (const extra of relatedSpell.otherSources || []) {
                    addSource(extra.source, extra.page || 0);
                }
                for (const extra of parseReprintedAsSources(relatedSpell.reprintedAs)) {
                    addSource(extra.source, extra.page);
                }
            }
            return sources;
        };

        // 第二遍：生成数据
        for (const enSpell of this.raw.en) {
            const id = this.getId(enSpell);
            const zhSpell = zhMap.get(id);
            const fluffEn = this.fluff.en.get(id);
            const fluffZh = this.fluff.zh.get(id);
            const toFluffContent = (
                item?: SpellFluffEntry
            ): SpellFluffContent | undefined => {
                if (!item) return undefined;
                const { entries, images } = item;
                if (!entries && !images) return undefined;
                return { entries, images };
            };

            // 收集所有相关版本
            const relatedVersions = new Set<string>();
            // 添加 reprintedAs 目标（当前条目指向的新版本）
            normalizeReprintedAs(enSpell.reprintedAs).forEach(t => relatedVersions.add(t));
            // 添加指向当前条目的其他条目（其他条目的旧版本）
            this.reprintMap.get(id)?.forEach(s => relatedVersions.add(s));

            const relatedIds = collectRelatedIds(id);
            const split = splitRecordByI18n(enSpell, zhSpell, keySets, {
                emptyZhValue: '',
                englishOnlyKeys: getEnglishOnlyKeys('spell'),
            });
            const common = { ...split.common };
            delete (common as any).basicRules2024;
            const enOut = { ...split.en };
            const zhOut = { ...split.zh };

            const enEntries = enOut.entries ?? enSpell.entries ?? [];
            if (Array.isArray(enEntries)) {
                enOut.entries = enEntries;
                enOut.html = parseContent(enEntries);
            } else if (enEntries === '') {
                enOut.entries = enEntries;
                enOut.html = '';
            }
            const zhEntries =
                zhOut.entries !== undefined
                    ? zhOut.entries
                    : zhSpell
                        ? zhSpell.entries
                        : '';
            if (Array.isArray(zhEntries)) {
                zhOut.entries = zhEntries;
                zhOut.html = parseContent(zhEntries);
            } else if (zhEntries === '') {
                zhOut.entries = zhEntries;
                zhOut.html = '';
            }
            const translator = extractTranslator(common, enOut, zhOut, zhSpell, enSpell);
            // 取消将英文内容添加到 zh 对象中的功能
            // appendEnglishShadowFields(zhOut, enOut);

            const spellData: WikiSpellData = {
                dataType: 'spell',
                uid: `spell_${id}`,
                id: id,
                ...(isHomebrewSource(enSpell.source) ? { ishomebrew: true } : {}),
                ...(isPartneredSource(enSpell.source) ? { ispartnered: true } : {}),
                Rules2024: isRules2024Source((enSpell as any).source),
                ...common,
                translator,
                displayName: {
                    zh: (() => {
                        if (!zhSpell) return null;
                        const zhName = zhSpell.name || '';
                        if (zhName.trim() === enSpell.name.trim()) return null;
                        return zhSpell.name;
                    })(),
                    en: enSpell.name,
                },
                mainSource: {
                    source: enSpell.source,
                    page: enSpell.page || 0,
                },
                allSources: buildAllSources(relatedIds),
                relatedVersions: relatedVersions.size > 0 ? [...relatedVersions] : undefined,
                ...(buildReprintInfo(enSpell.reprintedAs, this.reprintMap.get(id) || []) as any),
                en: enOut,
                zh: Object.keys(zhOut).length > 0 ? zhOut : null,
                level: enSpell.level,
                school: enSpell.school,
                spellAttack: enSpell.spellAttack || [],
                abilityCheck: enSpell.abilityCheck || [],
                damageInflict: enSpell.damageInflict || [],
                damageVulnerable: enSpell.damageVulnerable || [],
                conditionInflict: enSpell.conditionInflict || [],
                damageResist: enSpell.damageResist || [],
                damageImmune: enSpell.damageImmune || [],
                conditionImmune: enSpell.conditionImmune || [],
                savingThrow: enSpell.savingThrow || [],
                affectsCreatureType: enSpell.affectsCreatureType || [],
                ritual: enSpell.meta?.ritual || false,
                classes: this.getClasses(enSpell.source, enSpell.name),
                full: (() => {
                    const fullEn = toFluffContent(fluffEn);
                    const fullZh = toFluffContent(fluffZh);
                    if (!fullEn && !fullZh) return undefined;
                    return {
                        en: fullEn,
                        zh: fullZh,
                    };
                })(),
            };
            this.db.set(id, spellData);
        }
    }

    async generateFiles() {
        const outputDir = './output/spell';
        const writeTasks: { filePath: string; content: string; trackPath: string; sourceId: string; uid: string }[] = [];
        const dirsToCreate = new Set<string>();

        for (const [id, spellData] of this.db) {
            const sourceId = escapeFileName(spellData.mainSource.source);
            const sourceDir = path.join(outputDir, sourceId);
            dirsToCreate.add(sourceDir);

            const baseName = escapeFileName(mwUtil.getMwTitle(
                spellData.displayName.en || spellData.displayName.zh || id
            ));
            const fileName = `${baseName}.json`;
            const filePath = path.join(sourceDir, fileName);

            writeTasks.push({
                filePath,
                content: JSON.stringify(spellData, null, 2),
                trackPath: `spell/${sourceId}/${fileName}`,
                sourceId,
                uid: id,
            });
        }

        // 预创建所有目录
        for (const dir of dirsToCreate) {
            await fs.mkdir(dir, { recursive: true });
        }

        // 分批并行写入文件（每批 100 个）
        const BATCH_SIZE = 100;
        for (let i = 0; i < writeTasks.length; i += BATCH_SIZE) {
            const batch = writeTasks.slice(i, i + BATCH_SIZE);
            await Promise.all(batch.map(task =>
                fs.writeFile(task.filePath, normalizeEntityJson(task.content), 'utf-8')
                    .then(() => trackOutputFile(task.trackPath, 'spell', task.sourceId, task.uid))
            ));
        }
    }
}

export const spellMgr = new SpellMgr();

class BestiaryMgr implements DataMgr<MonsterFileEntry> {
    raw: {
        zh: MonsterFileEntry[];
        en: MonsterFileEntry[];
    } = {
            zh: [],
            en: [],
        };
    fluff: { zh: Map<string, MonsterFluffEntry>; en: Map<string, MonsterFluffEntry> } = {
        zh: new Map(),
        en: new Map(),
    };
    db: Map<string, WikiBestiaryData> = new Map();
    reprintMap: Map<string, string[]> = new Map();

    getId(monster: MonsterFileEntry): string {
        return getBestiaryId(monster);
    }

    loadFluff(zh: MonsterFluffFile | null, en: MonsterFluffFile | null) {
        this.fluff.zh.clear();
        this.fluff.en.clear();
        for (const item of en?.monsterFluff || []) {
            this.fluff.en.set(this.getId(item as MonsterFileEntry), item);
        }
        for (const item of zh?.monsterFluff || []) {
            this.fluff.zh.set(this.getId(item as MonsterFileEntry), item);
        }
    }

    // 构建怪物的层级关系
    private buildMonsterHierarchy() {
        const hierarchyMap = new Map<string, { fork: number; superior: string; origin: string }>();
        const childrenMap = new Map<string, string[]>(); // 记录每个上级怪物的直接下级
        
        // 递归计算层级关系
        const calculateHierarchy = (id: string, visited = new Set<string>()): { fork: number; superior: string; origin: string } => {
            // 避免循环引用
            if (visited.has(id)) {
                return { fork: 0, superior: id, origin: id };
            }
            
            // 检查是否已经计算过
            if (hierarchyMap.has(id)) {
                return hierarchyMap.get(id)!;
            }
            
            // 获取怪物的 fluff 数据
            const fluffEn = this.fluff.en.get(id);
            const fluffZh = this.fluff.zh.get(id);
            const fluff = fluffEn || fluffZh;
            
            // 检查是否有上级文件
            if (fluff?._copy && (fluff._copy.ENG_name || fluff._copy.name) && fluff._copy.source) {
                // 构建上级文件的 ID
                const parentName = fluff._copy.ENG_name || fluff._copy.name;
                const parentId = `${parentName.trim()}|${fluff._copy.source}`;
                
                // 递归计算上级文件的层级关系
                visited.add(id);
                const parentHierarchy = calculateHierarchy(parentId, visited);
                visited.delete(id);
                
                // 计算当前文件的层级关系
                const currentHierarchy = {
                    fork: parentHierarchy.fork + 1,
                    superior: parentHierarchy.superior,
                    origin: parentId
                };
                
                // 记录当前怪物作为上级的直接下级
                if (!childrenMap.has(parentId)) {
                    childrenMap.set(parentId, []);
                }
                childrenMap.get(parentId)!.push(id);
                
                // 缓存结果
                hierarchyMap.set(id, currentHierarchy);
                return currentHierarchy;
            } else {
                // 没有上级文件，层级为 0（顶层）
                const currentHierarchy = {
                    fork: 0,
                    superior: id,
                    origin: id
                };
                
                // 缓存结果
                hierarchyMap.set(id, currentHierarchy);
                return currentHierarchy;
            }
        };
        
        // 为所有怪物计算层级关系
        for (const id of this.db.keys()) {
            calculateHierarchy(id);
        }
        
        return { hierarchyMap, childrenMap };
    }

    loadData(zh: MonsterFile | null, en: MonsterFile | null) {
        this.raw.zh = [...(zh?.monster || [])];
        this.raw.en = [...(en?.monster || [])];
        this.db.clear();
        this.reprintMap.clear();

        idMgr.compare(
            'bestiary',
            { zh: zh?.monster || [], en: en?.monster || [] },
            {
                getId: item => this.getId(item!),
                getEnTitle: item => item.name,
                getZhTitle: item => item.name,
            }
        );

        for (const enMonster of this.raw.en) {
            const id = this.getId(enMonster);
            for (const target of normalizeReprintedAs(enMonster.reprintedAs)) {
                if (!this.reprintMap.has(target)) {
                    this.reprintMap.set(target, []);
                }
                this.reprintMap.get(target)!.push(id);
            }
        }

        const monsterMap = new Map<string, MonsterFileEntry>();
        for (const enMonster of this.raw.en) {
            monsterMap.set(this.getId(enMonster), enMonster);
        }
        const zhMap = new Map<string, MonsterFileEntry>();
        for (const zhMonster of this.raw.zh) {
            zhMap.set(this.getId(zhMonster), zhMonster);
        }

        const collectRelatedIds = (startId: string): string[] => {
            const visited = new Set<string>();
            const stack = [startId];
            while (stack.length > 0) {
                const currentId = stack.pop()!;
                if (visited.has(currentId)) continue;
                visited.add(currentId);

                const current = monsterMap.get(currentId);
                if (current) {
                    for (const nextId of normalizeReprintedAs(current.reprintedAs)) {
                        if (!visited.has(nextId)) stack.push(nextId);
                    }
                }
                for (const nextId of this.reprintMap.get(currentId) || []) {
                    if (!visited.has(nextId)) stack.push(nextId);
                }
            }
            return [...visited];
        };

        const buildAllSources = (ids: string[]) => {
            const sources: { source: string; page: number }[] = [];
            const seen = new Set<string>();
            const sourceMaxPage = new Map<string, number>();
            const addSource = (source: string, page: number) => {
                if (!source) return;
                const key = `${source}|${page}`;
                if (seen.has(key)) return;
                seen.add(key);
                sources.push({ source, page });
                const prev = sourceMaxPage.get(source) ?? -1;
                if (page > prev) sourceMaxPage.set(source, page);
            };

            for (const relatedId of ids) {
                const relatedMonster = monsterMap.get(relatedId);
                if (!relatedMonster) {
                    const fallbackSource = relatedId.split('|').pop();
                    if (fallbackSource) addSource(fallbackSource, 0);
                    continue;
                }
                addSource(relatedMonster.source, relatedMonster.page || 0);
                for (const extra of normalizeMonsterReferenceSources(relatedMonster)) {
                    addSource(extra.source, extra.page);
                }
                for (const extra of parseReprintedAsSources(relatedMonster.reprintedAs)) {
                    addSource(extra.source, extra.page);
                }
            }

            // 移除同一 source 下 page=0 的条目（当该 source 存在非零 page 时）
            return sources.filter(item => item.page !== 0 || sourceMaxPage.get(item.source) === 0);
        };

        for (const enMonster of this.raw.en) {
            const id = this.getId(enMonster);
            const zhMonster = zhMap.get(id);
            const fluffEn = this.fluff.en.get(id);
            const fluffZh = this.fluff.zh.get(id);

            if (!zhMonster) {
                logger.log('BestiaryMgr', `未找到中文怪物：${enMonster.name} (${id})`);
            }
            if (fluffEn && !fluffZh) {
                logger.log('BestiaryMgr', `未找到中文怪物Fluff：${enMonster.name} (${id})`);
            }

            const relatedVersions = new Set<string>();
            normalizeReprintedAs(enMonster.reprintedAs).forEach(target => relatedVersions.add(target));
            this.reprintMap.get(id)?.forEach(sourceId => relatedVersions.add(sourceId));

            const split = splitBestiaryRecord(enMonster, zhMonster);
            const common = { ...split.common };
            delete (common as any).basicRules2024;
            const enOut = { ...split.en };
            const zhOut = { ...split.zh };
            const translator = extractTranslator(common, enOut, zhOut, zhMonster, enMonster);
            const referenceSources = normalizeMonsterReferenceSources(enMonster);
            const fullEn = resolveMonsterFluffContent(fluffEn, this.fluff.en, new Set(), false); // 英文不使用_copy追踪
            const fullZh = resolveMonsterFluffContent(fluffZh, this.fluff.zh); // 中文保持原有的_copy追踪

            const bestiaryData: WikiBestiaryData = {
                dataType: 'bestiary',
                uid: `bestiary_${id}`,
                id,
                ...(isHomebrewSource(enMonster.source) ? { ishomebrew: true } : {}),
                ...(isPartneredSource(enMonster.source) ? { ispartnered: true } : {}),
                Rules2024: isRules2024Source(enMonster.source),
                ...common,
                referenceSources,
                translator,
                displayName: {
                    zh: (() => {
                        if (!zhMonster) return null;
                        const zhName = zhMonster.name || '';
                        if (zhName.trim() === enMonster.name.trim()) return null;
                        return zhMonster.name;
                    })(),
                    en: enMonster.name,
                },
                mainSource: {
                    source: enMonster.source,
                    page: enMonster.page || 0,
                },
                allSources: buildAllSources(collectRelatedIds(id)),
                relatedVersions: relatedVersions.size > 0 ? [...relatedVersions] : undefined,
                ...(buildReprintInfo(enMonster.reprintedAs, this.reprintMap.get(id) || []) as any),
                full: fullEn || fullZh ? { en: fullEn, zh: fullZh } : undefined,
                zh: Object.keys(zhOut).length > 0 ? zhOut : null,
                en: enOut,
            };
            this.db.set(id, bestiaryData);
        }

        for (const [id, zhFluff] of this.fluff.zh) {
            if (!monsterMap.has(id)) {
                logger.log('BestiaryMgr', `中文怪物Fluff缺少英文主条目：${zhFluff.name} (${id})`);
            }
        }

        const fluffOnlyIds = new Set<string>([
            ...this.fluff.en.keys(),
            ...this.fluff.zh.keys(),
        ]);
        for (const id of fluffOnlyIds) {
            if (this.db.has(id) || monsterMap.has(id)) continue;

            const fluffEn = this.fluff.en.get(id);
            const fluffZh = this.fluff.zh.get(id);
            const source = fluffEn?.source || fluffZh?.source;
            if (!source) continue;

            const enOut: Record<string, any> = fluffEn
                ? { name: fluffEn.name }
                : { name: fluffZh?.ENG_name || fluffZh?.name || id.split('|')[0] };
            const zhOut: Record<string, any> = fluffZh
                ? {
                    name: fluffZh.name,
                    ...(fluffZh.ENG_name ? { ENG_name: fluffZh.ENG_name } : {}),
                }
                : {};
            const common: Record<string, any> = {
                source,
                page: 0,
            };
            const translator = extractTranslator(
                common,
                enOut,
                zhOut,
                fluffZh as { translator?: string } | undefined,
                fluffEn as { translator?: string } | undefined
            );
            const fullEn = resolveMonsterFluffContent(fluffEn, this.fluff.en);
            const fullZh = resolveMonsterFluffContent(fluffZh, this.fluff.zh);
            if (!fullEn && !fullZh) continue;

            const bestiaryData: WikiBestiaryData = {
                dataType: 'bestiary',
                uid: `bestiary_${id}`,
                id,
                ...(isHomebrewSource(source) ? { ishomebrew: true } : {}),
                ...(isPartneredSource(source) ? { ispartnered: true } : {}),
                Rules2024: isRules2024Source(source),
                ...common,
                referenceSources: [],
                translator,
                displayName: {
                    zh: (() => {
                        if (!fluffZh) return null;
                        const enName = fluffEn?.name || fluffZh?.ENG_name || fluffZh?.name || id.split('|')[0];
                        const zhName = fluffZh.name || '';
                        if (zhName.trim() === enName.trim()) return null;
                        return fluffZh.name;
                    })(),
                    en: fluffEn?.name || fluffZh?.ENG_name || fluffZh?.name || id.split('|')[0],
                },
                mainSource: {
                    source,
                    page: 0,
                },
                allSources: [],
                full: {
                    en: fullEn,
                    zh: fullZh,
                },
                zh: Object.keys(zhOut).length > 0 ? zhOut : null,
                en: enOut,
                onlyfull: true,
            };
            this.db.set(id, bestiaryData);
        }

        // 构建怪物的层级关系并添加 superiorfork 字段
        const { hierarchyMap, childrenMap } = this.buildMonsterHierarchy();
        for (const [id, bestiaryData] of this.db) {
            const hierarchy = hierarchyMap.get(id);
            if (hierarchy) {
                bestiaryData.superiorfork = {
                    fork: hierarchy.fork,
                    ...(hierarchy.fork > 0 ? { superior: hierarchy.superior, origin: hierarchy.origin } : {})
                };
            }
            
            // 添加 bestiaries 字段，记录直接下级
            const children = childrenMap.get(id);
            if (children && children.length > 0) {
                // 按照年龄阶段排序：Wyrmling -> Young -> Adult -> Ancient
                const sortedChildren = [...children].sort((a, b) => {
                    // 定义年龄阶段的优先级
                    const getAgePriority = (id: string) => {
                        if (id.includes('Wyrmling')) return 0;
                        if (id.includes('Young')) return 1;
                        if (id.includes('Adult')) return 2;
                        if (id.includes('Ancient')) return 3;
                        return 99; // 其他情况放在最后
                    };
                    
                    // 比较年龄优先级
                    const priorityA = getAgePriority(a);
                    const priorityB = getAgePriority(b);
                    
                    if (priorityA !== priorityB) {
                        return priorityA - priorityB;
                    }
                    
                    // 年龄阶段相同则按字母顺序排序
                    return a.localeCompare(b);
                });
                
                bestiaryData.bestiaries = sortedChildren;
            }
        }
    }

    // 处理怪物 fluff 数据中的特定格式文本
    private processFluffSections(data: any) {
        if (!data || !data.full) return data;

        // 处理英文和中文的 fluff 数据
        const languages = ['en', 'zh'];
        for (const lang of languages) {
            const fluff = data.full[lang];
            if (!fluff || !Array.isArray(fluff.entries)) continue;

            for (const section of fluff.entries) {
                if (section.type === 'section' && Array.isArray(section.entries) && section.entries.length >= 2) {
                    // 检查第一句是否是 {@i ...} 格式
                    const firstEntry = section.entries[0];
                    if (typeof firstEntry === 'string' && firstEntry.match(/^\{@i (.+)\}$/)) {
                        const sumMatch = firstEntry.match(/^\{@i (.+)\}$/);
                        if (sumMatch) {
                            const sum = sumMatch[1];

                            // 检查第二句是否是列表格式
                            const secondEntry = section.entries[1];
                            if (
                                secondEntry.type === 'list' &&
                                secondEntry.style === 'list-hang-notitle' &&
                                Array.isArray(secondEntry.items) &&
                                secondEntry.items.length >= 2
                            ) {
                                // 检查是否有栖息地和宝藏项
                                let habitat: string | undefined;
                                let treasure: string | undefined;

                                for (const item of secondEntry.items) {
                                    if (item.type === 'item') {
                                        // 检查栖息地项
                                        if (
                                            (item.name === 'Habitat:' || item.name === '栖息地') &&
                                            item.entry
                                        ) {
                                            habitat = item.entry;
                                        }
                                        // 检查宝藏项
                                        if (
                                            (item.name === 'Treasure:' || item.name === '宝藏：') &&
                                            item.entry
                                        ) {
                                            treasure = item.entry;
                                        }
                                    }
                                }

                                // 如果找到所有必要的字段，进行转换
                                if (sum && habitat && treasure) {
                                    section.sum = sum;
                                    section.habitat = habitat;
                                    section.treasure = treasure;
                                    
                                    // 从 entries 中移除前两个元素
                                    section.entries = section.entries.slice(2);
                                }
                            }
                        }
                    }
                }
            }
        }

        return data;
    }

    private transformSpellcastingSpells(data: Record<string, any>) {
        try {
            if (data.zh && data.zh.spellcasting && Array.isArray(data.zh.spellcasting)) {
                for (const sc of data.zh.spellcasting) {
                    if (sc.spells && typeof sc.spells === 'object' && !Array.isArray(sc.spells)) {
                        sc.spells = this.convertSpellsToSortedArray(sc.spells);
                    }
                    if (sc.daily && typeof sc.daily === 'object' && !Array.isArray(sc.daily)) {
                        sc.daily = this.convertDailyToSortedArray(sc.daily);
                    }
                }
            }
            if (data.en && data.en.spellcasting && Array.isArray(data.en.spellcasting)) {
                for (const sc of data.en.spellcasting) {
                    if (sc.spells && typeof sc.spells === 'object' && !Array.isArray(sc.spells)) {
                        sc.spells = this.convertSpellsToSortedArray(sc.spells);
                    }
                    if (sc.daily && typeof sc.daily === 'object' && !Array.isArray(sc.daily)) {
                        sc.daily = this.convertDailyToSortedArray(sc.daily);
                    }
                }
            }
        } catch (e) {
            // 忽略错误，继续处理下一个怪物
        }
    }

    private convertSpellsToSortedArray(spellsObj: Record<string, any>): any[] {
        const transformed: any[] = [];
        for (const [key, value] of Object.entries(spellsObj)) {
            if (typeof value === 'object') {
                const item = { ...value };
                const level = parseInt(key, 10);
                if (!isNaN(level)) {
                    item.level = level;
                }
                transformed.push(item);
            }
        }
        transformed.sort((a, b) => (a.level ?? 0) - (b.level ?? 0));
        return transformed;
    }

    private convertDailyToSortedArray(dailyObj: Record<string, any[]>): any[] {
        const transformed: any[] = [];
        for (const [key, spells] of Object.entries(dailyObj)) {
            if (Array.isArray(spells)) {
                transformed.push({ times: key, spells });
            }
        }
        transformed.sort((a, b) => {
            const aHasE = typeof a.times === 'string' && a.times.endsWith('e');
            const bHasE = typeof b.times === 'string' && b.times.endsWith('e');
            if (aHasE && !bHasE) return -1;
            if (!aHasE && bHasE) return 1;
            const aNum = typeof a.times === 'string' ? parseInt(a.times.replace('e', ''), 10) : 0;
            const bNum = typeof b.times === 'string' ? parseInt(b.times.replace('e', ''), 10) : 0;
            return bNum - aNum;
        });
        return transformed;
    }

    async generateFiles() {
        const outputDir = './output/bestiary';
        const writtenFileNamesBySource = new Map<string, Set<string>>();
        const writeTasks: { filePath: string; content: string; trackPath: string; sourceId: string; uid: string }[] = [];
        const dirsToCreate = new Set<string>();

        for (const [id, bestiaryData] of this.db) {
            // 处理 fluff 数据中的特定格式文本
            const processedData = this.processFluffSections({ ...bestiaryData });

            // 处理 spellcasting 字段中的 spells 和 daily
            // this.transformSpellcastingViaStringify(processedData);

            // 处理 initiative 字段（参考render.js的getInitiativeBonusNumber和_getInitiativePassive逻辑）
            if (processedData.initiative !== undefined) {
                // 检查dex是否存在且没有special属性
                const dex = processedData.dex;
                
                if (typeof processedData.initiative === 'number') {
                    // 如果原始数据中initiative是数字，保持原样输出（如人工生命仆从）
                    // 不做任何处理
                } else if (typeof processedData.initiative === 'object') {
                    // 如果原始数据中initiative是对象
                    if (processedData.initiative.initiative !== undefined) {
                        // 如果initiative.initiative已有值，使用它计算average
                        if (dex != null && !dex.special) {
                            const dexMod = Math.floor((dex - 10) / 2);
                            processedData.initiative.average = 10 + processedData.initiative.initiative;
                            // 如果有advantageMode，需要调整
                            if (processedData.initiative.advantageMode === 'adv') {
                                processedData.initiative.average += 5;
                            } else if (processedData.initiative.advantageMode === 'dis') {
                                processedData.initiative.average -= 5;
                            }
                        }
                    } else if (dex != null && !dex.special) {
                        // 如果没有initiative.initiative，需要计算
                        // 计算熟练加值（使用正确的crToPb逻辑）
                        const getProficiencyBonus = (cr: number) => {
                            if (cr < 0) return null;
                            if (cr < 5) return 2;
                            return Math.ceil(cr / 4) + 1;
                        };
                        
                        const cr = processedData.cr || 0;
                        const proficiencyBonus = getProficiencyBonus(cr);
                        const dexMod = Math.floor((dex - 10) / 2);
                        
                        // 计算先攻加值
                        let initiativeMod = dexMod;
                        if (processedData.initiative.proficiency && cr < 100 && proficiencyBonus !== null) {
                            initiativeMod += processedData.initiative.proficiency * proficiencyBonus;
                        }
                        
                        // 计算先攻定值
                        let initiativeAverage = 10 + initiativeMod;
                        if (processedData.initiative.advantageMode === 'adv') {
                            initiativeAverage += 5;
                        } else if (processedData.initiative.advantageMode === 'dis') {
                            initiativeAverage -= 5;
                        }
                        
                        processedData.initiative.initiative = initiativeMod;
                        processedData.initiative.average = initiativeAverage;
                    }
                }
            } else {
                // 如果initiative未定义，且dex存在且没有special属性，生成initiative
                const dex = processedData.dex;
                if (dex != null && !dex.special) {
                    const dexMod = Math.floor((dex - 10) / 2);
                    processedData.initiative = {
                        initiative: dexMod,
                        average: 10 + dexMod
                    };
                }
            }

            // 检查 navpills（已在数据加载后添加）
            const navpills = processedData.navpills;
            // 检查 isnavpill（从收集到的 ids 中检查）
            const isnavpill = isnavpillIds.has(id);
            // 提取 onlyfull 和 superiorfork
            const onlyfull = processedData.onlyfull;
            const superiorfork = processedData.superiorfork;

            // 调整字段顺序
            const displayName = processedData.displayName;
            const mainSource = processedData.mainSource;
            const allSources = processedData.allSources;
            const translator = processedData.translator;
            const full = processedData.full;

            delete processedData.displayName;
            delete processedData.mainSource;
            delete processedData.allSources;
            delete processedData.translator;
            delete processedData.full;
            delete processedData.onlyfull;
            delete processedData.superiorfork;
            delete processedData.navpills;

            // 重新构建对象，按新顺序放置字段
            const reorderedData: Record<string, any> = {};
            const keys = Object.keys(processedData);

            // 记录是否已经插入了需要移动的字段
            let insertedMovedFields = false;
            let insertedFullFields = false;

            for (const key of keys) {
                reorderedData[key] = processedData[key];
                // 在 page 字段后插入 displayName 等字段（仅插入一次）
                if (key === 'page' && !insertedMovedFields) {
                    if (displayName) reorderedData.displayName = displayName;
                    if (mainSource) reorderedData.mainSource = mainSource;
                    if (allSources) reorderedData.allSources = allSources;
                    if (translator !== undefined) reorderedData.translator = translator;
                    insertedMovedFields = true;
                }
                // 在 full 字段前插入 onlyfull、superiorfork、navpills、isnavpill
                if (key.startsWith('full') && !insertedFullFields) {
                    if (onlyfull) reorderedData.onlyfull = onlyfull;
                    if (superiorfork !== undefined) reorderedData.superiorfork = superiorfork;
                    if (navpills) reorderedData.navpills = true;
                    if (isnavpill) reorderedData.isnavpill = true;
                    insertedFullFields = true;
                }
            }

            // 如果没有 page 字段，则在最后插入 displayName 等字段
            if (!insertedMovedFields) {
                if (displayName) reorderedData.displayName = displayName;
                if (mainSource) reorderedData.mainSource = mainSource;
                if (allSources) reorderedData.allSources = allSources;
                if (translator !== undefined) reorderedData.translator = translator;
            }

            // 如果没有触发 full 字段的判断，则在最后插入 full 前的字段
            if (!insertedFullFields) {
                if (onlyfull) reorderedData.onlyfull = onlyfull;
                if (superiorfork !== undefined) reorderedData.superiorfork = superiorfork;
                if (navpills) reorderedData.navpills = true;
                if (isnavpill) reorderedData.isnavpill = true;
            }

            // 添加 full 字段
            if (full) reorderedData.full = full;

            const baseName = escapeFileName(mwUtil.getMwTitle(
                reorderedData.displayName?.en || reorderedData.displayName?.zh || id
            ));
            const sourceId = escapeFileName(reorderedData.mainSource?.source || 'UNKNOWN');
            const sourceDir = path.join(outputDir, sourceId);
            dirsToCreate.add(sourceDir);

            const preferredFileName = `${baseName}.json`;
            if (!writtenFileNamesBySource.has(sourceId)) {
                writtenFileNamesBySource.set(sourceId, new Set<string>());
            }
            const writtenFileNames = writtenFileNamesBySource.get(sourceId)!;
            const fileName = resolveCaseInsensitiveOutputFileName(
                writtenFileNames,
                preferredFileName,
                id
            );
            if (fileName !== preferredFileName) {
                logger.log('BestiaryMgr', `怪物导出文件名冲突，改用去重文件名：${preferredFileName} -> ${fileName} (${id})`);
            }
            this.transformSpellcastingSpells(reorderedData);
            const filePath = path.join(sourceDir, fileName);
            writeTasks.push({
                filePath,
                content: JSON.stringify(reorderedData, null, 2),
                trackPath: `bestiary/${sourceId}/${fileName}`,
                sourceId,
                uid: id,
            });
        }

        // 预创建所有目录
        for (const dir of dirsToCreate) {
            await fs.mkdir(dir, { recursive: true });
        }

        // 分批并行写入文件（每批 100 个）
        const BATCH_SIZE = 100;
        for (let i = 0; i < writeTasks.length; i += BATCH_SIZE) {
            const batch = writeTasks.slice(i, i + BATCH_SIZE);
            await Promise.all(batch.map(task =>
                fs.writeFile(task.filePath, normalizeEntityJson(task.content), 'utf-8')
                    .then(() => trackOutputFile(task.trackPath, 'bestiary', task.sourceId, task.uid))
            ));
        }
    }
}

export const bestiaryMgr = new BestiaryMgr();

const readJson = async <T>(filePath: string): Promise<T> => {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content) as T;
};

const loadBilingualFile = async <T>(relativePath: string): Promise<{ en: T; zh: T }> => {
    const enPath = path.join(config.DATA_EN_DIR, relativePath);
    const zhPath = path.join(config.DATA_ZH_DIR, relativePath);
    const [en, zh] = await Promise.all([readJson<T>(enPath), readJson<T>(zhPath)]);

    // homebrew 模式：合并对应的 homebrew 分类数据
    const homebrewCategories = HOMEBREW_FILE_MAP[relativePath];
    if (isHomebrewMode && homebrewCategories) {
        return await mergeHomebrewBilingual(en as Record<string, any>, zh as Record<string, any>, homebrewCategories) as { en: T; zh: T };
    }

    return { en, zh };
};

const loadIndexedSpellData = async (): Promise<{ en: SpellFile; zh: SpellFile }> => {
    const [enIndex, zhIndex] = await Promise.all([
        readJson<Record<string, string>>(path.join(config.DATA_EN_DIR, 'spells/index.json')),
        readJson<Record<string, string>>(path.join(config.DATA_ZH_DIR, 'spells/index.json')),
    ]);

    const loadSpellSet = async (
        baseDir: string,
        indexMap: Record<string, string>
    ): Promise<SpellFile> => {
        const spell: SpellFileEntry[] = [];
        const files = Object.values(indexMap);
        for (const fileName of files) {
            const data = await readJson<SpellFile>(path.join(baseDir, 'spells', fileName));
            spell.push(...(data.spell || []));
        }
        return { spell };
    };

    const [en, zh] = await Promise.all([
        loadSpellSet(config.DATA_EN_DIR, enIndex),
        loadSpellSet(config.DATA_ZH_DIR, zhIndex),
    ]);

    // homebrew 模式：合并 homebrew spell 数据
    if (isHomebrewMode) {
        const [enHb, zhHb] = await Promise.all([
            loadHomebrewByKeys('en', ['spell']),
            loadHomebrewByKeys('zh', ['spell']),
        ]);
        // 收集 homebrew 来源标识符
        if (enHb.spell) await collectHomebrewItemSources(enHb);
        if (enHb.spell) pushAll(en.spell, enHb.spell);
        if (zhHb.spell) pushAll(zh.spell, zhHb.spell);
    }

    return { en, zh };
};

const loadIndexedSpellFluffData = async (): Promise<{ en: SpellFluffFile; zh: SpellFluffFile }> => {
    const [enIndex, zhIndex] = await Promise.all([
        readJson<Record<string, string>>(path.join(config.DATA_EN_DIR, 'spells/fluff-index.json')),
        readJson<Record<string, string>>(path.join(config.DATA_ZH_DIR, 'spells/fluff-index.json')),
    ]);

    const loadFluffSet = async (
        baseDir: string,
        indexMap: Record<string, string>
    ): Promise<SpellFluffFile> => {
        const spellFluff: SpellFluffEntry[] = [];
        const files = Object.values(indexMap);
        for (const fileName of files) {
            const data = await readJson<SpellFluffFile>(path.join(baseDir, 'spells', fileName));
            spellFluff.push(...(data.spellFluff || []));
        }
        return { spellFluff };
    };

    const [en, zh] = await Promise.all([
        loadFluffSet(config.DATA_EN_DIR, enIndex),
        loadFluffSet(config.DATA_ZH_DIR, zhIndex),
    ]);
    return { en, zh };
};

const loadIndexedBestiaryData = async (): Promise<{ en: MonsterFile; zh: MonsterFile }> => {
    const [enIndex, zhIndex] = await Promise.all([
        readJson<Record<string, string>>(path.join(config.DATA_EN_DIR, 'bestiary/index.json')),
        readJson<Record<string, string>>(path.join(config.DATA_ZH_DIR, 'bestiary/index.json')),
    ]);

    const loadBestiarySet = async (
        baseDir: string,
        indexMap: Record<string, string>
    ): Promise<MonsterFile> => {
        const monster: MonsterFileEntry[] = [];
        for (const fileName of Object.values(indexMap)) {
            const data = await readJson<MonsterFile>(path.join(baseDir, 'bestiary', fileName));
            monster.push(...(data.monster || []));
        }
        return { monster };
    };

    const [en, zh] = await Promise.all([
        loadBestiarySet(config.DATA_EN_DIR, enIndex),
        loadBestiarySet(config.DATA_ZH_DIR, zhIndex),
    ]);

    // homebrew 模式：合并 homebrew monster 数据（homebrew 文件中键名为 'monster'，扫描所有目录包括 collection）
    if (isHomebrewMode) {
        const [enHb, zhHb] = await Promise.all([
            loadHomebrewByKeys('en', ['monster']),
            loadHomebrewByKeys('zh', ['monster']),
        ]);
        // 收集 homebrew 来源标识符
        if (enHb.monster) await collectHomebrewItemSources(enHb);
        if (enHb.monster) pushAll(en.monster, enHb.monster);
        if (zhHb.monster) pushAll(zh.monster, zhHb.monster);
    }

    return { en, zh };
};

const loadIndexedBestiaryFluffData = async (): Promise<{ en: MonsterFluffFile; zh: MonsterFluffFile }> => {
    const [enIndex, zhIndex] = await Promise.all([
        readJson<Record<string, string>>(path.join(config.DATA_EN_DIR, 'bestiary/fluff-index.json')),
        readJson<Record<string, string>>(path.join(config.DATA_ZH_DIR, 'bestiary/fluff-index.json')),
    ]);

    const loadBestiaryFluffSet = async (
        baseDir: string,
        indexMap: Record<string, string>
    ): Promise<MonsterFluffFile> => {
        const monsterFluff: MonsterFluffEntry[] = [];
        for (const fileName of Object.values(indexMap)) {
            const data = await readJson<MonsterFluffFile>(path.join(baseDir, 'bestiary', fileName));
            monsterFluff.push(...(data.monsterFluff || []));
        }
        return { monsterFluff };
    };

    const [en, zh] = await Promise.all([
        loadBestiaryFluffSet(config.DATA_EN_DIR, enIndex),
        loadBestiaryFluffSet(config.DATA_ZH_DIR, zhIndex),
    ]);
    return { en, zh };
};

const printProgress = (message: string) => {
    console.log(chalk.cyan(`[prepareData] ${message}`));
};

// tbui-nav-pills 配置
interface TbuiNavPillsConfig {
    uids?: string[];
}

let tbuiNavPillsConfig: TbuiNavPillsConfig = {};
let isnavpillIds = new Set<string>();

(async () => {
    try {
        console.log('程序开始执行...');
        // 解析命令行参数
        const args = process.argv.slice(2);
        const generatePages = args.includes('--page');
        const cleanOutput = args.includes('--clean');
        console.log(`命令行参数: ${args}, generatePages: ${generatePages}, cleanOutput: ${cleanOutput}`);
        
        const startedAt = Date.now();
        const mark = (label: string) => {
            if (process.env.PREPARE_PERF !== '1') return;
            console.log(chalk.gray(`[timing] ${label}: ${((Date.now() - startedAt) / 1000).toFixed(2)}s`));
        };
        printProgress('开始准备数据');
        if (generatePages && args.includes('--all-pages')) await beginPages();
        await createOutputFolders(generatePages, cleanOutput);
        printProgress('输出目录已重建');
        mark('createOutputFolders');
        
        // 加载 input/replace-logs.json（官方数据变更）
        await loadInputReplaceLogs();
        // 加载 input/replace-logs-homebrew.json（homebrew 数据变更）
        if (isHomebrewMode) {
            await loadInputHomebrewReplaceLogs();
        }
        mark('加载变更日志');

        // 生成出版物目录和分割出版物（仅在非page模式下）
        let contentsResult = { bookCount: 0, adventureCount: 0, copiedCount: 0 };
        if (!generatePages) {
            // 必须先刷新 output/contents，再分割书籍：
            // splitBooks 读取的就是 output/contents（其中带有 alonepage 等排版信息），
            // 两者并行时 splitBooks 可能读到缺失/过期的目录，导致 namelist 与章节输出为空。
            console.log('[prepareData] 开始生成出版物目录...');
            try {
                contentsResult = await generateContents();
            } catch (error) {
                console.error('[prepareData] 生成出版物目录失败:', error);
            }
            mark('generateContents');
            console.log('[prepareData] 开始分割扩展/模组...');
            try {
                await splitBooks();
            } catch (error) {
                console.error('[prepareData] 分割扩展和模组失败:', error);
            }
            mark('splitBooks');
            sectionTextIdMap.printStats();
            printProgress('目录生成和书籍分割完成');
        }

        // 并行加载配置和数据文件（在分割完成后执行，减少内存压力）
        const [
            tbuiConfigResult,
            bookFiles, 
            featFiles, 
            itemBaseFiles, 
            itemFiles, 
            magicVariantFiles, 
            itemFluffFiles,
            indexedData
        ] = await Promise.all([
            (async (): Promise<TbuiNavPillsConfig> => {
                try {
                    const config = await readJson(path.join('config', 'tbui-nav-pills.json'));
                    printProgress('tbui-nav-pills 配置已加载');
                    return config as TbuiNavPillsConfig;
                } catch (error) {
                    printProgress('未找到 tbui-nav-pills.json，将跳过 navpills 功能');
                    return {};
                }
            })(),
            loadBilingualFile<BookFile>('books.json'),
            loadBilingualFile<FeatFile>('feats.json'),
            loadBilingualFile<ItemBaseFile>('items-base.json'),
            loadBilingualFile<ItemFile>('items.json'),
            loadBilingualFile<MagicVariantFile>('magicvariants.json'),
            loadBilingualFile<ItemFluffFile>('fluff-items.json'),
            (async () => {
                const [spellFiles, spellFluffFiles, bestiaryFiles, bestiaryFluffFiles] = await Promise.all([
                    loadIndexedSpellData(),
                    loadIndexedSpellFluffData(),
                    loadIndexedBestiaryData(),
                    loadIndexedBestiaryFluffData(),
                ]);
                return { spellFiles, spellFluffFiles, bestiaryFiles, bestiaryFluffFiles };
            })()
        ]);
        
        tbuiNavPillsConfig = tbuiConfigResult;
        printProgress('基础 JSON 已加载');
        
        await spellMgr.loadSources(path.join(config.DATA_EN_DIR, 'spells/sources.json'));
        printProgress('json 索引已加载');

        // 加载数据到各个管理器
        const loadStart = Date.now();
        itemFluffMgr.loadData(itemFluffFiles.zh, itemFluffFiles.en);
        bookMgr.loadData(bookFiles.zh, bookFiles.en);
        featMgr.loadData(featFiles.zh, featFiles.en);
        itemPropertyMgr.loadData(itemBaseFiles.zh, itemBaseFiles.en);
        itemTypeMgr.loadData(itemBaseFiles.zh, itemBaseFiles.en);
        itemMasteryMgr.loadData(itemBaseFiles.zh, itemBaseFiles.en);
        baseItemMgr.loadData(itemBaseFiles.zh, itemBaseFiles.en);
        printProgress(`基础数据加载完成 (${((Date.now() - loadStart) / 1000).toFixed(2)}s)`);
        
        // 在 baseItemMgr 加载完成后，收集基础物品列表并生成 itemTypeCollection.json
        itemTypeMgr.collectBaseItems(baseItemMgr);

        const itemStart = Date.now();
        itemMgr.loadData(itemFiles.zh, itemFiles.en);
        magicVariantMgr.loadData(magicVariantFiles.zh, magicVariantFiles.en);
        printProgress(`物品数据加载完成 (${((Date.now() - itemStart) / 1000).toFixed(2)}s)`);

        const spellStart = Date.now();
        spellMgr.loadFluff(indexedData.spellFluffFiles.zh, indexedData.spellFluffFiles.en);
        spellMgr.loadData(indexedData.spellFiles.zh, indexedData.spellFiles.en);
        printProgress(`法术数据加载完成 (${((Date.now() - spellStart) / 1000).toFixed(2)}s)`);

        const bestiaryStart = Date.now();
        bestiaryMgr.loadFluff(indexedData.bestiaryFluffFiles.zh, indexedData.bestiaryFluffFiles.en);
        bestiaryMgr.loadData(indexedData.bestiaryFiles.zh, indexedData.bestiaryFiles.en);
        printProgress(`怪物数据加载完成 (${((Date.now() - bestiaryStart) / 1000).toFixed(2)}s)`);
        mark('管理器装载');
        
        // 统一收集所有需要添加 navpills 和 isnavpill 的 id
        const navpillsUids = new Set(tbuiNavPillsConfig.uids || []);
        
        // 收集怪物相关
        for (const [id, data] of bestiaryMgr.db) {
            if (navpillsUids.has(data.uid)) {
                (data as any).navpills = true;
                (data as any).isnavpill = true;
                
                if ((data as any).bestiaries) {
                    for (const bid of (data as any).bestiaries) {
                        isnavpillIds.add(bid);
                        const childData = bestiaryMgr.db.get(bid);
                        if (childData) {
                            (childData as any).isnavpill = true;
                        }
                    }
                }
                if ((data as any).items) {
                    for (const iid of (data as any).items) {
                        isnavpillIds.add(iid);
                    }
                }
            }
        }
        
        // 收集基础物品相关
        for (const [id, data] of baseItemMgr.db) {
            if (navpillsUids.has(data.uid)) {
                (data as any).navpills = true;
                if ((data as any).items) {
                    for (const iid of (data as any).items) {
                        isnavpillIds.add(iid);
                    }
                }
            }
        }
        
        // 收集物品相关
        for (const [id, data] of itemMgr.db) {
            if (navpillsUids.has(data.uid)) {
                (data as any).navpills = true;
                if ((data as any).items) {
                    for (const iid of (data as any).items) {
                        isnavpillIds.add(iid);
                    }
                }
            }
        }
        
        // 收集魔法变体相关
        for (const [id, data] of magicVariantMgr.db) {
            if (navpillsUids.has(data.uid)) {
                (data as any).navpills = true;
                if ((data as any).items) {
                    for (const iid of (data as any).items) {
                        isnavpillIds.add(iid);
                    }
                }
            }
        }
        
        let genericProfileCounts: Record<string, number> = {};
        let classProfileCounts = { class: 0, subclass: 0 };

        if (!generatePages) {
            // npm run start: 只生成基础数据到 output 目录
            // 并行执行所有输出任务：书籍输出与其他类别 JSON 同时运行
            const outputStart = Date.now();
            const [
                bookResult,
                featResult,
                itemPropertyResult,
                itemMasteryResult,
                itemTypeResult,
                spellResult,
                bestiaryResult,
                itemResult,
                adventureResult,
                raceResult,
                backgroundResult,
                hazardResult,
                trapResult,
                classResult
            ] = await Promise.all([
                // 书籍输出
                (async () => {
                    await bookMgr.generateFiles();
                    return bookMgr.db.size;
                })(),
                // 其他类别输出
                runFeatExporter(featMgr),
                (async () => {
                    await itemPropertyMgr.generateFiles();
                    return itemPropertyMgr.db.size;
                })(),
                (async () => {
                    await itemMasteryMgr.generateFiles();
                    return itemMasteryMgr.db.size;
                })(),
                (async () => {
                    await itemTypeMgr.generateFiles();
                    return itemTypeMgr.db.size;
                })(),
                // 独立导出器
                runSpellExporter(spellMgr),
                runBestiaryExporter(bestiaryMgr),
                runItemExporter(baseItemMgr, itemMgr, magicVariantMgr),
                runAdventureExporter(),
                runRaceExporter(),
                runBackgroundExporter(),
                runHazardExporter(),
                runTrapExporter(),
                runClassExporter(),
            ]);
            
            printProgress(`book 完成 (${bookResult})`);
            printProgress(`feat 完成 (${featResult.count})`);
            printProgress(`itemProperty 完成 (${itemPropertyResult})`);
            printProgress(`itemMastery 完成 (${itemMasteryResult})`);
            printProgress(`itemType 完成 (${itemTypeResult})`);

            printProgress(`[prepareData] spell 完成 (${spellResult.count})`);
            printProgress(`[prepareData] bestiary 完成 (${bestiaryResult.count})`);
            printProgress(`[prepareData] item 完成 (${itemResult.count})`);
            printProgress(`[prepareData] adventure 完成 (${adventureResult.count})`);
            printProgress(`[prepareData] race 完成 (${raceResult.count})`);
            printProgress(`[prepareData] background 完成 (${backgroundResult.count})`);
            printProgress(`[prepareData] hazard 完成 (${hazardResult.count})`);
            printProgress(`[prepareData] trap 完成 (${trapResult.count})`);
            printProgress(`[prepareData] class 完成 (${classResult.classCount})`);
            printProgress(`[prepareData] subclass 完成 (${classResult.subclassCount})`);
            printProgress(`所有输出任务完成 (${((Date.now() - outputStart) / 1000).toFixed(2)}s)`);
            mark('主导出器');

            classProfileCounts = { class: classResult.classCount, subclass: classResult.subclassCount };

            // 处理其他 genericProfiles
            const otherGenericProfiles = genericProfiles.filter(p => 
                !['race', 'background', 'trap', 'hazard'].includes(p.dataType)
            );
            let genericProfileData: Record<string, Record<string, any>[]> = {};
            if (otherGenericProfiles.length > 0) {
                const genericResult = await runGenericFileExporter(otherGenericProfiles, {
                    idMgr,
                    logger,
                });
                genericProfileCounts = genericResult.counts;
                genericProfileData = genericResult.data;
                for (const [dataType, count] of Object.entries(genericProfileCounts)) {
                    printProgress(`${dataType} 完成 (${count})`);
                }
            }

            // 生成统一 namelist 文件（使用写入时注册的数据）
            const namelistDir = path.join('./output', 'namelist');
            await namelistRegistry.generateFiles(namelistDir);
            mark('genericProfiles+namelist');

            // 生成 Sources.json（合并注册表数据到 have 字段）
            const classData = [...classResult.classes, ...classResult.subclasses];
            await generateSourcesJson(
                bookMgr,
                featMgr,
                spellMgr,
                baseItemMgr,
                itemMgr,
                magicVariantMgr,
                bestiaryMgr,
                raceResult.data,
                classData,
                backgroundResult.data,
                hazardResult.data,
                trapResult.data,
                genericProfileData,
                namelistDir,
                namelistRegistry.getSourceCategories()
            );

            mark('Sources');
            await idMgr.generateFiles();
            mark('idMgr(含xlsx)');
            await tagParser.generateFiles();
            await logger.generateFile();
            mark('tags+logs');
            await processGeneratedFiles();
            mark('generated');
            
            // 生成 output/replace-logs.json
            await generateOutputReplaceLogs();
            mark('replace-logs');
        } else {
            // npm run page: 只生成 wiki 页面到 output_page 目录
            // 从 output 目录读取已有的 JSON 数据

            const loadOutputDataMap = async (dataType: string): Promise<Map<string, any>> => {
                const dataMap = new Map<string, any>();
                const dataDir = path.join('./output', dataType);
                if (!(await fs.access(dataDir).then(() => true).catch(() => false))) {
                    return dataMap;
                }
                const files: string[] = [];
                const walkDir = async (dir: string): Promise<void> => {
                    const entries = await fs.readdir(dir, { withFileTypes: true });
                    for (const entry of entries) {
                        const filePath = path.join(dir, entry.name);
                        if (entry.isDirectory()) {
                            // class/race 的输出是 <名称>/<来源>/<条目>.json 两层结构
                            await walkDir(filePath);
                        } else if (entry.name.endsWith('.json')) {
                            files.push(filePath);
                        }
                    }
                };
                await walkDir(dataDir);
                // 并发读取，仍按原目录顺序解决同 ID 冲突。
                for (let i = 0; i < files.length; i += 32) {
                    const batch = await Promise.all(files.slice(i, i + 32).map(async filePath => {
                        try {
                            return JSON.parse(await fs.readFile(filePath, 'utf-8'));
                        } catch (err) {
                            console.warn(`[prepareData] 读取 ${dataType} 文件失败: ${filePath}`, err);
                        }
                    }));
                    for (const data of batch) {
                        if (data && typeof data.id === 'string') {
                            const existing = dataMap.get(data.id);
                            if (!existing) {
                                dataMap.set(data.id, data);
                            } else {
                                const newFork = data.superiorfork?.fork ?? 0;
                                const oldFork = existing.superiorfork?.fork ?? 0;
                                if (newFork === 0 && oldFork !== 0) {
                                    // 主职业与子职业同名同来源时，保留主职业在主键下
                                    dataMap.set(`${data.id}#${existing.superiorfork?.superior || 'sub'}`, existing);
                                    dataMap.set(data.id, data);
                                } else if (newFork !== 0 && oldFork === 0) {
                                    // 子职业与主职业同名时，子职业放到复合键下
                                    dataMap.set(`${data.id}#${data.superiorfork?.superior || 'sub'}`, data);
                                }
                                // 其余重复（如同一职业的多个变体文件）保持旧行为：保留首个
                            }
                        }
                    }
                }
                return dataMap;
            };

            // 加载职业数据
            const classMap = await loadOutputDataMap('class');
            const subclassMap = await loadOutputDataMap('subclass');
            for (const [id, data] of subclassMap) {
                classMap.set(id, data);
            }

            // 加载所有其他类型数据（从 output 目录读取已有的 JSON）
            const raceMap = await loadOutputDataMap('race');
            const featMap = await loadOutputDataMap('feat');
            const backgroundMap = await loadOutputDataMap('background');
            const hazardMap = await loadOutputDataMap('hazard');
            const trapMap = await loadOutputDataMap('trap');
            const bastionMap = await loadOutputDataMap('bastion');
            const boonMap = await loadOutputDataMap('boon');
            const charoptionMap = await loadOutputDataMap('charoption');
            const conditionMap = await loadOutputDataMap('condition');
            const actionMap = await loadOutputDataMap('action');
            const diseaseMap = await loadOutputDataMap('disease');
            const languageMap = await loadOutputDataMap('language');
            const deckMap = await loadOutputDataMap('deck');
            const deityMap = await loadOutputDataMap('deity');
            const objectMap = await loadOutputDataMap('object');
            const optionalfeatureMap = await loadOutputDataMap('optionalfeature');
            const rewardMap = await loadOutputDataMap('reward');
            const variantruleMap = await loadOutputDataMap('variantrule');
            const vehicleMap = await loadOutputDataMap('vehicle');
            
            const wikiPageGenerator = new WikiPageGenerator({
                books: bookFiles,
                spells: spellMgr.db,
                baseItems: baseItemMgr.db,
                items: itemMgr.db,
                magicVariants: magicVariantMgr.db,
                bestiary: bestiaryMgr.db,
                classes: classMap,
                races: raceMap,
                feats: featMap,
                backgrounds: backgroundMap,
                hazards: hazardMap,
                traps: trapMap,
                bastions: bastionMap,
                boons: boonMap,
                charoptions: charoptionMap,
                conditions: conditionMap,
                actions: actionMap,
                diseases: diseaseMap,
                languages: languageMap,
                decks: deckMap,
                deities: deityMap,
                objects: objectMap,
                optionalfeatures: optionalfeatureMap,
                rewards: rewardMap,
                variantrules: variantruleMap,
                vehicles: vehicleMap,
                logger: message => printProgress(`wikiPage: ${message}`),
            });
            const wikiPageResult = await wikiPageGenerator.generateAll();
            printProgress(
                `wikiPage 完成 (spellFiles=${wikiPageResult.spellFiles}, itemFiles=${wikiPageResult.itemFiles}, bestiaryFiles=${wikiPageResult.bestiaryFiles}, classFiles=${wikiPageResult.classFiles}, raceFiles=${wikiPageResult.raceFiles}, featFiles=${wikiPageResult.featFiles}, backgroundFiles=${wikiPageResult.backgroundFiles}, hazardFiles=${wikiPageResult.hazardFiles}, trapFiles=${wikiPageResult.trapFiles}, bastionFiles=${wikiPageResult.bastionFiles}, boonFiles=${wikiPageResult.boonFiles}, charoptionFiles=${wikiPageResult.charoptionFiles}, conditionFiles=${wikiPageResult.conditionFiles}, actionFiles=${wikiPageResult.actionFiles}, diseaseFiles=${wikiPageResult.diseaseFiles}, languageFiles=${wikiPageResult.languageFiles}, deckFiles=${wikiPageResult.deckFiles}, deityFiles=${wikiPageResult.deityFiles}, objectFiles=${wikiPageResult.objectFiles}, optionalfeatureFiles=${wikiPageResult.optionalfeatureFiles}, rewardFiles=${wikiPageResult.rewardFiles}, variantruleFiles=${wikiPageResult.variantruleFiles}, vehicleFiles=${wikiPageResult.vehicleFiles}, failed=${wikiPageResult.failed}, skippedSelfRedirects=${wikiPageResult.skippedSelfRedirects}, pageConflicts=${wikiPageResult.pageConflicts})`
            );

            const wikiPageMapPath = './output/_json-page-wiki.json';
            await fs.writeFile(wikiPageMapPath, JSON.stringify(wikiPageGenerator.pageJsonMap, null, 2), 'utf-8');
            printProgress(`已生成 ${wikiPageMapPath}，记录了 ${wikiPageGenerator.pageJsonMap.length} 个页面映射`);

            // partnered 模式下，输出全部非合作方资源的出版物 source id，供其他脚本引用
            if (isPartneredMode) {
                try {
                    const nonPartneredId = await collectNonPartneredSourceIds('zh');
                    const nonPartneredPath = path.join('./output', 'non-partnered-sources.json');
                    await fs.writeFile(
                        nonPartneredPath,
                        JSON.stringify({ sources: nonPartneredId, count: nonPartneredId.length }, null, 2),
                        'utf-8'
                    );
                    printProgress(`已生成 ${nonPartneredPath}，共 ${nonPartneredId.length} 个非合作方 source id`);
                } catch (error) {
                    console.warn('[prepareData] 收集非合作方 source id 失败:', error);
                }
            }
        }

        // 收尾：把 5etools 的写法转成 wiki 认的写法（投掷表表头、{=amountN/...} 变体参数）
        const transformResult = await postProcessOutputJson();
        if (transformResult.files) {
            printProgress(
                `已后处理 ${transformResult.files} 个输出 JSON：投掷表表头 ${transformResult.diceTables} 处，变体参数 ${transformResult.amountValues} 处`
            );
        }

        if (isBuildingPages()) {
            await import('./generateBookPages.js');
            await import('./generateSearchPages.js');
            if (!process.exitCode) await finishPages();
        }
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
        const baseOutput = `book=${bookMgr.db.size}, feat=${featMgr.db.size}, item(base=${baseItemMgr.db.size}, normal=${itemMgr.db.size}, variant=${magicVariantMgr.db.size}), spell=${spellMgr.db.size}, bestiary=${bestiaryMgr.db.size}, genericProfiles=${Object.values(genericProfileCounts).reduce((sum, count) => sum + count, 0)}, class=${classProfileCounts.class}, subclass=${classProfileCounts.subclass}`;
        const contentsOutput = `contents(book=${contentsResult.bookCount}, adventure=${contentsResult.adventureCount}, copied=${contentsResult.copiedCount})`;
        
        if (generatePages) {
            console.log(
                chalk.green(
                    `[prepareData] 完成，用时 ${elapsedSec}s，输出: ${baseOutput}`
                )
            );
        } else {
            console.log(
                chalk.green(
                    `[prepareData] 完成，用时 ${elapsedSec}s，输出: ${contentsOutput}, ${baseOutput}`
                )
            );
        }
    } catch (error) {
        console.error(chalk.red('[prepareData] 执行失败'), error);
        process.exitCode = 1;
    }
})();

/**
 * 输出 JSON 的收尾处理：投掷表表头包 {@dice}、替换 {=amountN/...} 变体参数。
 * 只处理会变成 wiki 正文的目录（书籍/模组/目录/配方），Data 卡片的表格由 Lua 自己处理。
 * 已经处理过的文件不会再次改写（表头已是 {@dice}、占位符已替换）。
 */
async function postProcessOutputJson(): Promise<{ files: number; diceTables: number; amountValues: number }> {
    const tasks: Array<() => Promise<void>> = [];
    const targets = ['book', 'adventure', 'contents', 'recipe'];
    const summary = { files: 0, diceTables: 0, amountValues: 0 };

    const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(fullPath);
                continue;
            }
            if (!entry.name.endsWith('.json')) continue;
            tasks.push(async () => {
                try {
                    let content = await fs.readFile(fullPath, 'utf-8');
                    if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
                    const data = JSON.parse(content);
                    const stats = transformOutputJson(data);
                    if (!stats.diceTables && !stats.amountValues) return;
                    await fs.writeFile(fullPath, JSON.stringify(data, null, 2), 'utf-8');
                    summary.files += 1;
                    summary.diceTables += stats.diceTables;
                    summary.amountValues += stats.amountValues;
                } catch (error) {
                    console.warn(`[prepareData] 输出 JSON 后处理失败：${fullPath}`, error);
                }
            });
        }
    };

    for (const target of targets) {
        await walk(path.join('./output', target));
    }
    await runWithConcurrency(tasks, 32);
    return summary;
}

async function processGeneratedFiles() {
    printProgress('开始处理 generated 文件夹');
    const enGeneratedDir = path.join(config.DATA_EN_DIR, 'generated');
    const zhGeneratedDir = path.join(config.DATA_ZH_DIR, 'generated');
    const outputDir = path.join('./output', 'generated');

    // 读取英文generated文件夹中的文件
    let enFiles;
    try {
        enFiles = await fs.readdir(enGeneratedDir);
    } catch (error) {
        console.error('读取英文generated文件夹失败:', error);
        return;
    }
    const jsonEnFiles = enFiles.filter(file => file.endsWith('.json'));
    
    // 读取中文generated文件夹中的文件
    let zhFiles;
    try {
        zhFiles = await fs.readdir(zhGeneratedDir);
    } catch (error) {
        console.error('读取中文generated文件夹失败:', error);
        return;
    }
    const jsonZhFiles = zhFiles.filter(file => file.endsWith('.json'));

    // 收集中英文表格数据
    let enTables: any[] = [];
    let zhTables: any[] = [];

    // 处理英文JSON文件（各文件互相独立，并行读写成倍缩短耗时）
    await Promise.all(jsonEnFiles.map(async (file) => {
        const inputPath = path.join(enGeneratedDir, file);
        
        try {
            const data = await fs.readFile(inputPath, 'utf-8');
            const parsedData = JSON.parse(data);
            
            // 特殊处理 gendata-tables.json 文件
            if (file === 'gendata-tables.json' && parsedData.table && Array.isArray(parsedData.table)) {
                enTables = parsedData.table;
            } else {
                // 普通文件处理
                const outputPath = path.join(outputDir, `${path.parse(file).name}-en.json`);
                const formattedData = JSON.stringify(parsedData, null, 2);
                await fs.writeFile(outputPath, formattedData, 'utf-8');
            }
        } catch (error) {
            console.error(`处理英文文件失败: ${file}`, error);
        }
    }));

    // 处理中文JSON文件
    await Promise.all(jsonZhFiles.map(async (file) => {
        const inputPath = path.join(zhGeneratedDir, file);
        
        try {
            const data = await fs.readFile(inputPath, 'utf-8');
            const parsedData = JSON.parse(data);
            
            // 特殊处理 gendata-tables.json 文件
            if (file === 'gendata-tables.json' && parsedData.table && Array.isArray(parsedData.table)) {
                zhTables = parsedData.table;
            } else {
                // 普通文件处理
                const outputPath = path.join(outputDir, file);
                const formattedData = JSON.stringify(parsedData, null, 2);
                await fs.writeFile(outputPath, formattedData, 'utf-8');
            }
        } catch (error) {
            console.error(`处理中文文件失败: ${file}`, error);
        }
    }));

    // 统一处理表格数据
    if (enTables.length > 0 || zhTables.length > 0) {
        await processTablesFile(enTables, zhTables);
    }

    printProgress('generated 文件夹处理完成');
}

// 处理表格文件，将表格按照 source 和 name 分割输出
async function processTablesFile(enTables: any[], zhTables: any[]) {
    const tablesOutputDir = path.join('./output', 'tables');
    await fs.mkdir(tablesOutputDir, { recursive: true });
    
    // console.log(`处理表格: 英文${enTables.length}个, 中文${zhTables.length}个`);
    
    // 同一路径只写最后一份，保留原先中文表格覆盖英文表格的顺序。
    const writes = new Map<string, string>();
    const dirs = new Set<string>();
    // 处理英文表格
    for (const table of enTables) {
        if (!table.source || !table.name) {
            console.warn('英文表格缺少source或name字段，跳过:', table);
            continue;
        }
        
        // 生成文件名：表格名.json
        const safeName = escapeFileName(table.name);
        const fileName = `${safeName}.json`;
        
        // 创建来源文件夹
        const sourceDir = path.join(tablesOutputDir, table.source);
        dirs.add(sourceDir);
        
        const outputPath = path.join(sourceDir, fileName);
        
        try {
            // 创建新格式的数据
            const newData = {
                dataType: 'table',
                displayName: {
                    en: table.name,
                    zh: ''
                },
                ...table
            };
            // 删除原始 name 字段
            delete newData.name;
            
            const formattedData = JSON.stringify(newData, null, 2);
            writes.set(outputPath, formattedData);
        } catch (error) {
            console.error(`处理英文表格失败: ${fileName}`, error);
        }
    }
    
    // 处理中文表格
    for (const table of zhTables) {
        if (!table.source || !table.name) {
            console.warn('中文表格缺少source或name字段，跳过:', table);
            continue;
        }
        
        // 生成文件名：表格名.json
        const safeName = escapeFileName(table.name);
        const fileName = `${safeName}.json`;
        
        // 创建来源文件夹
        const sourceDir = path.join(tablesOutputDir, table.source);
        dirs.add(sourceDir);
        
        const outputPath = path.join(sourceDir, fileName);
        
        try {
            // 创建新格式的数据
            const newData = {
                dataType: 'table',
                displayName: {
                    en: '',
                    zh: table.name
                },
                ...table
            };
            // 删除原始 name 字段
            delete newData.name;
            
            const formattedData = JSON.stringify(newData, null, 2);
            writes.set(outputPath, formattedData);
        } catch (error) {
            console.error(`处理中文表格失败: ${fileName}`, error);
        }
    }
    
    await runWithConcurrency([...dirs].map(dir => async () => { await fs.mkdir(dir, { recursive: true }); }));
    await runWithConcurrency([...writes].map(([file, text]) => () => fs.writeFile(file, normalizeEntityJson(text), 'utf8')));
    // console.log(`表格处理完成`);
}
