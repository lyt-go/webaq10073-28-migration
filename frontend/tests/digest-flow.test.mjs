// 校验制品摘要回执迁移的端到端业务规则测试（无浏览器环境下用 localStorage 垫片驱动）。
// 运行：node --no-warnings --loader ./tests/json-loader.mjs ./tests/digest-flow.test.mjs
import assert from 'node:assert/strict';

// ── 浏览器 API 垫片 ──────────────────────────────────────────────────────────
const memory = new Map();
globalThis.localStorage = {
  getItem: key => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: key => memory.delete(key),
  clear: () => memory.clear(),
};
// Node 22 自带全局 crypto（randomUUID / subtle），无需垫片。

const {
  LEGACY_FORMAT,
  RECEIPT_FORMAT,
  SCOPE_FIRST,
  SCOPE_FULL,
  digestOfRows,
  loadScopeRows,
  checksumRows,
} = await import('../chunk-trials/digest/checksum.js');

const store = await import('../chunk-trials/digest/store.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const runs = [
  { id: 'run-interactive', recipe: 'digest', variant: 'interactive', transferBytes: 12000, rows: [] },
  { id: 'run-detail', recipe: 'digest', variant: 'detail', transferBytes: 30000, rows: [] },
];

// ── 1. 播种：同发布旧四条 + 新八条两次核准 ───────────────────────────────────
console.log('1. 播种与同发布双核准');
const seeded = await store.seedDemoLedger({ runs, budgetBytes: 24000 });
assert.equal(seeded.receipts.length, 2);
const legacy = seeded.receipts.find(r => r.variant === 'interactive');
const v2 = seeded.receipts.find(r => r.format === RECEIPT_FORMAT);
assert.ok(legacy, '应有旧四条回执');
assert.ok(!legacy.format, '旧回执保持迁移前结构（无 format 字段）');
assert.equal(legacy.releaseId, v2.releaseId, '两条回执归属同一发布');
check('同一发布保留旧四条与新八条两次核准', () => {});
check('旧回执不带 format 字段，模拟迁移前已落盘下载', () => {});

// 旧 key 里也有旧回执，历史下载可继续查证
const legacyKeyRecords = JSON.parse(localStorage.getItem('bundle-audit-desk:chunk-trial-receipts'));
assert.ok(legacyKeyRecords.some(r => r.id === legacy.id));

// ── 2. 归一化与摘要算法一致 ──────────────────────────────────────────────────
console.log('2. 旧回执归一化与摘要兼容');
const normalized = store.normalizeLegacyReceipt(legacy);
assert.equal(normalized.format, LEGACY_FORMAT);
assert.equal(normalized.scope, SCOPE_FIRST);
assert.deepEqual(normalized.segments, ['register-first.json']);
const { rows: fourRows } = await loadScopeRows(SCOPE_FIRST);
assert.equal(fourRows.length, 4);
const fourDigest = await digestOfRows(fourRows);
assert.equal(fourDigest.recordCount, 4);
assert.equal(normalized.result.at(-1), fourDigest.hash, '旧回执摘要与当前算法重算一致');
const legacyTwoLines = await checksumRows(fourRows);
assert.deepEqual(legacyTwoLines, legacy.result, '历史 checksumRows 输出格式保持不变');
check('原来已签发的下载可继续查证（摘要可按当前算法复核）', () => {});

const { rows: eightRows, segments } = await loadScopeRows(SCOPE_FULL);
assert.equal(eightRows.length, 8);
assert.deepEqual(segments, ['register-first.json', 'register-second.json']);

// ── 3. 历史领取：已受理未交付 ────────────────────────────────────────────────
console.log('3. 历史领取初始状态');
const historyClaim = seeded.claims.find(c => c.purpose === store.CLAIM_PURPOSE.HISTORY);
assert.equal(historyClaim.status, store.CLAIM_STATUS.CLAIMED);
assert.match(historyClaim.note, /历史出处不足/);
check('复核员甲的历史领取已受理、因出处不足尚未交付', () => {});

// ── 4. 只查旧交互首开：不请求第二段分包 ──────────────────────────────────────
console.log('4. 查证装载范围');
const verificationFirst = await store.verifyReceipt(legacy.id);
assert.equal(verificationFirst.matches, true);
assert.deepEqual(verificationFirst.loadedSegments, ['register-first.json']);
assert.equal(verificationFirst.recordCount, 4);
check('只查旧交互首开回执时只装载第一段，不请求第二段登记分包', () => {});

const verificationFull = await store.verifyReceipt(v2.id);
assert.equal(verificationFull.matches, true);
assert.deepEqual(verificationFull.loadedSegments, ['register-first.json', 'register-second.json']);
assert.equal(verificationFull.recordCount, 8);
check('真正核对第二段时才传对应材料（完整复核装载两段）', () => {});

// ── 5. 第二位复核员从对外发布入口提交真实出处补件并核准 ──────────────────────
console.log('5. 出处补件');
const supplement = store.submitSupplement({
  receiptId: legacy.id,
  reviewer: '复核员乙（对外发布入口）',
  sourceLabel: '首版构建登记存档',
  sourceUri: 'https://example.org/archive/rel-2024',
  scope: SCOPE_FIRST,
});
assert.equal(supplement.status, store.SUPPLEMENT_STATUS.SUBMITTED);
assert.throws(
  () => store.transferClaim(historyClaim.id),
  /补件尚未核准/,
  '补件核准前不能转交',
);
store.approveSupplement(supplement.id);
assert.equal(store.findSupplement(supplement.id).status, store.SUPPLEMENT_STATUS.APPROVED);
check('补件核准后旧件重新进入历史待办，原历史领取仍未交付', () => {
  const claimStill = store.findClaim(historyClaim.id);
  assert.equal(claimStill.status, store.CLAIM_STATUS.CLAIMED);
});

// ── 6. 从本次补证查回当初四条旧回执 ──────────────────────────────────────────
console.log('6. 补证回溯');
const traced = store.traceSupplementToLegacy(supplement.id);
assert.equal(traced.legacyReceipt.id, legacy.id);
assert.equal(traced.legacyReceipt.scope, SCOPE_FIRST);
assert.equal(traced.legacyReceipt.result.at(-1), fourDigest.hash);
check('能从本次补证查回当初的四条旧回执', () => {});

// ── 7. 路径一：原领取上确认转交发布，沿用已核准补件办原范围 ──────────────────
console.log('7. 路径一：转交发布复核');
store.transferClaim(historyClaim.id);
assert.equal(store.findClaim(historyClaim.id).status, store.CLAIM_STATUS.TRANSFERRED);
const releaseFromTransfer = store.readLedger().claims.find(
  c => c.purpose === store.CLAIM_PURPOSE.RELEASE && c.inheritedFromClaimId === historyClaim.id,
);
assert.ok(releaseFromTransfer, '转交后生成发布复核待办');
assert.equal(releaseFromTransfer.status, store.CLAIM_STATUS.CLAIMED);
assert.throws(() => store.transferClaim(historyClaim.id), /已结束/, '已转交领取不能重复操作');
store.deliverReleaseClaim(releaseFromTransfer.id);
assert.equal(store.findClaim(releaseFromTransfer.id).status, store.CLAIM_STATUS.DELIVERED);
check('接手人在原领取确认转交，沿用已核准补件办理原范围并可办结', () => {});

// ── 8. 路径二：先办结历史，再凭补件另领发布（用一份新的播种台账）────────────
console.log('8. 路径二：历史办结 + 凭补件另领发布');
store.resetDigestLedger();
memory.delete('bundle-audit-desk:chunk-trial-receipts');
const seeded2 = await store.seedDemoLedger({ runs, budgetBytes: 24000 });
const legacy2 = seeded2.receipts.find(r => !r.format);
const historyClaim2 = seeded2.claims.find(c => c.purpose === store.CLAIM_PURPOSE.HISTORY);
const supplement2 = store.submitSupplement({
  receiptId: legacy2.id,
  reviewer: '复核员乙',
  sourceLabel: '存档出处',
  sourceUri: 'https://example.org/archive/x',
  scope: SCOPE_FIRST,
});
store.approveSupplement(supplement2.id);
store.deliverHistoryClaim(historyClaim2.id);
assert.equal(store.findClaim(historyClaim2.id).status, store.CLAIM_STATUS.DELIVERED);
assert.throws(() => store.deliverHistoryClaim(historyClaim2.id), /已结束/);
check('历史查证按四条原证据办结，仅证明原四条', () => {});

// 八条回执不能走历史办结
assert.throws(
  () => store.deliverHistoryClaim(historyClaim2.id),
  /已结束/,
);
const releaseClaim2 = store.claimReleaseWithSupplement(legacy2.id, '接手复核员');
assert.equal(releaseClaim2.purpose, store.CLAIM_PURPOSE.RELEASE);
assert.throws(
  () => store.claimReleaseWithSupplement('nonexistent-id', 'x'),
  /没有已核准的出处补件/,
);
store.deliverReleaseClaim(releaseClaim2.id);
check('接手人凭已核准补件另领发布复核并办结', () => {});

// ── 9. 历史查证只证明原四条：八条内容不能补作历史 ───────────────────────────
console.log('9. 范围隔离');
const detailReceipt = seeded2.receipts.find(r => r.format === RECEIPT_FORMAT);
assert.equal(detailReceipt.scope, SCOPE_FULL);
const historyOnDetail = store.createClaim({
  receiptId: detailReceipt.id,
  reviewer: 'x',
  purpose: store.CLAIM_PURPOSE.HISTORY,
});
assert.throws(
  () => store.deliverHistoryClaim(historyOnDetail.id),
  /历史查证只办理交互首开四条回执/,
);
check('不能用当前版本的八条内容补作历史查证', () => {});

// ── 10. 补件不能借给摘要值相同的其他旧件 ────────────────────────────────────
console.log('10. 补件与回执一对一绑定');
// 再造一笔摘要相同的旧件（同第一段数据，不同回执 id）
const otherLegacy = {
  id: crypto.randomUUID(),
  runId: 'run-other',
  recipe: 'digest',
  variant: 'interactive',
  transferBytes: 12000,
  budgetBytes: 24000,
  verdict: '通过',
  result: legacy2.result, // 摘要值完全相同
  releaseId: 'REL-其他发布',
};
const ledger = store.readLedger();
localStorage.setItem('bundle-audit-desk:digest-ledger', JSON.stringify({
  ...ledger,
  receipts: [...ledger.receipts, otherLegacy],
}));
const otherNormalized = store.normalizeLegacyReceipt(otherLegacy);
assert.equal(
  otherNormalized.result.at(-1),
  store.normalizeLegacyReceipt(legacy2).result.at(-1),
  '两笔旧件摘要值相同',
);
assert.throws(
  () => store.claimReleaseWithSupplement(otherLegacy.id, 'x'),
  /没有已核准的出处补件/,
  '摘要相同也不能借用别人的补件',
);
// 给另一笔提交独立补件，不影响原回执的绑定
const otherSupplement = store.submitSupplement({
  receiptId: otherLegacy.id,
  reviewer: '乙',
  sourceLabel: '另一份出处',
  sourceUri: 'https://x.test',
  scope: SCOPE_FIRST,
});
assert.equal(store.findSupplement(otherSupplement.id).receiptId, otherLegacy.id);
assert.equal(
  store.readLedger().supplements.filter(s => s.receiptId === legacy2.id && s.status === store.SUPPLEMENT_STATUS.APPROVED).length,
  1,
  '原回执的已核准补件仍只绑定原回执',
);
check('补件按回执 id 绑定，摘要值相同的其他旧件不能借用出处', () => {});

// ── 11. 签发列表去向汇总可查 ─────────────────────────────────────────────────
console.log('11. 签发列表去向与原回执关联');
const all = store.listAllReceipts();
assert.ok(all.some(r => r.id === legacy2.id));
assert.ok(all.some(r => r.id === otherLegacy.id));
const claimsForLegacy2 = store.readLedger().claims.filter(c => c.receiptId === legacy2.id);
assert.ok(claimsForLegacy2.some(c => c.purpose === store.CLAIM_PURPOSE.HISTORY
  && c.status === store.CLAIM_STATUS.DELIVERED));
assert.ok(claimsForLegacy2.some(c => c.purpose === store.CLAIM_PURPOSE.RELEASE
  && c.status === store.CLAIM_STATUS.DELIVERED));
for (const claim of claimsForLegacy2) {
  assert.ok(store.listAllReceipts().some(r => r.id === claim.receiptId), '每个领取都能关联到原回执');
}
check('签发列表可查每笔仍办历史/已转交或另领发布，且关联原回执', () => {});

// ── 12. 新签发 v2 回执字段完整 ───────────────────────────────────────────────
console.log('12. 新格式回执内容');
const newReceipt = await store.buildV2Receipt({
  run: { id: 'run-detail', recipe: 'digest', variant: 'detail', transferBytes: 9000, rows: [] },
  budgetBytes: 24000,
  releaseId: 'REL-2025',
});
assert.equal(newReceipt.format, RECEIPT_FORMAT);
assert.equal(newReceipt.scope, SCOPE_FULL);
assert.equal(newReceipt.recordCount, 8);
assert.equal(newReceipt.digest.algorithm, 'SHA-256');
assert.ok(newReceipt.issuedAt && newReceipt.releaseId && Array.isArray(newReceipt.segments));
const interactiveReceipt = await store.buildV2Receipt({
  run: { id: 'run-i', recipe: 'digest', variant: 'interactive', transferBytes: 100, rows: [] },
  budgetBytes: 24000,
  releaseId: 'REL-2025',
});
assert.equal(interactiveReceipt.scope, SCOPE_FIRST);
assert.equal(interactiveReceipt.recordCount, 4);
check('新回执明确说明签发版本与登记范围（含分包、条数、摘要、发布批次）', () => {});

console.log(`\n全部 ${passed} 项检查通过`);
