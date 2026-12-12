// 测试用 ESM loader：把 .json 动态 import 当作默认导出处理，
// 模拟浏览器/Vite 中无需 import attributes 的 JSON 导入行为。
import { readFile } from 'node:fs/promises';

export async function resolve(specifier, context, nextResolve) {
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.json')) {
    const source = await readFile(new URL(url), 'utf8');
    return {
      format: 'module',
      source: `export default ${source};`,
      shortCircuit: true,
    };
  }
  return nextLoad(url, context);
}
