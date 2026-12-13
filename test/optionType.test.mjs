// 自测：charoption 的 optionType 是否变成顶层字段（检索器「类型」列靠它）
import { splitStructuredRecordByDiff } from "../src/exporters/shared.ts";
import { genericProfiles } from "../src/exporters/profiles.ts";
import { i18nKeyRules } from "../src/i18n.ts";

let failures = 0;
const check = (name, cond, detail) => {
    if (cond) console.log(`  PASS  ${name}`);
    else { failures += 1; console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`); }
};

const profile = genericProfiles.find(p => p.dataType === "charoption");
check("charoption profile 存在", Boolean(profile));
check("profile 声明了 optionType 为顶层", (profile?.forceCommonKeys || []).includes("optionType"),
    JSON.stringify(profile?.forceCommonKeys));
check("通用规则里也登记了 optionType", i18nKeyRules.forceCommonKeys.includes("optionType"));

const options = { forceCommonKeys: profile?.forceCommonKeys };

// 真实情况：中文数据有 optionType，英文数据没有 → 原来会被塞进 zh 块
const zh = { name: "监视者", optionType: ["DG"], entries: ["正文"] };
const en = { name: "Watchers", entries: ["text"] };
const split = splitStructuredRecordByDiff(en, zh, options);
check("optionType 提到顶层", Array.isArray(split.common.optionType) && split.common.optionType[0] === "DG",
    JSON.stringify(split.common.optionType));
check("zh 块里不再重复 optionType", !split.zh.optionType, JSON.stringify(split.zh.optionType));

// 中英文都有 optionType 且一致时也应是顶层
const split2 = splitStructuredRecordByDiff(
    { name: "Watchers", optionType: ["DG"], entries: ["text"] },
    { name: "监视者", optionType: ["DG"], entries: ["正文"] },
    options
);
check("两边都有时也是顶层", Array.isArray(split2.common.optionType), JSON.stringify(split2.common.optionType));

console.log(failures ? `FAILED ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
