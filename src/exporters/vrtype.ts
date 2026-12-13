/**
 * 术语分类与名称清理。
 *
 * 术语类型写在文档的 `vrtype` 字段里，值用**英文**（wiki 侧自己翻成中文）：
 *   Action / Area of Effect / Attitude / Condition / Hazard / Other
 * 5etools 原有的 `ruleType`（C/O/V/VO，规则类型）保留不动。
 * 注意不能叫 `type`：术语文档本身有 5etools 的结构字段 `type`（如 "entries"），会被顶掉。
 *
 * 数据来源不同：
 *   - Action       ← actions.json（dataType action）
 *   - Condition    ← conditionsdiseases.json 的 condition
 *   - Hazard       ← trapshazards.json 的 hazard + trap
 *   - Area of Effect / Attitude ← variantrules.json 里名称带标记的条目
 *     （中文数据用 `光环 [效应区域]`、`友好【态度】` 这种后缀标类别，输出时要处理）
 *
 * 疾病（disease）不算术语，单独走「疾病」体系，所以这里不给它 vrtype。
 */

/** 按 dataType 直接固定的术语类型（英文值） */
const TYPE_BY_DATATYPE: Record<string, string> = {
    action: 'Action',
    condition: 'Condition',
    hazard: 'Hazard',
    trap: 'Hazard',
};

/** 全角/半角方括号都认（解析器新版可能输出 ［效应区域]） */
const AREA_OF_EFFECT_SUFFIX = /\s*[\[［]\s*效应区域\s*[\]］]\s*$/;
const ATTITUDE_SUFFIX = /\s*【\s*态度\s*】\s*$/;

/** 去掉名称里的「[效应区域]」标记（用户要求 npm run start 输出时去掉） */
export const stripTermSuffix = (name: string | null | undefined): string | null => {
    if (typeof name !== 'string') return name ?? null;
    const cleaned = name.replace(AREA_OF_EFFECT_SUFFIX, '').trim();
    return cleaned || name;
};

/**
 * 推断一条文档的术语类型（写入 `vrtype`）；不适用时返回空串（不写该字段）。
 * variantrule 用名称后缀判定：`…[效应区域]` → Area of Effect，`…【态度】` → Attitude，
 * 其余（没有标记的术语）统一记 Other，这样术语类型筛选才有完整的 Other 一组。
 */
export const termTypeOf = (
    dataType: string,
    nameZh?: string | null,
    nameEn?: string | null
): string => {
    const fixed = TYPE_BY_DATATYPE[dataType];
    if (fixed) return fixed;
    if (dataType !== 'variantrule') return '';

    const zh = String(nameZh || '');
    const en = String(nameEn || '');
    if (AREA_OF_EFFECT_SUFFIX.test(zh) || AREA_OF_EFFECT_SUFFIX.test(en)) return 'Area of Effect';
    if (ATTITUDE_SUFFIX.test(zh) || ATTITUDE_SUFFIX.test(en)) return 'Attitude';
    return 'Other';
};
