import fs from 'node:fs/promises';
import path from 'node:path';
import config from './config.js';
import { isHomebrewMode, loadHomebrewByKeys } from './homebrewLoader.js';

export type Label = { en: string; zh: string };
export type Category = { primary?: Label; primaries?: Label[]; tags?: Label[] };
export type Lookup = (tag: string, source: string, name: string) => Category;

const creatureNames: Record<string, string> = {
    aberration: '异怪', beast: '野兽', celestial: '天界生物', construct: '构装生物',
    dragon: '龙', elemental: '元素生物', fey: '妖精', fiend: '邪魔', giant: '巨人',
    humanoid: '类人生物', monstrosity: '怪兽', ooze: '泥怪', plant: '植物', undead: '亡灵',
};
const kinds: Record<string, string> = {
    creature: 'monster', monster: 'monster', spell: 'spell', item: 'item', feat: 'feat',
    race: 'race', variantrule: 'variantrule', optionalfeature: 'optionalfeature',
    background: 'background', facility: 'facility', object: 'object', vehicle: 'vehicle',
};
const files: Record<string, string> = {
    feat: 'feats', race: 'races', variantrule: 'variantrules', optionalfeature: 'optionalfeatures',
    background: 'backgrounds', facility: 'bastions', object: 'objects', vehicle: 'vehicles',
};
const key = (source: string, name: string) => (source + '|' + name).toLowerCase();
const label = (en: string, zh = en): Label => ({ en, zh: zh || en });
const plain = (v: any): string => typeof v === 'string' ? v : v?.tag || v?.type || '';
const strings = (v: any): string[] => Array.isArray(v) ? v.filter((x: any) => typeof x === 'string' && x) : [];

/** 生物类别通常是字符串，也可能是 { type, tags } 或 { choose: [...] }（例如“类人生物或怪兽”）。 */
export function creatureTypes(row: any): string[] {
    const raw = row?.type;
    if (typeof raw === 'string') return raw ? [raw] : [];
    if (!raw || typeof raw !== 'object') return [];
    if (typeof raw.type === 'string') return raw.type ? [raw.type] : [];
    const inner = raw.type && typeof raw.type === 'object' ? raw.type : raw;
    return [...strings(inner.choose), ...strings(inner.options), ...strings(inner.type)];
}

async function json(root: string, file: string) {
    try {
        return JSON.parse((await fs.readFile(path.join(root, file), 'utf8')).replace(/^\uFEFF/, ''));
    } catch (error: any) {
        if (error.code !== 'ENOENT') throw error;
        return {};
    }
}

// 目录先于实体导出，直接读取 5et 输入，避免依赖上一次的 output。
async function loadKind(kind: string): Promise<Lookup> {
    const en = config.DATA_EN_DIR;
    const zh = config.DATA_ZH_DIR;
    const records = new Map<string, any>();
    const translations = new Map<string, any>();
    const itemTypes = new Map<string, Label>();
    const add = (rows: any[], target: Map<string, any>) => {
        for (const row of rows || []) target.set(key(row.source, row.ENG_name || row.name), row);
    };
    if (kind === 'spell' || kind === 'monster') {
        const dir = kind === 'spell' ? 'spells' : 'bestiary';
        const index = await json(en, dir + '/index.json');
        for (const file of new Set(Object.values<string>(index))) {
            const filePath = path.join(dir, file);
            add((await json(en, filePath))[kind], records);
            if (kind === 'monster') add((await json(zh, filePath))[kind], translations);
        }
    } else if (kind === 'item') {
        const base = await json(en, 'items-base.json');
        const cn = await json(zh, 'items-base.json');
        for (const t of base.itemType || []) {
            itemTypes.set(t.abbreviation, label(t.name, cn.itemType?.find((x: any) => x.abbreviation === t.abbreviation)?.name));
        }
        const items = await json(en, 'items.json');
        const variants = await json(en, 'magicvariants.json');
        const bases = new Map<string, any>();
        add(base.baseitem, bases);
        for (const variant of variants.magicvariant || []) {
            const source = variant.inherits?.source || variant.source;
            const required = (variant.requires || []).map((r: any) => {
                const baseItem = r.name && bases.get(key(r.source || 'PHB', r.name));
                const code = plain(r.type || baseItem?.type).split('|')[0];
                if (code === 'AF') return 'A';
                return code || (r.sword ? 'M' : r.weapon || r.weaponCategory ? 'weapon' : '');
            });
            const type = required.length && required.every((t: string) => ['LA', 'MA', 'HA'].includes(t))
                ? 'armor' : new Set(required).size === 1 ? required[0]
                : required.length && required.every((t: string) => ['M', 'R', 'weapon', 'A'].includes(t)) ? 'weapon' : '';
            const record = { type, ...variant.inherits };
            records.set(key(source, variant.name), record);
            if (variant.name.endsWith(' (*)')) records.set(key(source, variant.name.slice(0, -4)), record);
        }
        itemTypes.set('weapon', label('Weapon', '武器'));
        itemTypes.set('armor', label('Armor', '护甲'));
        add(base.baseitem, records);
        add(items.itemGroup, records);
        add(items.item, records);
    } else if (files[kind]) {
        add((await json(en, files[kind] + '.json'))[kind], records);
    }
    if (isHomebrewMode) {
        add((await loadHomebrewByKeys('en', [kind]))[kind], records);
        if (kind === 'monster') add((await loadHomebrewByKeys('zh', [kind]))[kind], translations);
    }

    return (_, source, name) => {
        const id = key(source, name);
        let row = records.get(id);
        const seen = new Set();
        while (row?._copy && !seen.has(row._copy)) {
            const ref = row._copy;
            seen.add(ref);
            const base = records.get(key(ref.source, ref.name));
            if (!base) break;
            row = { ...base, ...row, _copy: base._copy };
        }
        if (!row) return {};
        if (kind === 'spell' && Number.isInteger(row.level)) {
            const n = row.level;
            return { primary: n === 0 ? label('Cantrips', '戏法') : label('Level ' + n, '一二三四五六七八九'[n - 1] + '环') };
        }
        if (kind === 'item') {
            const code = plain(row.type).split('|')[0];
            const primary = row.staff ? label('Staff', '法杖') : code ? itemTypes.get(code) || label(code)
                : row.wondrous ? label('Wondrous Item', '奇物') : row.weaponCategory ? label('Weapon', '武器') : undefined;
            return { primary };
        }
        if (kind === 'monster') {
            const translated = translations.get(id)?.type?.tags;
            const rawTags = (Array.isArray(row.type?.tags) ? row.type.tags : Array.isArray(row.tags) ? row.tags : []);
            const tags = rawTags.map((v: any, i: number) =>
                label(plain(v), plain(Array.isArray(translated) ? translated[i] : ''))).filter((t: Label) => t.en);
            const types = creatureTypes(row);
            const primaries = types.map(type => label(type, creatureNames[type]));
            return { primary: primaries[0], primaries, tags };
        }
        const category = plain(row.category || row.featureType?.[0] || row.ruleType || row.type);
        const featNames: Record<string, Label> = {
            G: label('General', '通用'), O: label('Origin', '起源'), FS: label('Fighting Style', '战斗风格'), EB: label('Epic Boon', '史诗恩惠'),
        };
        return { primary: category ? (kind === 'feat' && featNames[category]) || label(category) : undefined };
    };
}

const indexes = new Map<string, Promise<Lookup>>();
export async function getLookup(tag: string): Promise<Lookup> {
    const kind = kinds[tag];
    if (!kind) return () => ({});
    if (!indexes.has(kind)) indexes.set(kind, loadKind(kind));
    return indexes.get(kind)!;
}
