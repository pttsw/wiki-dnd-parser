/**
 * 往数组里批量追加元素。
 *
 * 不要用 `target.push(...items)`：homebrew 全量数据下 `subclassFeature` / `spell` / `monster`
 * 这类数组动辄几万条，展开成实参会超过引擎的实参个数上限，抛
 * `RangeError: Maximum call stack size exceeded`（本轮 homebrew 模式卡在 classExporter 就是这个原因）。
 */
export const pushAll = <T>(target: T[], items?: T[] | null): void => {
    if (!Array.isArray(items)) return;
    for (let i = 0; i < items.length; i += 1) {
        target.push(items[i]);
    }
};
