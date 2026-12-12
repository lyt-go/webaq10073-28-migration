export const recipeLabels = {
  trace: '依赖路径核对',
  compare: '产物差异核对',
  explain: '双语办理交接',
  table: '分段体积报告',
  digest: '校验制品摘要',
};

const eligibleEdges = [
  ['工作台', '监测概览'], ['监测概览', '运行样本'], ['工作台', '签发回执'],
  ['签发回执', '运行样本'], ['运行样本', '归属表'], ['归属表', '公开样本'],
];

async function trace(variant) {
  const { canonicalPaths } = await import('./trace-paths.js');
  const routes = canonicalPaths(eligibleEdges, '工作台', '运行样本');
  if (variant === 'detail') {
    const { default: ownership } = await import('./owner-annotations.json');
    return routes.map(route => `${route.join(' → ')} · ${ownership[route[1]]}`);
  }
  return routes.map(route => route.join(' → '));
}

async function compare(variant) {
  const { default: previous } = await import('./comparison-previous.json');
  const { default: proposed } = await import('./comparison-proposed.json');
  return Object.keys(proposed).flatMap(name => {
    const delta = proposed[name] - (previous[name] ?? 0);
    return delta || variant === 'detail' ? [`${name} · ${delta} B`] : [];
  });
}

async function explain(variant) {
  const { default: chinese } = await import('./handover-zh.json');
  if (variant === 'interactive') return Object.values(chinese);
  const { default: english } = await import('./handover-en.json');
  return Object.entries(chinese).map(([key, message]) => `${message} / ${english[key]}`);
}

async function table(variant) {
  const { default: first } = await import('./register-first.json');
  const segments = [first];
  if (variant === 'detail') {
    const { default: second } = await import('./register-second.json');
    segments.push(second);
  }
  return segments.flatMap(segment => segment.map(({ name, bytes }) => `${name} · ${bytes} B`));
}

async function digest(variant) {
  const { checksumRows, loadFirstSegment, loadSecondSegment } = await import('./digest/checksum.js');
  const first = await loadFirstSegment();
  if (variant === 'interactive') return checksumRows(first);
  // 完整复核才动态装载第二段登记分包；交互首开不会请求该分包。
  const second = await loadSecondSegment();
  return checksumRows([...first, ...second]);
}

export const recipes = { trace, compare, explain, table, digest };
