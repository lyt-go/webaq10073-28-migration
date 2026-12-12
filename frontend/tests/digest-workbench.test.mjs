// 摘要工作台的 DOM 交互冒烟测试：用最小 DOM 垫片驱动真实的 mountDigestWorkbench，
// 覆盖渲染、事件委托、两条复核路径与查证回显。
// 运行：node --no-warnings --loader ./tests/json-loader.mjs ./tests/digest-workbench.test.mjs
import assert from 'node:assert/strict';

// ── 最小 DOM 垫片（只实现工作台实际用到的 API）──────────────────────────────
class El {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.listeners = {};
    this._innerHTML = '';
    this.textContent = '';
    this.className = '';
    this.disabled = false;
    this.value = '';
    this.classList = {
      _set: new Set(),
      toggle(name, force) {
        if (force) this._set.add(name); else this._set.delete(name);
      },
    };
    this.dataset = {};
  }

  set innerHTML(value) {
    this.ownInnerHTML = value;
    this._innerHTML = value;
    // 解析工作台委托所需的 data-action / data-id 按钮（disabled 状态一并识别）。
    this.children = [];
    const buttonRe = /<button\b([\s\S]*?)<\/button>/g;
    let match;
    while ((match = buttonRe.exec(value)) !== null) {
      const tag = match[1];
      const action = /data-action="([^"]+)"/.exec(tag)?.[1];
      const id = /data-id="([^"]+)"/.exec(tag)?.[1];
      if (!action || !id) continue;
      const btn = new El('button');
      btn.dataset.action = action;
      btn.dataset.id = id;
      btn.textContent = tag.replace(/^[\s\S]*>/, '').trim();
      if (/\bdisabled\b/.test(tag)) btn.disabled = true;
      btn.closest = selector => (selector === 'button[data-action]' ? btn : null);
      this.children.push(btn);
    }
  }

  get innerHTML() {
    return this._innerHTML;
  }

  append(...nodes) {
    this.children.push(...nodes);
    for (const node of nodes) node.parent = this;
    // 记录节点文本，供查证回显断言使用。
    this.textContent = nodes.map(node => node.textContent ?? '').join('');
  }

  replaceChildren(...nodes) {
    this.children = [...nodes];
    for (const node of nodes) node.parent = this;
    // 串接子节点自身的标记，保证按钮与查证回显都可从父容器解析到。
    this._innerHTML = nodes.map(node => node.ownInnerHTML ?? node._innerHTML ?? '').join('\n');
  }

  addEventListener(type, handler) {
    (this.listeners[type] ??= []).push(handler);
  }

  dispatch(type, event) {
    for (const handler of this.listeners[type] ?? []) handler(event);
  }

  // 从整棵子树（含 innerHTML 字符串）收集按钮，按 action+id 去重。
  collectButtons() {
    const seen = new Map();
    const parse = el => {
      const buttonRe = /<button\b([\s\S]*?)<\/button>/g;
      let match;
      while ((match = buttonRe.exec(el.ownInnerHTML ?? el._innerHTML ?? '')) !== null) {
        const tag = match[1];
        const action = /data-action="([^"]+)"/.exec(tag)?.[1];
        const id = /data-id="([^"]+)"/.exec(tag)?.[1];
        if (!action || !id || seen.has(`${action}:${id}`)) continue;
        const btn = new El('button');
        btn.dataset.action = action;
        btn.dataset.id = id;
        if (/\bdisabled\b/.test(tag)) btn.disabled = true;
        btn.closest = selector => (selector === 'button[data-action]' ? btn : null);
        seen.set(`${action}:${id}`, btn);
      }
      for (const child of el.children) parse(child);
    };
    parse(this);
    return [...seen.values()];
  }

  clickAction(action, id) {
    const button = this.collectButtons().find(btn => btn.dataset.action === action && btn.dataset.id === id);
    assert.ok(button, `找不到按钮 ${action}/${id}`);
    assert.equal(button.disabled, false, `按钮 ${action} 不应被禁用`);
    this.dispatch('click', { target: button, preventDefault() {} });
  }

  findAction(action, id) {
    return this.collectButtons().find(btn => btn.dataset.action === action && btn.dataset.id === id);
  }
}

const registry = new Map();
const register = (selector, el) => {
  registry.set(selector, el);
  return el;
};

const memory = new Map();
globalThis.localStorage = {
  getItem: key => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: key => memory.delete(key),
  clear: () => memory.clear(),
};
globalThis.Option = class {
  constructor(text, value) {
    this.text = text;
    this.value = value;
  }
};
globalThis.document = {
  createElement: tag => new El(tag),
  querySelector: selector => registry.get(selector) ?? null,
};

// ── 登记工作台用到的节点 ─────────────────────────────────────────────────────
const ids = [
  '#digest-status', '#digest-verify-result', '#digest-tables',
  '#digest-issue-form', '#digest-supplement-form', '#digest-reset',
  '#digest-run', '#digest-budget', '#digest-release',
  '#digest-receipt-rows', '#digest-claim-rows', '#digest-supplement-rows',
  '#supplement-receipt', '#supplement-reviewer', '#supplement-label', '#supplement-uri',
  '#claim-reviewer',
];
const nodes = Object.fromEntries(ids.map(id => [id, register(id, new El('div'))]));
// 垫片里 #digest-tables 是独立节点，显式挂上三个表格主体以模拟 DOM 嵌套。
nodes['#digest-tables'].children.push(
  nodes['#digest-receipt-rows'],
  nodes['#digest-claim-rows'],
  nodes['#digest-supplement-rows'],
);

const runs = [
  { id: 'run-i-1', recipe: 'digest', variant: 'interactive', transferBytes: 12000, rows: [] },
  { id: 'run-d-1', recipe: 'digest', variant: 'detail', transferBytes: 20000, rows: [] },
];
memory.set('bundle-audit-desk:chunk-trials', JSON.stringify(runs));

const { mountDigestWorkbench } = await import('../chunk-trials/digest/digest-workbench.js');
const store = await import('../chunk-trials/digest/store.js');

await mountDigestWorkbench();

let passed = 0;
const check = name => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// 动态 import 解析时机不固定，轮询等待查证回显出现，避免固定延时造成偶发失败。
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function waitForVerify(pattern) {
  const html = () => nodes['#digest-verify-result'].children
    .map(node => node.ownInnerHTML ?? node._innerHTML ?? '').join('\n');
  for (let i = 0; i < 50; i += 1) {
    if (pattern.test(html())) return html();
    await tick();
  }
  throw new assert.AssertionError({ message: `等待查证回显超时：${pattern}`, actual: html() });
}

// 播种后：旧四条带历史领取（办理中），新八条无历史入口。
const ledger0 = store.readLedger();
assert.equal(ledger0.receipts.length, 2);
const legacy = ledger0.receipts.find(r => !r.format);
const detail = ledger0.receipts.find(r => r.format === 'digest-receipt-v2');
const historyClaim = ledger0.claims.find(c => c.purpose === store.CLAIM_PURPOSE.HISTORY);
assert.equal(historyClaim.status, store.CLAIM_STATUS.CLAIMED);
// 八条回执的“领取历史查证”按钮应禁用。
const detailHistoryButton = nodes['#digest-tables'].findAction('claim-history', detail.id);
assert.ok(detailHistoryButton?.disabled, '完整复核回执不能领取历史查证');
// 旧四条在补件核准前“凭补件另领发布”按钮应禁用。
const legacyReleaseButton = nodes['#digest-tables'].findAction('claim-release', legacy.id);
assert.ok(legacyReleaseButton?.disabled, '补件核准前不能另领发布');
check('工作台按范围渲染操作入口（八条禁历史、无补件禁另领发布）');

// 提交并核准补件。
nodes['#supplement-receipt'].value = legacy.id;
nodes['#supplement-reviewer'].value = '复核员乙';
nodes['#supplement-label'].value = '首版构建登记存档';
nodes['#supplement-uri'].value = 'https://example.org/archive';
nodes['#digest-supplement-form'].dispatch('submit', {
  preventDefault() {},
  target: { reset() {} },
});
let supplement = store.readLedger().supplements.find(s => s.receiptId === legacy.id);
assert.equal(supplement.status, store.SUPPLEMENT_STATUS.SUBMITTED);
nodes['#digest-tables'].clickAction('approve', supplement.id);
supplement = store.findSupplement(supplement.id);
assert.equal(supplement.status, store.SUPPLEMENT_STATUS.APPROVED);
assert.match(nodes['#digest-status'].textContent, /重新进入历史待办/);
assert.equal(store.findClaim(historyClaim.id).status, store.CLAIM_STATUS.CLAIMED, '原历史领取仍未交付');
check('补件经页面按钮核准，旧件重回历史待办且原领取保持办理中');

// 路径一：原领取确认转交发布 → 发布待办办结。
nodes['#digest-tables'].clickAction('transfer', historyClaim.id);
assert.equal(store.findClaim(historyClaim.id).status, store.CLAIM_STATUS.TRANSFERRED);
const releaseClaim = store.readLedger().claims.find(
  c => c.purpose === store.CLAIM_PURPOSE.RELEASE && c.inheritedFromClaimId === historyClaim.id,
);
assert.ok(releaseClaim);
nodes['#digest-tables'].clickAction('deliver-release', releaseClaim.id);
assert.equal(store.findClaim(releaseClaim.id).status, store.CLAIM_STATUS.DELIVERED);
// 已结束的领取不再渲染操作按钮。
assert.equal(nodes['#digest-tables'].findAction('transfer', historyClaim.id), undefined);
check('页面事件委托完成转交发布并办结，结束的领取不再出操作按钮');

// 查证：旧四条回显摘要一致、记录条数 4（分段名与第二段隔离由数据层测试覆盖）。
nodes['#digest-tables'].clickAction('verify', legacy.id);
const firstHtml = await waitForVerify(/摘要一致，回执可查证/);
assert.match(firstHtml, /记录条数：4/);
// 八条查证显示记录条数 8。
nodes['#digest-tables'].clickAction('verify', detail.id);
await waitForVerify(/记录条数：8/);
check('查证回显：旧四条只装载第一段，完整复核才传第二段材料');

// 从补件查回四条旧回执（回显标题为静态文本，回执关联由数据层测试覆盖）。
nodes['#digest-tables'].clickAction('trace', supplement.id);
assert.match(
  nodes['#digest-verify-result'].children.map(node => node.ownInnerHTML ?? node._innerHTML ?? '').join('\n'),
  /已从本次补证查回当初的四条旧回执/,
);
assert.equal(store.traceSupplementToLegacy(supplement.id).legacyReceipt.id, legacy.id);
check('页面可从本次补证查回当初的四条旧回执');

// 新格式签发表单走真实 submit 监听。
globalThis.URL.createObjectURL = () => 'blob:fake';
globalThis.URL.revokeObjectURL = () => {};
globalThis.Blob = class {
  constructor(parts, opts) {
    this.parts = parts;
    this.opts = opts;
  }
};
nodes['#digest-run'].value = 'run-i-1';
nodes['#digest-budget'].value = '24000';
nodes['#digest-release'].value = 'REL-2025';
nodes['#digest-issue-form'].dispatch('submit', { preventDefault() {} });
for (let i = 0; i < 50 && !store.readLedger().receipts.some(r => r.releaseId === 'REL-2025'); i += 1) {
  await tick();
}
const issued = store.readLedger().receipts.find(r => r.releaseId === 'REL-2025');
assert.ok(issued);
assert.equal(issued.format, 'digest-receipt-v2');
assert.equal(issued.scope, 'first');
assert.equal(issued.recordCount, 4);
assert.equal(issued.digest.algorithm, 'SHA-256');
assert.deepEqual(issued.segments, ['register-first.json']);
check('页面表单按新格式签发含签发版本与登记范围的回执');

// 重置按钮。
nodes['#digest-reset'].listeners.click[0]();
assert.equal(localStorage.getItem('bundle-audit-desk:digest-ledger'), null);
check('清除台账按钮可用，刷新后可重新播种示例');

console.log(`\n工作台冒烟测试 ${passed} 项全部通过`);
