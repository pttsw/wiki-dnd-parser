import { normalizeEntityJson } from '../placeholderTags.js';
import { promises as fs } from 'fs';
import { isRules2024Source } from '../rules2024.js';
import path from 'path';
import config, { mwUtil } from '../config.js';
import { parseContent, tagParser } from '../contentGen.js';
import { buildFluffStore } from './fluff.js';
import {
    appendEnglishShadowFields,
    buildAllSources,
    buildReprintInfo,
    buildReprintMap,
    buildSuperiorfork,
    collectRelatedIds,
    escapeFileName,
    extractTranslator,
    getDefaultId,
    getEnglishOnlyKeys,
    normalizeReprintedAs,
    resolveCaseInsensitiveOutputFileName,
    splitStructuredRecordByDiff,
} from './shared.js';
import { isHomebrewMode, loadHomebrewByKeys, isHomebrewSource, isPartneredSource } from '../homebrewLoader.js';
import { pushAll } from '../arrayUtils.js';

const readJson = async <T>(filePath: string): Promise<T> => {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content) as T;
};

const loadIndexedClassData = async () => {
    const [enIndex, zhIndex] = await Promise.all([
        readJson<Record<string, string>>(path.join(config.DATA_EN_DIR, 'class/index.json')),
        readJson<Record<string, string>>(path.join(config.DATA_ZH_DIR, 'class/index.json')),
    ]);

    const loadSet = async (baseDir: string, indexMap: Record<string, string>) => {
        const out = {
            class: [] as Record<string, any>[],
            subclass: [] as Record<string, any>[],
            classFeature: [] as Record<string, any>[],
            subclassFeature: [] as Record<string, any>[],
        };

        for (const [className, fileName] of Object.entries(indexMap)) {
            const data = await readJson<Record<string, any>>(path.join(baseDir, 'class', fileName));
            for (const cls of data.class || []) {
                cls._className = className;
            }
            for (const sub of data.subclass || []) {
                sub._className = className;
            }
            out.class.push(...(data.class || []));
            out.subclass.push(...(data.subclass || []));
            out.classFeature.push(...(data.classFeature || []));
            out.subclassFeature.push(...(data.subclassFeature || []));
        }

        return out;
    };

    const [en, zh] = await Promise.all([
        loadSet(config.DATA_EN_DIR, enIndex),
        loadSet(config.DATA_ZH_DIR, zhIndex),
    ]);

    // homebrew 模式：合并 homebrew class 和 subclass 数据
    if (isHomebrewMode) {
        const [enHbClass, zhHbClass, enHbSub, zhHbSub] = await Promise.all([
            loadHomebrewByKeys('en', ['class', 'classFeature']),
            loadHomebrewByKeys('zh', ['class', 'classFeature']),
            loadHomebrewByKeys('en', ['subclass', 'subclassFeature']),
            loadHomebrewByKeys('zh', ['subclass', 'subclassFeature']),
        ]);
        if (enHbClass.class) pushAll(en.class, enHbClass.class);
        if (enHbClass.classFeature) pushAll(en.classFeature, enHbClass.classFeature);
        if (zhHbClass.class) pushAll(zh.class, zhHbClass.class);
        if (zhHbClass.classFeature) pushAll(zh.classFeature, zhHbClass.classFeature);
        if (enHbSub.subclass) pushAll(en.subclass, enHbSub.subclass);
        if (enHbSub.subclassFeature) pushAll(en.subclassFeature, enHbSub.subclassFeature);
        if (zhHbSub.subclass) pushAll(zh.subclass, zhHbSub.subclass);
        if (zhHbSub.subclassFeature) pushAll(zh.subclassFeature, zhHbSub.subclassFeature);
    }

    return { en, zh };
};

const loadIndexedClassFluffData = async () => {
    const [enIndex, zhIndex] = await Promise.all([
        readJson<Record<string, string>>(path.join(config.DATA_EN_DIR, 'class/fluff-index.json')),
        readJson<Record<string, string>>(path.join(config.DATA_ZH_DIR, 'class/fluff-index.json')),
    ]);

    const loadSet = async (baseDir: string, indexMap: Record<string, string>) => {
        const out = {
            classFluff: [] as Record<string, any>[],
            subclassFluff: [] as Record<string, any>[],
        };

        for (const fileName of Object.values(indexMap)) {
            const data = await readJson<Record<string, any>>(path.join(baseDir, 'class', fileName));
            out.classFluff.push(...(data.classFluff || []));
            out.subclassFluff.push(...(data.subclassFluff || []));
        }

        return out;
    };

    const [en, zh] = await Promise.all([
        loadSet(config.DATA_EN_DIR, enIndex),
        loadSet(config.DATA_ZH_DIR, zhIndex),
    ]);

    return { en, zh };
};

// 递归解析结构中的所有字符串：为其中任意层级的 {@tag}（含嵌套 entries 内的表格单元格）补全来源后缀
// 说明：homebrew 数据里偶尔会出现过深或自引用的结构，这里加深度上限 + 祖先环检测，
// 否则在部分平台（栈帧大小不同）会直接 RangeError: Maximum call stack size exceeded。
const MAX_PARSE_DEPTH = 500;

const parseTagsRecursively = (
    value: any,
    isZh: boolean,
    ancestors: WeakSet<object> = new WeakSet(),
    depth: number = 0
): any => {
    if (typeof value === 'string') {
        return tagParser.parse(value, isZh);
    }
    if (depth >= MAX_PARSE_DEPTH) {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item: any) => parseTagsRecursively(item, isZh, ancestors, depth + 1));
    }
    if (value && typeof value === 'object') {
        if (ancestors.has(value)) {
            return value;
        }
        ancestors.add(value);
        try {
            const result: Record<string, any> = {};
            for (const key of Object.keys(value)) {
                result[key] = parseTagsRecursively(value[key], isZh, ancestors, depth + 1);
            }
            return result;
        } finally {
            ancestors.delete(value);
        }
    }
    return value;
};

// 为 additionalSpells 中缺少来源后缀的纯法术名补上默认来源（prepared/known/expanded/innate），如 英雄气概 -> 英雄气概|PHB
const enrichAdditionalSpells = (additionalSpells: any): any => {
    if (!Array.isArray(additionalSpells)) return additionalSpells;
    return additionalSpells.map((entry: any) => {
        if (!entry || typeof entry !== 'object') return entry;
        const out: Record<string, any> = { ...entry };
        for (const key of ['prepared', 'known', 'expanded', 'innate']) {
            const spells = out[key];
            if (!spells || typeof spells !== 'object') continue;
            const newSpells: Record<string, any> = {};
            for (const level of Object.keys(spells)) {
                const value = spells[level];
                // 仅处理纯法术名数组；choose/选择对象等保持原样
                if (Array.isArray(value)) {
                    newSpells[level] = value.map((name: any) => {
                        if (typeof name !== 'string') return name;
                        // 已带来源后缀(|x)则保留，否则补上默认来源 PHB
                        return name.includes('|') ? name : `${name}|PHB`;
                    });
                } else {
                    newSpells[level] = value;
                }
            }
            out[key] = newSpells;
        }
        return out;
    });
};

const applyEntriesHtml = (
    block: Record<string, any>,
    id: string,
    locale: 'en' | 'zh'
) => {
    if (!block || block.entries === undefined) return;
    try {
        if (Array.isArray(block.entries)) {
            block.entries = block.entries.map((entry: any) => parseTagsRecursively(entry, locale === 'zh'));
            block.html = parseContent(block.entries);
        } else if (block.entries === '') {
            block.html = '';
        }
    } catch {
        console.log(`[ClassExporter] ${id}:${locale} 生成 html 失败`);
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

const buildEntityBase = (
    enItem: Record<string, any>,
    zhItem: Record<string, any> | null | undefined,
    entryMap: Map<string, Record<string, any>>,
    reprintMap: Map<string, string[]>,
    full: { en?: any; zh?: any } | undefined,
    dataType: string = 'class',
) => {
    const id = getDefaultId(enItem);
    const englishOnlyKeys = getEnglishOnlyKeys(dataType);
    const split = splitStructuredRecordByDiff(enItem, zhItem, {
        emptyZhValue: '',
        forceLocalizedKeys: ['multiclassing'],
        englishOnlyKeys,
    });
    const common = { ...split.common };
    const enOut = { ...split.en };
    const zhOut = { ...split.zh };

    delete common.source;
    delete common.page;
    delete common.classSource;
    delete common._className;
    delete enOut.source;
    delete enOut.page;
    delete enOut.classSource;
    delete enOut._className;
    delete zhOut.source;
    delete zhOut.page;
    delete zhOut.classSource;
    delete zhOut._className;

    applyEntriesHtml(enOut, id, 'en');
    applyEntriesHtml(zhOut, id, 'zh');

    const translator = extractTranslator(common, enOut, zhOut, zhItem, enItem);
    // 取消将英文内容添加到 zh 对象中的功能
    // appendEnglishShadowFields(zhOut, enOut);

    const relatedVersions = new Set<string>();
    normalizeReprintedAs(enItem.reprintedAs).forEach(target => relatedVersions.add(target));
    reprintMap.get(id)?.forEach(sourceId => relatedVersions.add(sourceId));

    const result: Record<string, any> = {
        dataType: 'class',
        uid: `class_${id}`,
        id,
        ...(isHomebrewSource(enItem.source) ? { ishomebrew: true } : {}),
        ...(isPartneredSource(enItem.source) ? { ispartnered: true } : {}),
        Rules2024: isRules2024Source(enItem.source),
        ...common,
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
    delete result.source;
    delete result.page;
    delete result.classSource;
    delete result._className;
    return result;
};

const getSubclassCompositeKey = (item: Record<string, any>) =>
    `${item.name}|${item.source}|${item.className || ''}|${item.classSource || ''}`;

const resolveSubclassCopy = (
    item: Record<string, any>,
    sourceMap: Map<string, Record<string, any>>,
    visited = new Set<string>()
): Record<string, any> => {
    if (!item._copy?.name) return item;
    const copyKey = `${item._copy.name}|${item._copy.source}|${item._copy.className || ''}|${item._copy.classSource || ''}`;
    if (visited.has(copyKey)) return item;
    const base = sourceMap.get(copyKey);
    if (!base) return item;
    visited.add(copyKey);
    const resolvedBase = resolveSubclassCopy(base, sourceMap, visited);
    const merged = {
        ...resolvedBase,
        ...item,
    };
    delete merged._copy;
    return merged;
};

export interface ClassExporterResult {
    classCount: number;
    subclassCount: number;
    classes: Record<string, any>[];
    subclasses: Record<string, any>[];
}

export const runClassExporter = async (): Promise<ClassExporterResult> => {
    const [classData, fluffData] = await Promise.all([
        loadIndexedClassData(),
        loadIndexedClassFluffData(),
    ]);

    const classFluffStore = buildFluffStore(fluffData.zh.classFluff, fluffData.en.classFluff);
    const subclassFluffStore = buildFluffStore(fluffData.zh.subclassFluff, fluffData.en.subclassFluff);

    const classEnMap = new Map(classData.en.class.map(item => [getDefaultId(item), item]));
    const classZhMap = new Map(classData.zh.class.map(item => [getDefaultId(item), item]));
    const classReprintMap = buildReprintMap(classData.en.class, getDefaultId);

    const { entries: subclassEnEntries, map: subclassEnMap } = (() => {
        const sourceMap = new Map<string, Record<string, any>>();
        for (const entry of classData.en.subclass) {
            sourceMap.set(getSubclassCompositeKey(entry), entry);
        }

        const byId = new Map<string, Record<string, any>>();
        for (const entry of classData.en.subclass) {
            const resolved = resolveSubclassCopy(entry, sourceMap);
            const id = getDefaultId(resolved);
            const previous = byId.get(id);
            if (!previous) {
                byId.set(id, resolved);
                continue;
            }
            // 优先保留非 _copy 的版本；若两者都无 _copy，优先保留 classSource 与 source 一致的原版
            const prevIsCopy = !!previous._copy;
            const currIsCopy = !!entry._copy;
            if (prevIsCopy && !currIsCopy) {
                byId.set(id, resolved);
            } else if (prevIsCopy === currIsCopy) {
                const prevMatch = previous.classSource === previous.source;
                const currMatch = resolved.classSource === resolved.source;
                if (currMatch && !prevMatch) {
                    byId.set(id, resolved);
                }
            }
        }

        return {
            entries: [...byId.values()],
            map: byId,
        };
    })();

    const { entries: subclassZhEntries, map: subclassZhMap } = (() => {
        const sourceMap = new Map<string, Record<string, any>>();
        for (const entry of classData.zh.subclass) {
            sourceMap.set(getSubclassCompositeKey(entry), entry);
        }

        const byId = new Map<string, Record<string, any>>();
        for (const entry of classData.zh.subclass) {
            const resolved = resolveSubclassCopy(entry, sourceMap);
            const id = getDefaultId(resolved);
            const previous = byId.get(id);
            if (!previous) {
                byId.set(id, resolved);
                continue;
            }
            // 优先保留非 _copy 的版本；若两者都无 _copy，优先保留 classSource 与 source 一致的原版
            const prevIsCopy = !!previous._copy;
            const currIsCopy = !!entry._copy;
            if (prevIsCopy && !currIsCopy) {
                byId.set(id, resolved);
            } else if (prevIsCopy === currIsCopy) {
                const prevMatch = previous.classSource === previous.source;
                const currMatch = resolved.classSource === resolved.source;
                if (currMatch && !prevMatch) {
                    byId.set(id, resolved);
                }
            }
        }

        return {
            entries: [...byId.values()],
            map: byId,
        };
    })();

    const subclassReprintMap = buildReprintMap(subclassEnEntries, getDefaultId);

    // 构建 subclassFeature 映射表
    const buildSubclassFeatureMap = (lang: 'en' | 'zh') => {
        const map = new Map<string, Record<string, any>>();
        
        const features = lang === 'en' ? classData.en.subclassFeature : classData.zh.subclassFeature;
        
        for (const feature of features) {
            const featureName = feature.name || feature.ENG_name || '';
            const className = feature.className || '';
            const classSource = feature.classSource || feature.source || '';
            const subclassShortName = feature.subclassShortName || feature.subclassName || '';
            const subclassSource = feature.subclassSource || feature.source || '';
            const level = feature.level || 0;
            
            if (!featureName || !className || !subclassShortName) continue;
            
            const keys = [];
            keys.push(`${featureName}|${className}|${classSource}|${subclassShortName}|${subclassSource}|${level}`);
            keys.push(`${featureName}|${className}|${classSource}|${subclassShortName}|${subclassSource}||${level}`);
            keys.push(`${featureName}|${className}|${classSource}|${subclassShortName}||${subclassSource}|${level}`);
            keys.push(`${featureName}|${className}||${subclassShortName}|${subclassSource}|${level}`);
            keys.push(`${featureName}|${className}|${classSource}|${subclassShortName}||${level}`);
            keys.push(`${featureName}|${className}||${subclassShortName}||${level}`);
            
            for (const key of keys) {
                if (!map.has(key)) {
                    map.set(key, feature);
                }
            }
        }
        
        return map;
    };
    
    const subclassFeatureEnMap = buildSubclassFeatureMap('en');
    const subclassFeatureZhMap = buildSubclassFeatureMap('zh');
    
    // 构建 classFeature 映射表
    const buildClassFeatureMap = () => {
        const map = new Map<string, Record<string, any>>();
        
        const allFeatures = [...classData.en.classFeature, ...classData.zh.classFeature];
        
        for (const feature of allFeatures) {
            const names = [feature.name, feature.ENG_name].filter(Boolean) as string[];
            const className = feature.className || '';
            const classSource = feature.classSource || '';
            const featureSource = feature.source || classSource;
            const subclassShortName = feature.subclassShortName || '';
            const level = feature.level || 0;

            if (names.length === 0 || !className) continue;

            for (const featureName of names) {
                const keys = [
                    // 5etools classFeature 引用格式：Name|ClassName|SubclassShortName|Level|Source
                    `${featureName}|${className}|${subclassShortName}|${level}|${featureSource}`,
                    `${featureName}|${className}||${level}|${featureSource}`,
                    `${featureName}|${className}|${subclassShortName}|${level}|${classSource}`,
                    `${featureName}|${className}||${level}|${classSource}`,
                    // 无来源的旧格式
                    `${featureName}|${className}|${classSource}|${level}`,
                    `${featureName}|${className}||${level}`,
                ];
                for (const key of keys) {
                    if (!map.has(key)) {
                        map.set(key, feature);
                    }
                }
            }
        }
        
        return map;
    };
    
    const classFeatureMap = buildClassFeatureMap();
    
    const parseFeatureRef = (ref: string): { name: string; level: number; source: string; className: string; subclass: string } | null => {
        if (typeof ref !== 'string' || !ref.includes('|')) return null;
        const parts = ref.split('|');
        return {
            name: parts[0] || '',
            className: parts[1] || '',
            subclass: parts[2] || '',
            level: Number(parts[3]) || 0,
            source: parts[4] || '',
        };
    };

    const expandClassFeatures = (features: any[], isZh: boolean): any[] => {
        const result: any[] = [];
        
        for (const item of features) {
            if (typeof item === 'string') {
                const feature = classFeatureMap.get(item);
                if (feature) {
                    const expanded = { ...feature };
                    // 递归处理特性的 entries 字段中的 refClassFeature
                    expandRefClassFeatureInEntries(expanded);
                    result.push(expanded);
                } else {
                    // 解析不到完整特性时，至少保留名称与等级，避免 wiki 端只剩空占位
                    const ref = parseFeatureRef(item);
                    result.push(ref
                        ? { name: ref.name, ENG_name: ref.name, level: ref.level, source: ref.source || undefined }
                        : item);
                }
            } else if (item && typeof item === 'object') {
                if (item.type === 'refClassFeature' && item.classFeature) {
                    const feature = classFeatureMap.get(item.classFeature);
                    if (feature) {
                        const expanded = { ...feature };
                        // 递归处理特性的 entries 字段中的 refClassFeature
                        expandRefClassFeatureInEntries(expanded);
                        result.push(expanded);
                    } else {
                        result.push(item);
                    }
                } else if (item.classFeature && item.gainSubclassFeature === true) {
                    const ref = parseFeatureRef(item.classFeature);
                    // 5etools 的 gainSubclassFeature 引用本身对应一条 classFeature（带 entries），
                    // 优先合并完整特性，再保留引用/表格显示名等字段。
                    const referenced = classFeatureMap.get(item.classFeature);
                    const enriched: Record<string, any> = referenced ? { ...referenced } : {};
                    for (const key of Object.keys(item)) enriched[key] = item[key];
                    if (ref) {
                        if (!enriched.name) enriched.name = ref.name;
                        if (!enriched.ENG_name) enriched.ENG_name = ref.name;
                        if (!enriched.level) enriched.level = ref.level;
                        if (!enriched.source) enriched.source = ref.source || undefined;
                    }
                    expandRefClassFeatureInEntries(enriched);
                    result.push(enriched);
                } else {
                    // 递归处理条目内的 refClassFeature
                    expandRefClassFeatureInEntries(item);
                    result.push(item);
                }
            } else {
                result.push(item);
            }
        }
        
        // 引用展开后才有完整的 entries，包括内嵌的 refClassFeature。
        for (const feature of result) {
            if (feature && typeof feature === 'object') processTagsInFeature(feature, isZh);
        }
        return result;
    };
    
    // refClassFeature 展开：homebrew 里可能存在 A→B→A 的循环引用，用 chain 记录当前引用链避免无限展开
    const MAX_REF_EXPAND_DEPTH = 64;
    const expandRefClassFeatureInEntries = (
        item: any,
        chain: Set<string> = new Set(),
        depth: number = 0
    ): void => {
        if (!item || typeof item !== 'object') return;
        if (depth >= MAX_REF_EXPAND_DEPTH) return;
        
        // 如果是 options 类型，处理其 entries
        if (item.type === 'options' && Array.isArray(item.entries)) {
            item.entries = item.entries.map((entry: any) => {
                if (entry && typeof entry === 'object') {
                    if (entry.type === 'refClassFeature' && entry.classFeature) {
                        const feature = classFeatureMap.get(entry.classFeature);
                        if (feature) {
                            if (chain.has(entry.classFeature)) return entry;
                            chain.add(entry.classFeature);
                            const expanded = { ...feature, type: 'refClassFeature' };
                            expandRefClassFeatureInEntries(expanded, chain, depth + 1);
                            chain.delete(entry.classFeature);
                            return expanded;
                        }
                    }
                    expandRefClassFeatureInEntries(entry, chain, depth + 1);
                }
                return entry;
            });
        }
        
        // 处理 entries 字段（包括 type: "entries" 的情况）
        if (Array.isArray(item.entries)) {
            item.entries = item.entries.map((entry: any) => {
                if (entry && typeof entry === 'object') {
                    if (entry.type === 'refClassFeature' && entry.classFeature) {
                        const feature = classFeatureMap.get(entry.classFeature);
                        if (feature) {
                            if (chain.has(entry.classFeature)) return entry;
                            chain.add(entry.classFeature);
                            const expanded = { ...feature, type: 'refClassFeature' };
                            expandRefClassFeatureInEntries(expanded, chain, depth + 1);
                            chain.delete(entry.classFeature);
                            return expanded;
                        }
                    }
                    expandRefClassFeatureInEntries(entry, chain, depth + 1);
                }
                return entry;
            });
        }
        
        // 递归处理其他可能包含 entries 的字段
        for (const key of Object.keys(item)) {
            if (key !== 'entries' && item[key] && typeof item[key] === 'object') {
                expandRefClassFeatureInEntries(item[key], chain, depth + 1);
            }
        }
    };
    
    const processTagsInFeature = (feature: any, isZh: boolean, depth: number = 0) => {
        if (!feature || typeof feature !== 'object' || depth >= MAX_REF_EXPAND_DEPTH) return;
        
        if (Array.isArray(feature.entries)) {
            feature.entries = feature.entries.map((entry: any) => parseTagsRecursively(entry, isZh));
        }
        
        if (feature.subclassFeatures && Array.isArray(feature.subclassFeatures)) {
            feature.subclassFeatures = feature.subclassFeatures.map((sf: any) => {
                if (sf && typeof sf === 'object') {
                    processTagsInFeature(sf, isZh, depth + 1);
                }
                return sf;
            });
        }
        
        if (feature.classFeatures && Array.isArray(feature.classFeatures)) {
            feature.classFeatures = feature.classFeatures.map((cf: any) => {
                if (cf && typeof cf === 'object') {
                    processTagsInFeature(cf, isZh, depth + 1);
                }
                return cf;
            });
        }
    };
    
    const expandRefSubclassFeatures = (features: any[], isZh: boolean = false): any[] => {
        const result: any[] = [];
        const subclassFeatureMap = isZh ? subclassFeatureZhMap : subclassFeatureEnMap;
        
        for (const item of features) {
            if (typeof item === 'string') {
                const feature = subclassFeatureMap.get(item);
                if (feature) {
                    const expanded = { ...feature };
                    processTagsInFeature(expanded, isZh);
                    const extractedFeatures = extractRefFeaturesFromEntries(expanded, isZh);
                    result.push(expanded);
                    result.push(...extractedFeatures);
                } else {
                    result.push(item);
                }
            } else if (item && typeof item === 'object') {
                if (item.type === 'refSubclassFeature' && item.subclassFeature) {
                    const feature = subclassFeatureMap.get(item.subclassFeature);
                    if (feature) {
                        const expanded = { ...feature };
                        processTagsInFeature(expanded, isZh);
                        const extractedFeatures = extractRefFeaturesFromEntries(expanded, isZh);
                        result.push(expanded);
                        result.push(...extractedFeatures);
                    } else {
                        result.push(item);
                    }
                } else {
                    const newItem = { ...item };
                    processTagsInFeature(newItem, isZh);
                    const extractedFeatures = extractRefFeaturesFromEntries(newItem, isZh);
                    result.push(newItem);
                    result.push(...extractedFeatures);
                }
            } else {
                result.push(item);
            }
        }
        
        return result;
    };
    
    const extractRefFeaturesFromEntries = (feature: any, isZh: boolean = false, chain: Set<string> = new Set()): any[] => {
        const extracted: any[] = [];
        const subclassFeatureMap = isZh ? subclassFeatureZhMap : subclassFeatureEnMap;
        
        if (feature && feature.entries && Array.isArray(feature.entries)) {
            feature.entries = feature.entries.filter((entry: any) => {
                if (entry && typeof entry === 'object' && entry.type === 'refSubclassFeature' && entry.subclassFeature) {
                    const refId = entry.subclassFeature as string;
                    const refFeature = subclassFeatureMap.get(refId);
                    // chain 记录当前展开链，避免 homebrew 数据里 A→B→A 的循环引用导致无限递归
                    if (refFeature && !chain.has(refId)) {
                        chain.add(refId);
                        const expanded = { ...refFeature };
                        processTagsInFeature(expanded, isZh);
                        const nestedExtracted = extractRefFeaturesFromEntries(expanded, isZh, chain);
                        chain.delete(refId);
                        extracted.push(expanded);
                        extracted.push(...nestedExtracted);
                    }
                    return false;
                }
                return true;
            });
        }
        
        return extracted;
    };
    
    // 生成 class 数据
    const classOutput: Record<string, any>[] = [];
    // 构建职业名称映射表（中文 -> 英文）

    const classNameMap = new Map<string, string>();

    for (const enClass of classData.en.class) {

        const zhClass = classZhMap.get(getDefaultId(enClass));

        if (zhClass) {

            classNameMap.set(zhClass.name, enClass.name);

        }

    }

    

    for (const enClass of classData.en.class) {
        const id = getDefaultId(enClass);
        const zhClass = classZhMap.get(id);

        const classId = `${enClass.name}|${enClass.source}`;
        const isBasicRules2024 = isRules2024Source(enClass.source);

        const sourceMap = new Map<string, Record<string, any>>();
        for (const entry of classData.en.subclass) {
            sourceMap.set(getSubclassCompositeKey(entry), entry);
        }
        
        const subclassesForClass = classData.en.subclass
            .filter(item => {
                const classNameEn = classNameMap.get(item.className) || item.className;
                return `${classNameEn}|${item.classSource}` === classId;
            })
            .map(item => resolveSubclassCopy(item, sourceMap));

        const subclassMap = new Map<string, any[]>();
        for (const subclass of subclassesForClass) {
            const displayNameEn = subclass.shortName || subclass.name || '';
            if (!subclassMap.has(displayNameEn)) {
                subclassMap.set(displayNameEn, []);
            }
            subclassMap.get(displayNameEn)!.push(subclass);
        }

        const classes: string[] = [];
        for (const [, subclasses] of subclassMap) {
            if (subclasses.length > 0) {
                // 优先选择 Rules2024 与母职业一致的子职业
                const matched = subclasses.find(sub => {
                    const subIsBasicRules2024 = isRules2024Source(sub.source);
                    return subIsBasicRules2024 === isBasicRules2024;
                });
                classes.push(getDefaultId(matched || subclasses[0]));
            }
        }

        const classEntityBase = buildEntityBase(
            enClass,
            zhClass,
            classEnMap,
            classReprintMap,
            classFluffStore.getFull(id)
        );
        
        // 替换 classFeatures 中的 ID 为完整对象
        try {
            if (classEntityBase.zh && classEntityBase.zh.classFeatures) {
                classEntityBase.zh.classFeatures = expandClassFeatures(classEntityBase.zh.classFeatures, true);
            }
            if (classEntityBase.en && classEntityBase.en.classFeatures) {
                classEntityBase.en.classFeatures = expandClassFeatures(classEntityBase.en.classFeatures, false);
            }
        } catch (error) {
            console.warn(`[classExporter] 展开职业 ${id} 的特性失败，已跳过其特性展开:`, error);
        }

        // 为 additionalSpells 中缺少来源的法术名补上默认来源
        if (classEntityBase.zh && classEntityBase.zh.additionalSpells) {
            classEntityBase.zh.additionalSpells = enrichAdditionalSpells(classEntityBase.zh.additionalSpells);
        }
        if (classEntityBase.en && classEntityBase.en.additionalSpells) {
            classEntityBase.en.additionalSpells = enrichAdditionalSpells(classEntityBase.en.additionalSpells);
        }
        
        if (enClass.isSidekick !== true) {
            classOutput.push({
                ...classEntityBase,
                classes,
            });
        }
    }

    // 处理「换皮主职业」（reskin）：复制同名主职业的机制，保留自己的介绍，并互相补 allSources
    const RESKIN_COPY_FIELDS = [
        'hd', 'proficiency', 'primaryAbility', 'spellcastingAbility', 'casterProgression',
        'preparedSpellsProgression', 'preparedSpellsChange', 'cantripProgression',
        'spellsKnownProgressionFixed', 'spellsKnownProgressionFixedAllowLowerLevel',
        'featProgression', 'classTableGroups', 'classFeatures', 'subclassTitle',
        'startingProficiencies', 'startingEquipment', 'multiclassing', 'spellcastingProgression',
    ];
    const isEmptyValue = (value: any): boolean => {
        if (value === undefined || value === null) return true;
        if (Array.isArray(value)) return value.length === 0;
        if (typeof value === 'string') return value.trim() === '';
        if (typeof value === 'object') return Object.keys(value).length === 0;
        return false;
    };
    const fillMissing = (target: Record<string, any>, source: Record<string, any> | undefined | null) => {
        if (!source) return;
        for (const field of RESKIN_COPY_FIELDS) {
            if (isEmptyValue(target[field]) && !isEmptyValue(source[field])) {
                target[field] = source[field];
            }
        }
    };

    for (const entity of classOutput) {
        const copy = entity.zh?._copy || entity.en?._copy;
        const reskinRef = entity.zh?.reskinOf?.[0] || entity.en?.reskinOf?.[0];
        const refName = copy?.name || (typeof reskinRef === 'string' ? reskinRef.split('|')[0] : '');
        const refSource = copy?.source || (typeof reskinRef === 'string' ? reskinRef.split('|')[1] : '');
        if (!refName || !refSource) continue;

        const core = classOutput.find(other => other !== entity
            && other.mainSource?.source === refSource
            && (other.displayName?.zh === refName || other.displayName?.en === refName
                || other.zh?.name === refName || other.en?.name === refName));
        if (!core) continue;

        fillMissing(entity, core);
        if (entity.zh) fillMissing(entity.zh, core.zh);
        if (entity.en) fillMissing(entity.en, core.en);
        entity.reskinOf = core.id;
        entity.isReskin = true;

        const mergedSources = [entity.mainSource, ...(core.allSources || [])].filter(Boolean);
        const seen = new Set<string>();
        entity.allSources = mergedSources.filter((item: any) => {
            const key = `${item.source}|${item.page}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });

        core.allSources = [...(core.allSources || []), entity.mainSource].filter((item: any, index: number, arr: any[]) =>
            arr.findIndex((other: any) => other.source === item.source && other.page === item.page) === index
        );
    }

    // 生成 subclass 数据
    const subclassOutput: Record<string, any>[] = [];
    for (const enSubclass of subclassEnEntries) {
        const id = getDefaultId(enSubclass);
        const zhSubclass = subclassZhMap.get(id);

        const superiorClassName = classNameMap.get(enSubclass.className) || enSubclass.className;
        const superiorId = `${superiorClassName}|${enSubclass.classSource}`;

        const subclassIsBasicRules2024 = isRules2024Source(enSubclass.source);

        const entityBase = buildEntityBase(
            enSubclass,
            zhSubclass,
            subclassEnMap,
            subclassReprintMap,
            subclassFluffStore.getFull(id)
        );
        
        // 替换 subclassFeatures 中的 ID 为完整对象
        try {
            if (entityBase.zh && entityBase.zh.subclassFeatures) {
                entityBase.zh.subclassFeatures = expandRefSubclassFeatures(entityBase.zh.subclassFeatures, true);
            }
            if (entityBase.en && entityBase.en.subclassFeatures) {
                entityBase.en.subclassFeatures = expandRefSubclassFeatures(entityBase.en.subclassFeatures, false);
            }
        } catch (error) {
            // 单个子职业的数据异常（如循环引用/超深嵌套）不应中断整个流程
            console.warn(`[classExporter] 展开子职业 ${id} 的特性失败，已跳过其特性展开:`, error);
        }

        // 为 additionalSpells 中缺少来源的法术名补上默认来源
        if (entityBase.zh && entityBase.zh.additionalSpells) {
            entityBase.zh.additionalSpells = enrichAdditionalSpells(entityBase.zh.additionalSpells);
        }
        if (entityBase.en && entityBase.en.additionalSpells) {
            entityBase.en.additionalSpells = enrichAdditionalSpells(entityBase.en.additionalSpells);
        }

        subclassOutput.push({
            ...entityBase,
            superiorfork: buildSuperiorfork({
                superior: superiorId,
                fork: 1,
            }),
        });
    }

    // 构建官方职业名称列表（小写），用于将"翻版/变体"归入官方职业文件夹
    const officialClassNames = new Set<string>();
    for (const enClass of classData.en.class) {
        if (enClass.name) {
            officialClassNames.add(enClass.name.toLowerCase());
        }
    }

    // 判断一个职业名称是否是官方职业的翻版/变体，如果是则返回对应的官方职业名
    const getTargetFolder = (className: string): string => {
        for (const officialName of officialClassNames) {
            // 完全匹配官方职业名（如 "barbarian"）
            if (className === officialName) return officialName;
            // 匹配 "alternate X" 模式（如 "alternate barbarian"）
            if (className.startsWith('alternate ' + officialName)) return officialName;
            // 匹配 "X rework" 或 "X reworked" 模式（如 "barbarian rework"）
            if (className.startsWith(officialName + ' rework')) return officialName;
            // 匹配 "X (MultiClass)" 等括号后缀模式
            if (className.startsWith(officialName + ' (')) return officialName;
        }
        return className; // 非翻版，使用原名称作为文件夹名
    };

    // 输出 class 文件
    const classOutputDir = path.join('./output', 'class');
    await fs.mkdir(classOutputDir, { recursive: true });
    const classWrittenFileNames = new Map<string, Set<string>>();

    for (const item of classOutput) {
        // 特殊处理：Artificer|EFA 强制设置 Rules2024: true
        if (item.id === 'Artificer|EFA') {
            item.Rules2024 = true;
        }
        const rawClassName = (item.displayName.en || item.id.split('|')[0] || 'other').toLowerCase();
        const className = getTargetFolder(rawClassName);
        const sourceId = escapeFileName(item.mainSource.source);
        const sourceDir = path.join(classOutputDir, className, sourceId);
        await fs.mkdir(sourceDir, { recursive: true });

        const baseName = escapeFileName(mwUtil.getMwTitle(item.displayName.en || item.displayName.zh || item.id));
        const preferredFileName = `${baseName}.json`;
        
        const key = `${className}|${sourceId}`;
        if (!classWrittenFileNames.has(key)) {
            classWrittenFileNames.set(key, new Set<string>());
        }
        const usedNames = classWrittenFileNames.get(key)!;
        
        const fileName = resolveCaseInsensitiveOutputFileName(usedNames, preferredFileName, item.id);
        const filePath = path.join(sourceDir, fileName);
        await fs.writeFile(filePath, normalizeEntityJson(JSON.stringify(item, null, 2)), 'utf-8');
    }

    // 输出 subclass 文件
    const subclassOutputDir = path.join('./output', 'class');
    await fs.mkdir(subclassOutputDir, { recursive: true });
    const subclassWrittenFileNames = new Map<string, Set<string>>();

    for (const item of subclassOutput) {
        // 特殊处理：Artificer|EFA 的子职业强制设置 Rules2024: true
        if (item.superiorfork?.superior === 'Artificer|EFA') {
            item.Rules2024 = true;
        }

        const rawClassName = item.superiorfork?.superior?.split('|')[0]?.toLowerCase() || 'other';
        const className = getTargetFolder(rawClassName);
        const sourceId = escapeFileName(item.mainSource.source);
        const sourceDir = path.join(subclassOutputDir, className, sourceId);
        await fs.mkdir(sourceDir, { recursive: true });

        const baseName = escapeFileName(mwUtil.getMwTitle(item.displayName.en || item.displayName.zh || item.id));
        const preferredFileName = `${baseName}.json`;
        
        const key = `${className}|${sourceId}`;
        if (!subclassWrittenFileNames.has(key)) {
            subclassWrittenFileNames.set(key, new Set<string>());
        }
        const usedNames = subclassWrittenFileNames.get(key)!;
        
        const fileName = resolveCaseInsensitiveOutputFileName(usedNames, preferredFileName, item.id);
        const filePath = path.join(sourceDir, fileName);
        await fs.writeFile(filePath, normalizeEntityJson(JSON.stringify(item, null, 2)), 'utf-8');
    }

    // 生成 namelist
    const namelistDir = path.join('./output', 'namelist');
    await fs.mkdir(namelistDir, { recursive: true });
    
    // 构建主职业 Rules2024 映射表（按完整职业 ID 匹配，如 "Wizard|PHB"）
    const classBasicRulesMap = new Map<string, boolean>();
    for (const item of classOutput) {
        const className = item.id.split('|')[0]; // 提取职业名称（如 "Wizard"）
        const source = item.id.split('|')[1]; // 提取来源（如 "XPHB"）
        
        // 特殊处理：EFA 来源的奇械师（Artificer）强制设置为 Rules2024
        let basicRulesValue = isRules2024Source(item.mainSource?.source || item.source);
        if (className === 'Artificer' && source === 'EFA') {
            basicRulesValue = true;
        }
        
        // 按完整职业 ID 存储（如 "Wizard|PHB"）
        classBasicRulesMap.set(item.id, basicRulesValue);
    }
    
    const classNamelistData = [
        ...classOutput.map(item => {
            const className = item.id.split('|')[0];
            const source = item.id.split('|')[1];
            
            // 特殊处理：EFA 来源的奇械师（Artificer）强制设置为 Rules2024
            let Rules2024 = isRules2024Source(item.mainSource?.source || item.source);
            if (className === 'Artificer' && source === 'EFA') {
                Rules2024 = true;
            }
            
            return {
                id: item.id || '',
                src: item.mainSource?.source || '',
                name_en: item.displayName?.en || '',
                name_zh: item.displayName?.zh || item.displayName?.en || '',
                ...(item.ishomebrew ? { ishomebrew: true } : {}),
                ...(item.ispartnered ? { ispartnered: true } : {}),
                ...(item.isReskin ? { isReskin: true, reskinOf: item.reskinOf } : {}),
                Rules2024,
                superior: item.superiorfork?.superior || ''
            };
        }),
        ...subclassOutput.map(item => {
            const superiorId = item.superiorfork?.superior || '';
            const parentBasicRules2024 = classBasicRulesMap.get(superiorId) || false;
            const Rules2024 = isRules2024Source(item.mainSource?.source || item.source) || parentBasicRules2024;
            
            return {
                id: item.id || '',
                src: item.mainSource?.source || '',
                name_en: item.displayName?.en || '',
                name_zh: item.displayName?.zh || item.displayName?.en || '',
                ...(item.ishomebrew ? { ishomebrew: true } : {}),
                ...(item.ispartnered ? { ispartnered: true } : {}),
                Rules2024,
                superior: superiorId
            };
        })
    ];
    
    const classOutputNamelist = {
        type: 'class',
        data: classNamelistData
    };
    
    const classOutputPath = path.join(namelistDir, 'classnamelist.json');
    await fs.writeFile(classOutputPath, JSON.stringify(classOutputNamelist, null, 2), 'utf-8');
    console.log(`已生成 classnamelist.json 文件：${classOutputPath}`);

    const subclassNamelistData = subclassOutput.map(item => ({
        id: item.id || '',
        src: item.mainSource?.source || '',
        name_en: item.displayName?.en || '',
        name_zh: item.displayName?.zh || item.displayName?.en || '',
        ...(item.ishomebrew ? { ishomebrew: true } : {}),
        ...(item.ispartnered ? { ispartnered: true } : {}),
        Rules2024: isRules2024Source(item.mainSource?.source || item.source),
        superior: item.superiorfork?.superior || ''    }));
    
    const subclassOutputNamelist = {
        type: 'subclass',
        data: subclassNamelistData
    };
    
    const subclassOutputPath = path.join(namelistDir, 'subclassnamelist.json');
    await fs.writeFile(subclassOutputPath, JSON.stringify(subclassOutputNamelist, null, 2), 'utf-8');
    console.log(`已生成 subclassnamelist.json 文件：${subclassOutputPath}`);

    return { 
    classCount: classOutput.length, 
    subclassCount: subclassOutput.length,
    classes: classOutput,
    subclasses: subclassOutput
};
};
