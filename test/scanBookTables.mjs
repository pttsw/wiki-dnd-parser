// 只读扫描：看真实输出里有多少表头会被包成 {@dice}、多少 {=amount..} 会被替换
import fs from "node:fs";
import path from "node:path";
import { transformOutputJson } from "../src/entryTransforms.ts";

const roots = ["output/book", "output/adventure", "output/contents", "output/recipe"];
let scanned = 0;
let changedFiles = 0;
let dice = 0;
let amounts = 0;
const diceSamples = [];
const amountSamples = [];

const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!entry.name.endsWith(".json")) continue;
        scanned += 1;
        let data;
        try {
            let content = fs.readFileSync(full, "utf-8");
            if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
            data = JSON.parse(content);
        } catch { continue; }
        const before = JSON.stringify(data).length;
        const stats = transformOutputJson(data);
        if (!stats.diceTables && !stats.amountValues) continue;
        changedFiles += 1;
        dice += stats.diceTables;
        amounts += stats.amountValues;
        if (stats.diceTables) {
            const findTable = (node, out) => {
                if (!node || typeof node !== "object") return;
                if (Array.isArray(node)) { node.forEach(n => findTable(n, out)); return; }
                if (node.type === "table" && Array.isArray(node.colLabels) && /^\{@dice/.test(String(node.colLabels[0]))) {
                    out.push(node.colLabels[0]);
                }
                Object.values(node).forEach(v => findTable(v, out));
            };
            const found = [];
            findTable(data, found);
            if (found.length && diceSamples.length < 8) diceSamples.push(`${path.relative(".", full)}: ${found.join(" | ")}`);
        }
        if (stats.amountValues && amountSamples.length < 6) {
            amountSamples.push(`${path.relative(".", full)}: ${stats.amountValues} 处`);
        }
    }
};

for (const root of roots) walk(root);

console.log(`扫描 ${scanned} 个 JSON，需要改写的 ${changedFiles} 个：投掷表表头 ${dice} 处，变体参数 ${amounts} 处`);
console.log("骰子表样例:");
diceSamples.forEach(s => console.log("  " + s));
console.log("变体参数样例:");
amountSamples.forEach(s => console.log("  " + s));
