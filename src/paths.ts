import path from 'path';
import { fileURLToPath } from 'url';

/**
 * 项目根目录（本文件位于 src/ 下，向上一级即仓库根）。
 *
 * 脚本里所有数据/输出路径都以项目根为基准，与「从哪个目录启动脚本」无关，
 * 也不依赖任何写死的绝对路径。
 */
export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 基于项目根拼接路径（等价于相对脚本结构的相对路径） */
export const fromRoot = (...segments: string[]): string => path.join(PROJECT_ROOT, ...segments);
