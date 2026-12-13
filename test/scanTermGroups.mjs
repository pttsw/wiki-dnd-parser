// 用真实 namelist 模拟「术语列表」的分组，看每组多少条
import fs from "node:fs";

const read = (p) => JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));

const sources = [
    ["variantrulenamelist", "variantrule"],
    ["conditionnamelist", "condition"],
    ["actionnamelist", "action"],
    ["hazardnamelist", "hazard"],
    ["trapnamelist", "trap"],
];
const ORDER = ["动作", "效应区域", "态度", "状态", "危害", "核心规则", "可选规则", "变体规则", "变体可选规则", "其他"];

const seen = new Set();
const rows = [];
for (const [file, dataType] of sources) {
    let data = [];
    try { data = read(`output/namelist/${file}.json`).data || []; } catch { continue; }
    for (const r of data) {
        const name = r.name_zh || r.name_en || "";
        if (!name || !r.src) continue;
        const key = `${name}|${r.src}|${dataType}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ name, src: r.src, dataType, vrtype: r.vrtype || "", ruleType: r.ruleType || "" });
    }
}

const VRTYPE_LABELS = {
    "Action": "动作",
    "Area of Effect": "效应区域",
    "Attitude": "态度",
    "Condition": "状态",
    "Hazard": "危害",
    "Other": "其他",
};

const groupOf = (row) => {
    const label = VRTYPE_LABELS[row.vrtype] || "";
    if (label && label !== "其他") return label;
    let letters = Array.isArray(row.ruleType) ? row.ruleType[0] : row.ruleType;
    letters = String(letters || "");
    if (letters === "C") return "核心规则";
    if (letters === "O") return "可选规则";
    if (letters === "V") return "变体规则";
    if (letters === "VO") return "变体可选规则";
    return "其他";
};

const groups = {};
for (const row of rows) {
    const g = groupOf(row);
    groups[g] = (groups[g] || 0) + 1;
}
console.log("总条数", rows.length);
for (const g of ORDER) {
    console.log(`  ${g}: ${groups[g] || 0}`);
}
const unknown = Object.keys(groups).filter(g => !ORDER.includes(g));
console.log("未归类的组:", unknown.length ? unknown.join(",") : "(无)");
