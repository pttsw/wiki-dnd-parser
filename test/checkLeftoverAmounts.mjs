// 检查 output 四个目录里是否还有未替换的 {=amount…}
import fs from "node:fs";
import path from "node:path";

let files = 0;
let total = 0;
const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!entry.name.endsWith(".json")) continue;
        let text;
        try { text = fs.readFileSync(full, "utf8"); } catch { continue; }
        const hits = text.match(/\{=amount/g);
        if (hits) {
            files += 1;
            total += hits.length;
        }
    }
};
for (const dir of ["book", "adventure", "contents", "recipe"]) walk(`output/${dir}`);
console.log(`剩余 {=amount：${total} 处，涉及 ${files} 个文件`);
