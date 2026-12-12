// 校验制品摘要的摘要计算与登记范围定义。
// 交互首开只登记第一段（四条）；完整复核登记两段（八条）。
// 第二段分包永远由调用方按需动态 import，本文件不静态引入 register-second.json，
// 因此只查旧交互首开回执时不会请求第二段登记分包。

export const SCOPE_FIRST = 'first';
export const SCOPE_FULL = 'full';

export const SCOPE_LABELS = {
  [SCOPE_FIRST]: '交互首开（第一段·四条）',
  [SCOPE_FULL]: '完整复核（第一段+第二段·八条）',
};

// 当前签发格式版本。旧下载回执没有该字段，按 'legacy-v1' 对待。
export const RECEIPT_FORMAT = 'digest-receipt-v2';
export const LEGACY_FORMAT = 'legacy-v1';

export function scopeOfVariant(variant) {
  return variant === 'detail' ? SCOPE_FULL : SCOPE_FIRST;
}

// 与历史 checksumRows 的算法保持一致：对登记行数组做 JSON.stringify 后计算 SHA-256，
// 这样同一登记范围在新旧格式下得到相同摘要值，旧回执可继续查证。
export async function digestOfRows(rows) {
  const input = new TextEncoder().encode(JSON.stringify(rows));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return {
    hash,
    recordCount: rows.length,
    inputBytes: input.byteLength,
  };
}

// 兼容历史 checksumRows 的两行输出，供运行试测结果展示继续使用。
export async function checksumRows(rows) {
  const { hash, recordCount, inputBytes } = await digestOfRows(rows);
  return [`${recordCount} 条记录 · ${inputBytes} B`, hash];
}

// 真正核对第二段时才由调用方触发动态 import；集中在此处便于审查“何时传对应材料”。
export async function loadFirstSegment() {
  const { default: first } = await import('../register-first.json');
  return first;
}

export async function loadSecondSegment() {
  const { default: second } = await import('../register-second.json');
  return second;
}

// 按范围装载登记行：SCOPE_FIRST 只取第一段；SCOPE_FULL 才装载第二段分包。
export async function loadScopeRows(scope) {
  const first = await loadFirstSegment();
  if (scope === SCOPE_FIRST) return { rows: first, segments: ['register-first.json'] };
  const second = await loadSecondSegment();
  return {
    rows: [...first, ...second],
    segments: ['register-first.json', 'register-second.json'],
  };
}
