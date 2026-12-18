import { createHash } from 'node:crypto';
import { getLookup, type Label, type Lookup } from './catalogIndex.js';

const entries = (x: any): any[] => Array.isArray(x?.entries) ? x.entries : [];
const english = (x: any): string => x?.ENG_name || x?.name || '';
const card = (x: any) => x?.type === 'statblock' && x.tag && !x.prop?.endsWith('Fluff');
// 怪物图鉴常用一个 section 包裹介绍、图片和同一族的多个数据块。整节移动，保留介绍。
function reference(x: any) {
    if (card(x)) return x;
    if (x?.type !== 'section' || !x.name) return;
    const refs = entries(x).filter(card);
    if (refs.length && refs.every(r => r.tag === 'creature' || r.tag === 'monster')) return refs[0];
}

const initial = (name: string): Label => {
    const letter = name.normalize('NFD').trim().match(/^[a-z]/i)?.[0].toUpperCase() || '#';
    return letter === '#' ? { en: 'Other', zh: '其他' } : { en: letter, zh: letter };
};
const other = { en: 'Other', zh: '其他' };
const pageId = (parent: string, tag: string, name: string) =>
    'cat-' + createHash('sha256').update(JSON.stringify([parent, tag, name])).digest('hex').slice(0, 16);

type Group = { name: Label; items: any[]; children: Map<string, Group> };
function group(groups: Map<string, Group>, name: Label): Group {
    const key = name.en.toLowerCase();
    if (!groups.has(key)) groups.set(key, { name, items: [], children: new Map() });
    return groups.get(key)!;
}

export function groupCards(items: any[], bookId: string, tag: string, lookup: Lookup) {
    const monster = tag === 'creature' || tag === 'monster';
    const rows = items.flatMap(item => {
        const refs = card(item) ? [item] : entries(item).filter(card);
        return refs.map(ref => {
            const name = english(ref);
            const source = ref.source || ({ creature: 'MM', monster: 'MM', spell: 'PHB', item: 'DMG' } as Record<string, string>)[tag] || bookId;
            return { item, ref, name, ...lookup(tag, source, name) };
        });
    });
    // 同族不同数据块可能具有不同的类别、标签。每页保留一次族介绍和对应数据块。
    const families = new Map<Group, Map<any, Set<any>>>();
    function place(target: Group, row: typeof rows[number]) {
        if (row.item === row.ref) return target.items.push(row.item);
        if (!families.has(target)) families.set(target, new Map());
        const members = families.get(target)!;
        if (!members.has(row.item)) {
            members.set(row.item, new Set());
            target.items.push(row.item);
        }
        members.get(row.item)!.add(row.ref);
    }
    const special = monster || tag === 'spell' || tag === 'item';
    const categories = new Set(rows.map(row => row.primary?.en).filter(Boolean));
    const groups = new Map<string, Group>();
    for (const row of rows) {
        const primaries = monster
            ? (row.primaries?.length ? row.primaries : row.primary ? [row.primary] : [other])
            : [special ? row.primary || other : categories.size > 0 ? row.primary || other : initial(row.name)];
        const seenPrimary = new Set<string>();
        for (const primary of primaries) {
            if (!primary?.en || seenPrimary.has(primary.en.toLowerCase())) continue;
            seenPrimary.add(primary.en.toLowerCase());
            const parent = group(groups, primary);
            if (monster && row.tags?.length) {
                const unique = new Map(row.tags.map(t => [t.en.toLowerCase(), t]));
                for (const t of unique.values()) place(group(parent.children, t), row);
            } else {
                place(parent, row);
            }
        }
    }
    for (const [target, members] of families) {
        target.items = target.items.map(item => {
            const keep = members.get(item);
            return keep ? { ...item, entries: entries(item).filter(v => !card(v) || keep.has(v)) } : item;
        });
    }
    return groups;
}

const compare = (a: Group, b: Group) => a.name.en.localeCompare(b.name.en, 'en', { numeric: true });
function materialize(groups: Map<string, Group>, parent: string, tag: string, zh: boolean): any[] {
    return [...groups.values()].sort(compare).map(({ name, items, children }) => {
        const id = pageId(parent, tag, name.en);
        return {
            type: 'section', id, name: zh ? name.zh : name.en,
            entries: [...items, ...materialize(children, id, tag, zh)],
        };
    });
}

const cardCount = (items: any[]) => items.reduce((n, item) =>
    n + (card(item) ? 1 : reference(item) ? entries(item).filter(card).length : 0), 0);

// 字母只是索引。按同一层的总数判断分页，保留主题分组、引言和插图。
function unwrapAlphabet(list: any[], divided: Set<string>) {
    const buckets = new Map<string, any[]>();
    for (const node of list) {
        if (node?.id?.startsWith('cat-') || !/^(?:[A-Z]|Monsters \([A-Z]\))$/.test(english(node))) continue;
        const refs = entries(node).map(reference).filter(Boolean);
        const tag = refs[0]?.tag;
        if (!tag || divided.has(tag) || refs.some(ref => ref.tag !== tag)) continue;
        if (!buckets.has(tag)) buckets.set(tag, []);
        buckets.get(tag)!.push(node);
    }
    for (const [tag, nodes] of buckets) {
        if (nodes.length < 2 || new Set(nodes.map(english)).size !== nodes.length) continue;
        const children = nodes.flatMap(entries);
        if (cardCount(children) <= 30) continue;
        if (children.some(v => !reference(v) && v?.type !== 'image')) continue;
        if (list.some(v => !nodes.includes(v) && entries(v).some(x => reference(x)?.tag === tag))) continue;
        for (const node of nodes) list.splice(list.indexOf(node), 1, ...entries(node));
    }
}

export async function paginateBook(data: any[], bookId: string, zh: boolean, lookup?: Lookup) {
    async function visit(section: any, parent: string, divided: Set<string>) {
        const list = entries(section);
        if (section.id?.startsWith('cat-')) return;
        unwrapAlphabet(list, divided);
        const id = section.id || parent;
        const byTag = new Map<string, any[]>();
        const siblings = new Map<string, number>();
        for (const item of list) {
            const ref = reference(item);
            if (ref) {
                if (!byTag.has(ref.tag)) byTag.set(ref.tag, []);
                byTag.get(ref.tag)!.push(item);
            }
            if (item?.name && entries(item).length) {
                const tags = new Set(entries(item).filter(card).map(v => v.tag));
                for (const tag of tags) siblings.set(tag, (siblings.get(tag) || 0) + 1);
            }
        }
        // 上一级已经用并列小节分好的类别，在整个子树里都算“原书已分类”。
        const alreadyDivided = new Set([
            ...divided,
            ...[...siblings].filter(([, n]) => n > 1).map(([tag]) => tag),
        ]);
        for (const item of list) {
            if (entries(item).length && !reference(item)) await visit(item, id, alreadyDivided);
        }
        for (const [tag, items] of byTag) {
            if (cardCount(items) <= 30 || divided.has(tag)) continue;
            const groups = groupCards(items, bookId, tag, lookup || await getLookup(tag));
            const pages = materialize(groups, id, tag, zh);
            const moved = new Set(items);
            section.entries = section.entries.flatMap((item: any) =>
                item === items[0] ? pages : moved.has(item) ? [] : [item]);
        }
    }
    for (const [i, section] of data.entries()) {
        if (!section.id) section.id = 'chapter-' + i;
        await visit(section, section.id, new Set());
    }
}

// Book.lua 的 Processgroup_list 将非空 source 直接当作 Wiki 页面标题。
const cardDirs: Record<string, string> = {
    spell: '法术', item: '物品', bestiary: '怪物', race: '种族', class: '职业', subclass: '职业',
    background: '背景', feat: '专长', bastion: '据点', reward: '奖励', recipe: '食谱',
    optfeature: '可选特性', optionalfeature: '可选特性', vehicle: '载具', object: '物件',
    trap: '陷阱', hazard: '危害', condition: '状态', disease: '疾病', action: '动作',
    deity: '神祇', boon: '恩赐', cult: '异教', charoption: '角色创建选项', deck: '牌组',
    variantrule: '术语', language: '语言', psionic: '灵能', homecraft: '手工艺',
};

export function bookDirectory(en: any[], zh: any[], enBook: any, zhBook: any) {
    const translated = new Map<string, any>();
    function index(nodes: any[]) {
        for (const node of nodes) {
            if (node?.id) translated.set(node.id, node);
            if (card(node)) translated.set(cardKey(node), node);
            if (entries(node).length) index(node.entries);
        }
    }
    const cardKey = (v: any) => JSON.stringify([v.tag, v.source, english(v)]);
    index(zh);
    const used = new Set<string>();
    const text = { type: 'text', identifier: 0 };
    const node = (id: string, displayName: Label, headers: any[], ordinal = text, source = '') =>
        ({ displayName, ordinal, source, headers, alonepage: Boolean(id), id });
    const kinds: Record<string, string> = { creature: 'bestiary', monster: 'bestiary', facility: 'bastion' };

    const chapters = (en.length ? en : zh).map((chapter, i) => {
        const meta = enBook.contents?.[i] || {};
        const cn = zhBook.contents?.find((c: any) => c.ENG_name === meta.name) || zhBook.contents?.[i];
        const names = new Set<string>();
        const listedCards = new Set<string>();
        function collect(headers: any[]) {
            for (const h of headers || []) {
                const title = typeof h === 'string' ? h : h.ENG_header || h.header || h.name;
                if (title) (h.statblock ? listedCards : names).add(title);
                if (h.headers) collect(h.headers);
            }
        }
        collect(meta.headers ?? cn?.headers);
        // 章节概述中的同名小标题只保留在正文，目录优先链接完整章节。
        const sections = new Set(entries(chapter).filter(v => v?.type === 'section').map(english));
        function children(list: any[], inGroup = false): any[] {
            const result = [];
            for (const v of list) {
                if (card(v)) {
                    // 分类页保留全部正文，目录只列原书明确索引的卡片。
                    const enName = english(v);
                    const zhName = translated.get(cardKey(v))?.name || '';
                    if (listedCards.has(enName) || (zhName && listedCards.has(zhName))) {
                        const kind = kinds[v.tag] || v.tag;
                        const source = v.source || enBook.source || zhBook.source || enBook.id || zhBook.id;
                        const title = zhName || enName;
                        const target = kind === 'subclass' ? title.replace(/\s*[（(][^（）()]+[）)]$/, '') : title;
                        const name = target.replace(/[\\/:*?"<>|]/g, '_').trim();
                        const path = cardDirs[kind] && source ? [cardDirs[kind], source, name].join('/') : '';
                        result.push(node('', { en: enName, zh: zhName },
                            [], { type: path ? kind : 'leastname', identifier: 0 }, path));
                    }
                    continue;
                }
                if (!entries(v).length) continue;
                const synthetic = v.id?.startsWith('cat-');
                const listed = names.has(english(v)) && (v.type === 'section' || !sections.has(english(v)));
                // 族介绍和怪物卡直接展开在分类页，避免拆成仅含 subpage 的空页。
                if (inGroup && reference(v)) {
                    result.push(...children(v.entries, true));
                } else if (v.id && v.name && (synthetic || listed)) {
                    if (used.has(v.id)) continue;
                    used.add(v.id);
                    result.push(node(v.id, { en: english(v), zh: translated.get(v.id)?.name || (synthetic ? v.name : '') },
                        children(v.entries, synthetic)));
                } else {
                    result.push(...children(v.entries, inGroup));
                }
            }
            return result;
        }
        const ordinal = meta.name === 'Credits' ? { type: 'credits', identifier: 0 }
            : meta.ordinal || { type: 'chapter', identifier: 0 };
        used.add(chapter.id);
        return node(chapter.id, {
            en: meta.name || english(chapter) || chapter.id,
            zh: cn?.name || translated.get(chapter.id)?.name || '',
        }, children(entries(chapter)), ordinal);
    });
    // 同级标题共享 Wiki 路径。标签与原有小节同名时，明确标出标签页。
    function distinguish(nodes: typeof chapters) {
        for (const locale of ['zh', 'en'] as const) {
            const seen = new Set<string>();
            for (const page of nodes) {
                if (!page.id) continue;
                const title = page.displayName[locale] || page.displayName.en;
                if (seen.has(title)) {
                    const suffix = page.id.startsWith('cat-') ? (locale === 'zh' ? '标签' : 'Tag') : page.id;
                    const name = title + (locale === 'zh' ? '（' + suffix + '）' : ' (' + suffix + ')');
                    page.displayName[locale] = seen.has(name) ? name + ' ' + page.id : name;
                }
                seen.add(page.displayName[locale] || title);
            }
        }
        for (const page of nodes) distinguish(page.headers);
    }
    distinguish(chapters);
    return chapters;
}
