// 自测：投掷表表头包裹 + {=amountN/...} 变体参数
import { transformOutputJson, getDiceTableHeader, resolveAmountPlaceholders } from "../src/entryTransforms.ts";

let failures = 0;
const check = (name, cond, detail) => {
    if (cond) console.log(`  PASS  ${name}`);
    else { failures += 1; console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`); }
};

// --- 骰子表判定 ---
check("1d4 能包", getDiceTableHeader("1d4") === "{@dice 1d4}");
check("d20 能包", getDiceTableHeader("d20") === "{@dice d20}");
check("2d6+1 能包", getDiceTableHeader("2d6+1") === "{@dice 2d6+1}");
check("1d4;1d6 能包", getDiceTableHeader("1d4;1d6") === "{@dice 1d4;1d6}");
check("已是 {@dice} 不再包", getDiceTableHeader("{@dice 1d4}") === null);
check("普通表头不包", getDiceTableHeader("力量") === null);
check("带文字的骰子不包", getDiceTableHeader("1d4 点伤害") === null);

// --- 变体参数 ---
const ing = { type: "ingredient", entry: "{=amount1/v} 磅 厚切培根", amount1: 1 };
const egg = { type: "ingredient", entry: "{=amount1/c} {@unit {=amount1/c}|蛋|鸡蛋}", amount1: 1 };
const half = { type: "ingredient", entry: "{=amount1/v} 茶匙", amount1: 0.5 };
check("整数原样", resolveAmountPlaceholders("{=amount1}", { amount1: 3 }) === "3");
check("/v 整数", resolveAmountPlaceholders("{=amount1/v}", { amount1: 1 }) === "1");
check("/v 半", resolveAmountPlaceholders("{=amount1/v}", { amount1: 0.5 }) === "½");
check("/c 向上取整", resolveAmountPlaceholders("{=amount1/c}", { amount1: 1.5 }) === "2");
check("/r 四舍五入", resolveAmountPlaceholders("{=amount1/r}", { amount1: 1.5 }) === "2");
check("/f 向下取整", resolveAmountPlaceholders("{=amount1/f}", { amount1: 1.9 }) === "1");
check("/xt 数字转单词首字母大写", resolveAmountPlaceholders("{=amount1/xt}", { amount1: 2 }) === "Two");
check("未知修饰符保持原样", resolveAmountPlaceholders("{=amount1/q}", { amount1: 2 }) === "{=amount1/q}");
check("缺字段保持原样", resolveAmountPlaceholders("{=amount9/c}", { amount1: 2 }) === "{=amount9/c}");

// --- 整份文档 ---
const doc = {
    zh: {
        entries: [
            {
                type: "table",
                caption: "力量",
                colLabels: ["1d4", "高力量", "低力量"],
                rows: [["1", "筋肉", "虚弱"], ["2", "矫健", "纤细"], ["3", "安全感", "局促"], ["4", "直爽", "拐弯抹角"]],
            },
            {
                type: "table",
                caption: "普通表",
                colLabels: ["等级", "特性"],
                rows: [["1", "甲"], ["2", "乙"]],
            },
            {
                type: "table",
                caption: "首列不是数字",
                colLabels: ["d6", "结果"],
                rows: [["一", "甲"]],
            },
            egg,
            {
                type: "entries",
                entries: [{ type: "ingredient", entry: "{=amount1/v} 茶匙 盐", amount1: 0.5 }],
            },
            { type: "table", colLabels: ["{@dice 1d100}", "结果"], rows: [["1", "甲"]] },
        ],
    },
    // 整块字符串（html 等）不应被乱改
    zhHtml: "<div>{=amount1/c}</div>",
};

const stats = transformOutputJson(doc);
const tables = doc.zh.entries;
check("骰子表只包一张", stats.diceTables === 1, String(stats.diceTables));
check("表头已包", tables[0].colLabels[0] === "{@dice 1d4}", tables[0].colLabels[0]);
check("普通表没动", tables[1].colLabels[0] === "等级");
check("首列不可掷的不包", tables[2].colLabels[0] === "d6");
check("已包的没重复", tables[5].colLabels[0] === "{@dice 1d100}");
check("ingredient 里的 /c 替换", egg.entry === "1 {@unit 1|蛋|鸡蛋}", egg.entry);
check("嵌套 ingredient 的 /v 替换", doc.zh.entries[4].entries[0].entry === "½ 茶匙 盐", doc.zh.entries[4].entries[0].entry);
check("amount 替换计数", stats.amountValues === 2, String(stats.amountValues));

// 再跑一次应当是幂等的
const second = transformOutputJson(doc);
check("重复处理无改动", second.diceTables === 0 && second.amountValues === 0, JSON.stringify(second));

console.log(failures ? `FAILED ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
