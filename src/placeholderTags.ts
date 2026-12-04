import * as fs from 'fs/promises';
import * as path from 'path';

/**
 * 5etools 的“占位符”文本（不是 {@tag}，而是直接写在正文里的裸 token）。
 *
 * 目前数据中实际出现的是：
 *   - summonSpellLevel：渲染时替换为“法术环阶”（随召唤法术环阶变化的数值）
 *   - summonClassLevel：渲染时替换为“你的职业等级”
 *
 * 它们在 5etools 里通常出现在骰子标签内，例如：
 *   {@damage 1d8 + 3 + summonSpellLevel}
 *   {@damage (summonSpellLevel - 4)d4 + 3|1d4 + 3}
 *
 * wiki 用 json 里改为 {@summonSpellLevel}，由 wiki 模板负责显示。
 */

const SUMMON_SPELL = '@@SUMMON_SPELL@@';
const SUMMON_CLASS = '@@SUMMON_CLASS@@';

const tokenToTag = (token: string): string =>
    token === SUMMON_SPELL ? 'summonSpellLevel' : 'summonClassLevel';

export const convertPlaceholderText = (input: string): string => {
    if (!input || (!input.includes('summonSpellLevel') && !input.includes('summonClassLevel'))) {
        return input;
    }

    let text = input
        .replace(/summonSpellLevel/g, SUMMON_SPELL)
        .replace(/summonClassLevel/g, SUMMON_CLASS);

    // 1) 骰子表达式末尾 + 占位符：{@damage 1d8 + 3 + summonSpellLevel}
    text = text.replace(
        /\{@(damage|dice)\s+([^{}]*?)\s*\+\s*(@@SUMMON_(?:SPELL|CLASS)@@)\s*\}/g,
        (_match, tag: string, expression: string, token: string) =>
            `{@${tag} ${expression.trim()}} + {@${tokenToTag(token)}}`
    );

    // 2) 占位符在骰子数量里、并带有显示文本：{@damage (summonSpellLevel - 4)d4 + 3|1d4 + 3}
    text = text.replace(
        /\{@(damage|dice)\s+[^{}]*?(@@SUMMON_(?:SPELL|CLASS)@@)[^{}]*?\|([^{}]+)\}/g,
        (_match, tag: string, token: string, display: string) =>
            `{@${tag} ${display.trim()}}（{@${tokenToTag(token)}}）`
    );

    // 3) 其他仍带占位符的骰子标签：保留标签名，去掉无法计算的表达式
    text = text.replace(
        /\{@(damage|dice)\s+[^{}]*?(@@SUMMON_(?:SPELL|CLASS)@@)[^{}]*?\}/g,
        (_match, _tag: string, token: string) => `{@${tokenToTag(token)}}`
    );

    // 4) 正文里剩下的裸占位符
    text = text
        .replace(new RegExp(SUMMON_SPELL, 'g'), '{@summonSpellLevel}')
        .replace(new RegExp(SUMMON_CLASS, 'g'), '{@summonClassLevel}');

    return text;
};

const convertDeep = (value: any): any => {
    if (typeof value === 'string') return convertPlaceholderText(value);
    if (Array.isArray(value)) return value.map(convertDeep);
    if (value && typeof value === 'object') {
        const next: Record<string, any> = {};
        for (const [key, child] of Object.entries(value)) {
            next[key] = convertDeep(child);
        }
        return next;
    }
    return value;
};

const SKIP_DIRS = new Set(['namelist', 'contents', 'generated', 'collection']);

/**
 * 扫描 output 下所有实体 JSON，把占位符转成 {@summonSpellLevel}。
 * 只处理实体目录，跳过 namelist/contents/generated/collection。
 */
export const normalizeOutputPlaceholderTags = async (root = './output'): Promise<number> => {
    let changedFiles = 0;

    const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const filePath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(filePath);
                continue;
            }
            if (!entry.name.endsWith('.json')) continue;

            let raw: string;
            try {
                raw = await fs.readFile(filePath, 'utf-8');
            } catch {
                continue;
            }
            if (!raw.includes('summonSpellLevel') && !raw.includes('summonClassLevel')) continue;

            let data: any;
            try {
                data = JSON.parse(raw.replace(/^\uFEFF/, ''));
            } catch {
                continue;
            }
            const next = convertDeep(data);
            const nextRaw = JSON.stringify(next);
            const prevRaw = JSON.stringify(data);
            if (nextRaw !== prevRaw) {
                await fs.writeFile(filePath, JSON.stringify(next, null, 2), 'utf-8');
                changedFiles++;
            }
        }
    };

    for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isDirectory()) continue;
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(path.join(root, entry.name));
    }

    return changedFiles;
};
