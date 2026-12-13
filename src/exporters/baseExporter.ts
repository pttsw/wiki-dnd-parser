import { normalizeEntityJson } from '../placeholderTags.js';
import { promises as fs } from 'fs';
import { isRules2024Source } from '../rules2024.js';
import path from 'path';
import config, { mwUtil } from '../config.js';
import { parseContent } from '../contentGen.js';
import { buildFluffStore } from './fluff.js';
import {
    buildReprintInfo,
    appendEnglishShadowFields,
    buildAllSources,
    buildReprintMap,
    collectRelatedIds,
    escapeFileName,
    extractTranslator,
    getDefaultId,
    getEnglishOnlyKeys,
    normalizeReprintedAs,
    resolveCaseInsensitiveOutputFileName,
    splitStructuredRecordByDiff,
} from './shared.js';
import { isHomebrewMode, HOMEBREW_FILE_MAP, mergeHomebrewBilingual, isHomebrewSource, isPartneredSource } from '../homebrewLoader.js';
import { namelistRegistry } from '../namelistRegistry.js';
import { termTypeOf, stripTermSuffix } from './vrtype.js';
import { runWithConcurrency } from '../parallelUtils.js';

export interface ExportItem {
    dataType: string;
    uid: string;
    id: string;
    displayName: {
        zh: string | null;
        en: string;
    };
    mainSource: {
        source: string;
        page: number;
    };
    [key: string]: any;
}

export interface BaseExporterConfig {
    dataType: string;
    dataFile: string;
    dataKey: string;
    fluffFile?: string;
    fluffKey?: string;
    appendEnglishShadow?: boolean;
    forceLocalizedKeys?: string[];
    customBuildEntity?: (
        enItem: Record<string, any>,
        zhItem: Record<string, any> | null | undefined,
        entryMap: Map<string, Record<string, any>>,
        reprintMap: Map<string, string[]>,
        full: { en?: any; zh?: any } | undefined,
        fluffStore: ReturnType<typeof buildFluffStore> | undefined
    ) => Record<string, any>;
}

const readJson = async <T>(filePath: string): Promise<T> => {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content) as T;
};

const loadBilingualFileCached = async (
    relativePath: string,
    cache: Map<string, { en: Record<string, any>; zh: Record<string, any> }>
) => {
    const cached = cache.get(relativePath);
    if (cached) return cached;

    const enPath = path.join(config.DATA_EN_DIR, relativePath);
    const zhPath = path.join(config.DATA_ZH_DIR, relativePath);
    let [en, zh] = await Promise.all([
        readJson<Record<string, any>>(enPath),
        readJson<Record<string, any>>(zhPath),
    ]);

    // homebrew 模式：合并对应的 homebrew 分类数据
    const homebrewCategories = HOMEBREW_FILE_MAP[relativePath];
    if (isHomebrewMode && homebrewCategories) {
        const merged = await mergeHomebrewBilingual(en, zh, homebrewCategories);
        en = merged.en;
        zh = merged.zh;
    }

    const next = { en, zh };
    cache.set(relativePath, next);
    return next;
};

const applyEntriesHtml = (
    block: Record<string, any>,
    dataType: string,
    id: string,
    locale: 'en' | 'zh'
) => {
    if (!block || block.entries === undefined) return;
    try {
        if (Array.isArray(block.entries)) {
            block.html = parseContent(block.entries);
        } else if (block.entries === '') {
            block.html = '';
        }
    } catch {
        console.log(`[BaseExporter] ${dataType}:${id}:${locale} 生成 html 失败`);
    }
};

const getDisplayName = (
    enItem: Record<string, any>,
    zhItem?: Record<string, any> | null
) => ({
    zh:
        zhItem && typeof zhItem.name === 'string' && zhItem.name.trim() !== enItem.name.trim()
            ? zhItem.name
            : null,
    en: enItem.name,
});

const defaultBuildEntity = (
    dataType: string,
    appendEnglishShadow: boolean,
    forceLocalizedKeys?: string[]
) => (
    enItem: Record<string, any>,
    zhItem: Record<string, any> | null | undefined,
    entryMap: Map<string, Record<string, any>>,
    reprintMap: Map<string, string[]>,
    full: { en?: any; zh?: any } | undefined,
    _fluffStore: ReturnType<typeof buildFluffStore> | undefined
) => {
    const id = getDefaultId(enItem);
    // 只有当存在中文翻译时，才强制本地化指定字段（如 duration）
    const effectiveForceLocalized = zhItem ? forceLocalizedKeys : undefined;
    const englishOnlyKeys = getEnglishOnlyKeys(dataType);
    const split = splitStructuredRecordByDiff(enItem, zhItem, {
        emptyZhValue: '',
        forceLocalizedKeys: effectiveForceLocalized,
        englishOnlyKeys,
    });
    const common = { ...split.common };
    const enOut = { ...split.en };
    const zhOut = { ...split.zh };
    delete (common as any).basicRules2024;
    delete (enOut as any).basicRules2024;
    delete (zhOut as any).basicRules2024;

    applyEntriesHtml(enOut, dataType, id, 'en');
    applyEntriesHtml(zhOut, dataType, id, 'zh');

    const translator = extractTranslator(common, enOut, zhOut, zhItem, enItem);
    // 取消将英文内容添加到 zh 对象中的功能
    // if (appendEnglishShadow) {
    //     appendEnglishShadowFields(zhOut, enOut);
    // }

    const relatedVersions = new Set<string>();
    normalizeReprintedAs(enItem.reprintedAs).forEach(target => relatedVersions.add(target));
    reprintMap.get(id)?.forEach(sourceId => relatedVersions.add(sourceId));

    const record: Record<string, any> = {
        dataType,
        uid: `${dataType}_${id}`,
        id,
        ...(isHomebrewSource(enItem.source) ? { ishomebrew: true } : {}),
        ...(isPartneredSource(enItem.source) ? { ispartnered: true } : {}),
        Rules2024: isRules2024Source(enItem.source),
        ...common,
        source: enItem.source,
        page: enItem.page || 0,
        translator,
        displayName: getDisplayName(enItem, zhItem),
        mainSource: {
            source: enItem.source,
            page: enItem.page || 0,
        },
        allSources: buildAllSources(collectRelatedIds(id, entryMap, reprintMap), entryMap),
        relatedVersions: relatedVersions.size > 0 ? [...relatedVersions] : undefined,
        ...buildReprintInfo(enItem.reprintedAs, reprintMap.get(id) || []),
        full,
        zh: Object.keys(zhOut).length > 0 ? zhOut : null,
        en: enOut,
    };

    // 术语类型（vrtype）+ 名称清理：危害 / 陷阱 都归「危害」
    const rawZhName = record.displayName?.zh;
    const cleanedZhName = stripTermSuffix(rawZhName);
    if (cleanedZhName && cleanedZhName !== rawZhName) {
        record.displayName = { ...record.displayName, zh: cleanedZhName };
    }
    if (record.zh && typeof record.zh.name === 'string') {
        const cleanedBlockName = stripTermSuffix(record.zh.name);
        if (cleanedBlockName) record.zh.name = cleanedBlockName;
    }
    const termType = termTypeOf(dataType, rawZhName, record.displayName?.en);
    if (termType) record.vrtype = termType;

    return record;
};

export class BaseExporter {
    private config: BaseExporterConfig;
    private fileCache: Map<string, { en: Record<string, any>; zh: Record<string, any> }>;

    constructor(config: BaseExporterConfig) {
        this.config = config;
        this.fileCache = new Map();
    }

    async loadData(): Promise<{
        enEntries: Record<string, any>[];
        zhEntries: Record<string, any>[];
        fluffStore: ReturnType<typeof buildFluffStore> | undefined;
    }> {
        const { dataFile, dataKey, fluffFile, fluffKey } = this.config;

        const bilingual = await loadBilingualFileCached(dataFile, this.fileCache);
        const enEntries = Array.isArray(bilingual.en?.[dataKey]) ? [...bilingual.en[dataKey]] : [];
        const zhEntries = Array.isArray(bilingual.zh?.[dataKey]) ? [...bilingual.zh[dataKey]] : [];

        let fluffStore: ReturnType<typeof buildFluffStore> | undefined;
        if (fluffFile && fluffKey) {
            const fluffBilingual = await loadBilingualFileCached(fluffFile, this.fileCache);
            fluffStore = buildFluffStore(
                Array.isArray(fluffBilingual.zh?.[fluffKey]) ? fluffBilingual.zh[fluffKey] : [],
                Array.isArray(fluffBilingual.en?.[fluffKey]) ? fluffBilingual.en[fluffKey] : []
            );
        }

        return { enEntries, zhEntries, fluffStore };
    }

    buildEntryMaps(enEntries: Record<string, any>[], zhEntries: Record<string, any>[]) {
        const seenEn = new Map<string, Record<string, any>>();
        for (const entry of enEntries) {
            const id = getDefaultId(entry);
            if (!seenEn.has(id)) {
                seenEn.set(id, entry);
            }
        }

        const seenZh = new Map<string, Record<string, any>>();
        for (const entry of zhEntries) {
            const id = getDefaultId(entry);
            if (!seenZh.has(id)) {
                seenZh.set(id, entry);
            }
        }

        return { seenEn, seenZh };
    }

    buildOutputData(
        enEntries: Record<string, any>[],
        zhEntries: Record<string, any>[],
        fluffStore: ReturnType<typeof buildFluffStore> | undefined
    ): Record<string, any>[] {
        const { dataType, appendEnglishShadow = true, customBuildEntity, forceLocalizedKeys } = this.config;
        const buildEntityFn = customBuildEntity || defaultBuildEntity(dataType, appendEnglishShadow, forceLocalizedKeys);

        const { seenEn, seenZh } = this.buildEntryMaps(enEntries, zhEntries);
        const reprintMap = buildReprintMap(enEntries, getDefaultId);

        const outputData: Record<string, any>[] = [];
        for (const enItem of enEntries) {
            const id = getDefaultId(enItem);
            const zhItem = seenZh.get(id);
            const full = fluffStore?.getFull(id);
            outputData.push(buildEntityFn(enItem, zhItem, seenEn, reprintMap, full, fluffStore));
        }

        return outputData;
    }

    async writeOutputFiles(outputData: Record<string, any>[], outputDir: string): Promise<void> {
        await fs.mkdir(outputDir, { recursive: true });
        const writtenFileNames = new Map<string, Set<string>>();
        // 缓存「目录创建中的 Promise」，避免并发写同一目录时在 mkdir 完成前就 writeFile（ENOENT）
        const dirReady = new Map<string, Promise<void>>();
        const ensureDir = (dir: string): Promise<void> => {
            let ready = dirReady.get(dir);
            if (!ready) {
                ready = fs.mkdir(dir, { recursive: true }).then(() => undefined);
                dirReady.set(dir, ready);
            }
            return ready;
        };
        const writeTasks: Array<() => Promise<void>> = [];

        // 文件名去重依赖顺序，先在同步循环里确定文件名；文件写入本身并发执行
        for (const item of outputData) {
            const sourceId = escapeFileName(item.mainSource.source);
            const sourceDir = path.join(outputDir, sourceId);

            const baseName = escapeFileName(mwUtil.getMwTitle(item.displayName.en || item.displayName.zh || item.id));
            const preferredFileName = `${baseName}.json`;

            if (!writtenFileNames.has(sourceId)) {
                writtenFileNames.set(sourceId, new Set<string>());
            }
            const usedNames = writtenFileNames.get(sourceId)!;

            const fileName = resolveCaseInsensitiveOutputFileName(usedNames, preferredFileName, item.id);
            const filePath = path.join(sourceDir, fileName);

            writeTasks.push(async () => {
                await ensureDir(sourceDir);
                await fs.writeFile(filePath, normalizeEntityJson(JSON.stringify(item, null, 2)), 'utf-8');
            });

            // 写入时同步注册到 namelist
            namelistRegistry.register(this.config.dataType, item);
        }

        await runWithConcurrency(writeTasks, 32);
    }

    async run(): Promise<{ count: number; data: Record<string, any>[] }> {
        const { dataType } = this.config;
        const outputDir = path.join('./output', dataType);

        const { enEntries, zhEntries, fluffStore } = await this.loadData();
        const outputData = this.buildOutputData(enEntries, zhEntries, fluffStore);
        
        await this.writeOutputFiles(outputData, outputDir);

        return { count: outputData.length, data: outputData };
    }
}