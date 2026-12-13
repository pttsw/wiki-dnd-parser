/**
 * 输出 JSON 的通用后处理（在 npm run start 的收尾阶段跑一遍）。
 *
 * 处理两件事，都是为了让 wiki 端能正确渲染 5etools 的写法：
 *   1. 投掷表表头：5etools 里表头首格写成 "1d4" / "d20" 这种纯骰子串时，它的页面会渲染成
 *      可投掷的骰子表；wiki 端（Module:Entries）靠表头里有没有 {@dice} 判断，所以这里把
 *      符合条件的表头首格包一层 {@dice ...}。
 *   2. 变体参数：5etools 的配方物件用 {=amount1}、{=amount1/v}、{=amount1/c} 这类占位符
 *      引用同一物件上的 amountN 字段，并按 / 后面的修饰符做取整、分数、大小写等转换。
 *      wiki 端不认识这套语法，所以在导出时直接算成文本。
 *
 * 判定与转换尽量对齐 5etools：
 *   - 骰子表：js/render.js 的 Renderer.table.getAutoConvertedRollMode +
 *     js/utils.js 的 RollerUtil.getColRollType / isRollableCell。
 *   - 占位符：js/render.js 的 Renderer.applyProperties（修饰符顺序 r,f,c → v,x → l,t,u,a）。
 */

type AmountSource = Record<string, any>;

const AMOUNT_TAG_RE = /\{=amount(\d+)((?:\/[^}]*)?)\}/g;

/** 5etools 认的骰子表达式（常见写法：1d4、d20、2d6+1、1d4;1d6） */
const DICE_LABEL_RE = /^(?:\d+)?d\d+(?:\s*[-+]\s*\d+)?$/i;
const ROLLABLE_CELL_RE = /^\d+([-\u2012-\u2014\u2212]\d+)?/;

const VULGAR_FRACTIONS: Record<string, string> = {
    "0.2": "⅕",
    "0.25": "¼",
    "0.333": "⅓",
    "0.4": "⅖",
    "0.5": "½",
    "0.6": "⅗",
    "0.667": "⅔",
    "0.75": "¾",
    "0.8": "⅘",
    "0.167": "⅙",
    "0.833": "⅚",
    "0.125": "⅛",
    "0.375": "⅜",
    "0.625": "⅝",
    "0.875": "⅞",
};

/** 与 5etools 一致的修饰符顺序：先取整，再换表示，最后改大小写。 */
const MODIFIER_ORDER = ["r", "f", "c", "v", "x", "l", "t", "u", "a"];

const toVulgar = (value: number): string => {
    if (Number.isInteger(value)) return String(value);
    const key = String(Number(value.toFixed(3)));
    return VULGAR_FRACTIONS[key] || String(value);
};

/** 数字转英文单词；超出范围时退回数字。 */
const SMALL_NUMBERS = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
];

const toTitleCase = (text: string): string => text.replace(/\b[a-z]/g, ch => ch.toUpperCase());

const applyModifier = (value: any, modifier: string): any => {
    const asNumber = Number(value);
    switch (modifier) {
        case "r":
            return Number.isFinite(asNumber) ? Math.round(asNumber) : value;
        case "f":
            return Number.isFinite(asNumber) ? Math.floor(asNumber) : value;
        case "c":
            return Number.isFinite(asNumber) ? Math.ceil(asNumber) : value;
        case "v":
            return Number.isFinite(asNumber) ? toVulgar(asNumber) : value;
        case "x":
            return Number.isFinite(asNumber) ? SMALL_NUMBERS[asNumber] || String(value) : value;
        case "l":
            return String(value).toLowerCase();
        case "t":
            return toTitleCase(String(value));
        case "u":
            return String(value).toUpperCase();
        case "a":
            return /^[aeiou]/i.test(String(value)) ? "an" : "a";
        default:
            return undefined;
    }
};

/** 把 `{=amount1/c}` 这类占位符按 5etools 的规则算成文本；认不出时保持原样。 */
export const resolveAmountPlaceholders = (text: string, source: AmountSource | null | undefined): string => {
    if (!text || !text.includes("{=") || !source) return text;
    return text.replace(AMOUNT_TAG_RE, (raw, index: string, rawModifiers: string) => {
        const prop = `amount${index}`;
        if (source[prop] === undefined || source[prop] === null) return raw;

        const modifiers = String(rawModifiers).replace(/^\//, "");
        if (!modifiers) return String(source[prop]);

        let value: any = source[prop];
        const ordered = [...new Set(modifiers.split("").filter(Boolean))]
            .sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
        for (const modifier of ordered) {
            const next = applyModifier(value, modifier);
            if (next === undefined) return raw;
            value = next;
        }
        return String(value);
    });
};

/** 表头首格能当骰子列就返回包好的 `{@dice ...}`；已经是 {@dice} 或不符合时返回 null。 */
export const getDiceTableHeader = (label: unknown): string | null => {
    if (typeof label !== "string") return null;
    const trimmed = label.trim();
    if (!trimmed || /^\{@dice\b/.test(trimmed)) return null;

    const plain = trimmed.replace(/\{@[^{}]*\}/g, "").trim();
    if (!plain) return null;
    const parts = plain.split(";").map(part => part.trim()).filter(Boolean);
    if (!parts.length) return null;
    if (!parts.every(part => DICE_LABEL_RE.test(part))) return null;
    return `{@dice ${trimmed}}`;
};

/** 5etools 要求第一列每行都能当骰子结果（整数、数字开头、或带 roll 的单元格）。 */
const isEveryFirstCellRollable = (rows: any[]): boolean => {
    if (!Array.isArray(rows) || !rows.length) return false;
    return rows.every(row => {
        if (!row) return false;
        const first = Array.isArray(row) ? row[0] : row.row ? row.row[0] : null;
        if (first === null || first === undefined) return false;
        if (typeof first === "number") return Number.isInteger(first);
        if (typeof first === "string") return ROLLABLE_CELL_RE.test(first);
        if (typeof first === "object") return Boolean(first.roll);
        return false;
    });
};

/** 按 5etools 的条件判定一张表并包裹表头，返回是否有改动。 */
export const applyDiceTableHeader = (table: any): boolean => {
    if (!table || table.type !== "table") return false;
    const labels = Array.isArray(table.colLabels)
        ? table.colLabels
        : Array.isArray(table.colLabelRows) && table.colLabelRows.length
            ? table.colLabelRows[table.colLabelRows.length - 1]
            : null;
    if (!Array.isArray(labels) || labels.length < 2) return false;
    if (!isEveryFirstCellRollable(table.rows || table.items || [])) return false;

    const wrapped = getDiceTableHeader(labels[0]);
    if (!wrapped) return false;
    labels[0] = wrapped;
    return true;
};

export type TransformStats = {
    diceTables: number;
    amountValues: number;
};

/**
 * 遍历一份输出 JSON：包裹骰子表表头、替换 {=amountN/...} 占位符。
 * 字符串用「最近的带 amountN 的上级对象」当数据源（与 5etools 的 applyAllProperties 一致）。
 */
export const transformOutputJson = (value: any): TransformStats => {
    const stats: TransformStats = { diceTables: 0, amountValues: 0 };

    const resolveString = (text: string, stack: AmountSource[]): string => {
        if (!text.includes("{=")) return text;
        const source = stack.find(scope => Object.keys(scope).some(prop => /^amount\d+/.test(prop)));
        if (!source) return text;
        const replaced = resolveAmountPlaceholders(text, source);
        if (replaced !== text) stats.amountValues += 1;
        return replaced;
    };

    const walk = (node: any, stack: AmountSource[]): void => {
        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i += 1) {
                const item = node[i];
                if (typeof item === "string") {
                    node[i] = resolveString(item, stack);
                } else {
                    walk(item, stack);
                }
            }
            return;
        }
        if (!node || typeof node !== "object") return;

        if (node.type === "table" && applyDiceTableHeader(node)) {
            stats.diceTables += 1;
        }

        const hasAmount = Object.keys(node).some(key => /^amount\d+/.test(key));
        const nextStack = hasAmount ? [node, ...stack] : stack;

        for (const key of Object.keys(node)) {
            const child = node[key];
            if (typeof child === "string") {
                node[key] = resolveString(child, nextStack);
            } else {
                walk(child, nextStack);
            }
        }
    };

    walk(value, []);
    return stats;
};
