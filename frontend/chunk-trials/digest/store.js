// 校验制品摘要的本地台账：回执、历史领取、出处补件与发布批次。
// 全部持久化在 localStorage，刷新或重开浏览器都还在。
import {
  LEGACY_FORMAT,
  RECEIPT_FORMAT,
  SCOPE_FIRST,
  SCOPE_FULL,
  SCOPE_LABELS,
  digestOfRows,
  loadScopeRows,
  scopeOfVariant,
} from './checksum.js';

const RECEIPTS_KEY = 'bundle-audit-desk:chunk-trial-receipts';
const DIGEST_LEDGER_KEY = 'bundle-audit-desk:digest-ledger';
const SEEDED_KEY = 'bundle-audit-desk:digest-ledger-seeded';

export const CLAIM_STATUS = {
  CLAIMED: 'claimed', // 已受理，因历史出处不足尚未交付
  DELIVERED: 'delivered', // 已按四条原证据办结历史查证
  TRANSFERRED: 'transferred', // 已确认转交给发布复核
};

export const CLAIM_PURPOSE = {
  HISTORY: 'history', // 历史查证
  RELEASE: 'release', // 发布复核
};

export const SUPPLEMENT_STATUS = {
  SUBMITTED: 'submitted', // 已提交，待核准
  APPROVED: 'approved', // 已核准
  REJECTED: 'rejected',
};

function readJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function readReceipts() {
  const records = readJson(RECEIPTS_KEY, []);
  return Array.isArray(records) ? records : [];
}

export function readLedger() {
  const ledger = readJson(DIGEST_LEDGER_KEY, null);
  if (ledger && typeof ledger === 'object') {
    return {
      receipts: ledger.receipts ?? [],
      claims: ledger.claims ?? [],
      supplements: ledger.supplements ?? [],
    };
  }
  return { receipts: [], claims: [], supplements: [] };
}

function writeLedger(ledger) {
  writeJson(DIGEST_LEDGER_KEY, ledger);
}

export function findReceipt(id) {
  const receipt = readLedger().receipts.find(item => item.id === id) ?? null;
  // 旧回执归一化后再返回，保证 scope/segments 等字段齐全。
  return receipt ? normalizeLegacyReceipt(receipt) : null;
}

export function findClaim(id) {
  return readLedger().claims.find(item => item.id === id) ?? null;
}

export function findSupplement(id) {
  return readLedger().supplements.find(item => item.id === id) ?? null;
}

// 把一份运行结果整理成 v2 回执：明确记录签发版本与登记范围，而不是只靠页面文字说明。
export async function buildV2Receipt({ run, budgetBytes, releaseId }) {
  const scope = scopeOfVariant(run.variant);
  const { rows, segments } = await loadScopeRows(scope);
  const { hash, recordCount, inputBytes } = await digestOfRows(rows);
  return {
    id: crypto.randomUUID(),
    format: RECEIPT_FORMAT,
    issuedAt: new Date().toISOString(),
    releaseId,
    runId: run.id,
    recipe: run.recipe,
    variant: run.variant,
    scope,
    scopeLabel: SCOPE_LABELS[scope],
    segments: [...segments],
    recordCount,
    digest: {
      algorithm: 'SHA-256',
      value: hash,
      inputBytes,
    },
    transferBytes: run.transferBytes,
    budgetBytes,
    verdict: run.transferBytes <= budgetBytes ? '通过' : '超限',
    result: run.rows,
  };
}

export function saveReceipt(receipt) {
  const ledger = readLedger();
  ledger.receipts = [...ledger.receipts, receipt];
  writeLedger(ledger);
  // 旧 key 继续保留，历史下载列表不受迁移影响。
  writeJson(RECEIPTS_KEY, [...readReceipts(), receipt]);
  return receipt;
}

// 旧回执没有 format/scope 字段，按 legacy-v1 归一化，原下载仍可继续查证。
export function normalizeLegacyReceipt(receipt) {
  if (receipt.format) return receipt;
  const scope = receipt.variant === 'detail' ? SCOPE_FULL : SCOPE_FIRST;
  return {
    ...receipt,
    format: LEGACY_FORMAT,
    scope,
    scopeLabel: SCOPE_LABELS[scope],
    segments: scope === SCOPE_FIRST
      ? ['register-first.json']
      : ['register-first.json', 'register-second.json'],
    recordCount: scope === SCOPE_FIRST ? 4 : 8,
  };
}

export function listAllReceipts() {
  const ledgerIds = new Set(readLedger().receipts.map(item => item.id));
  const legacyKey = readReceipts()
    .filter(item => !ledgerIds.has(item.id))
    .map(normalizeLegacyReceipt);
  // 台账内的迁移前旧回执同样归一化，保证列表每行都带 scope。
  return [...readLedger().receipts.map(normalizeLegacyReceipt), ...legacyKey];
}

// ── 历史领取与出处补件的动作流转 ─────────────────────────────────────────────

function mutateLedger(mutator) {
  const ledger = readLedger();
  mutator(ledger);
  writeLedger(ledger);
  return ledger;
}

export function createClaim({ receiptId, reviewer, purpose }) {
  const receipt = findReceipt(receiptId) ?? listAllReceipts().find(item => item.id === receiptId);
  if (!receipt) throw new Error('找不到原回执');
  const claim = {
    id: crypto.randomUUID(),
    receiptId,
    releaseId: receipt.releaseId ?? null,
    reviewer,
    purpose,
    status: CLAIM_STATUS.CLAIMED,
    claimedAt: new Date().toISOString(),
    note: purpose === CLAIM_PURPOSE.HISTORY ? '已受理，因历史出处不足尚未交付' : '',
  };
  mutateLedger(ledger => {
    ledger.claims = [...ledger.claims, claim];
  });
  return claim;
}

// 从对外发布入口为旧件提交真实出处补件。补件只绑定具体回执 id，
// 即使摘要值与其他旧件相同也不能借用。
export function submitSupplement({ receiptId, reviewer, sourceLabel, sourceUri, scope }) {
  const receipt = findReceipt(receiptId) ?? listAllReceipts().find(item => item.id === receiptId);
  if (!receipt) throw new Error('找不到原回执');
  const supplement = {
    id: crypto.randomUUID(),
    receiptId,
    reviewer,
    sourceLabel,
    sourceUri,
    scope,
    status: SUPPLEMENT_STATUS.SUBMITTED,
    submittedAt: new Date().toISOString(),
    reviewedAt: null,
    decisionNote: '',
  };
  mutateLedger(ledger => {
    ledger.supplements = [...ledger.supplements, supplement];
  });
  return supplement;
}

export function approveSupplement(supplementId, note = '') {
  mutateLedger(ledger => {
    const target = ledger.supplements.find(item => item.id === supplementId);
    if (!target) throw new Error('找不到补件');
    target.status = SUPPLEMENT_STATUS.APPROVED;
    target.reviewedAt = new Date().toISOString();
    target.decisionNote = note;
  });
  return findSupplement(supplementId);
}

export function rejectSupplement(supplementId, note = '') {
  mutateLedger(ledger => {
    const target = ledger.supplements.find(item => item.id === supplementId);
    if (!target) throw new Error('找不到补件');
    target.status = SUPPLEMENT_STATUS.REJECTED;
    target.reviewedAt = new Date().toISOString();
    target.decisionNote = note;
  });
  return findSupplement(supplementId);
}

// 路径一：接手人在原历史领取上确认转交发布复核，沿用已核准补件办理原范围。
export function transferClaim(claimId) {
  const claim = findClaim(claimId);
  if (!claim) throw new Error('找不到领取记录');
  if (claim.purpose !== CLAIM_PURPOSE.HISTORY) throw new Error('只有历史查证领取可以转交');
  if (claim.status !== CLAIM_STATUS.CLAIMED) throw new Error('该领取已结束，不能再转交');
  const approved = readLedger().supplements.some(item =>
    item.receiptId === claim.receiptId && item.status === SUPPLEMENT_STATUS.APPROVED);
  if (!approved) throw new Error('补件尚未核准，不能转交');
  mutateLedger(ledger => {
    const target = ledger.claims.find(item => item.id === claimId);
    target.status = CLAIM_STATUS.TRANSFERRED;
    target.note = '已确认转交给发布复核，沿用已核准补件办理原范围';
    target.finishedAt = new Date().toISOString();
    // 转交后进入发布复核待办。
    ledger.claims = [...ledger.claims, {
      id: crypto.randomUUID(),
      receiptId: target.receiptId,
      releaseId: target.releaseId,
      reviewer: target.reviewer,
      purpose: CLAIM_PURPOSE.RELEASE,
      status: CLAIM_STATUS.CLAIMED,
      claimedAt: new Date().toISOString(),
      inheritedFromClaimId: target.id,
      note: '由历史领取转交，沿用已核准补件',
    }];
  });
  return findClaim(claimId);
}

// 路径二：先按四条原证据办结历史查证。历史查证仍只证明原四条，
// 不写入第二段内容，发布用途须由接手人凭补件另领。
export function deliverHistoryClaim(claimId) {
  const claim = findClaim(claimId);
  if (!claim) throw new Error('找不到领取记录');
  if (claim.purpose !== CLAIM_PURPOSE.HISTORY) throw new Error('该领取不是历史查证');
  if (claim.status !== CLAIM_STATUS.CLAIMED) throw new Error('该领取已结束');
  const receipt = findReceipt(claim.receiptId)
    ?? listAllReceipts().find(item => item.id === claim.receiptId);
  if (receipt && receipt.scope !== SCOPE_FIRST) {
    throw new Error('历史查证只办理交互首开四条回执');
  }
  mutateLedger(ledger => {
    const target = ledger.claims.find(item => item.id === claimId);
    target.status = CLAIM_STATUS.DELIVERED;
    target.note = '已按四条原证据办结历史查证，仅证明原四条';
    target.finishedAt = new Date().toISOString();
  });
  return findClaim(claimId);
}

// 路径二配套：历史办结后，接手人凭已核准补件另领发布复核。
export function claimReleaseWithSupplement(receiptId, reviewer) {
  const approved = readLedger().supplements.some(item =>
    item.receiptId === receiptId && item.status === SUPPLEMENT_STATUS.APPROVED);
  if (!approved) throw new Error('没有已核准的出处补件，不能另领发布');
  return createClaim({ receiptId, reviewer, purpose: CLAIM_PURPOSE.RELEASE });
}

// 发布复核领取办结。
export function deliverReleaseClaim(claimId) {
  const claim = findClaim(claimId);
  if (!claim) throw new Error('找不到领取记录');
  if (claim.purpose !== CLAIM_PURPOSE.RELEASE) throw new Error('该领取不是发布复核');
  if (claim.status !== CLAIM_STATUS.CLAIMED) throw new Error('该领取已结束');
  mutateLedger(ledger => {
    const target = ledger.claims.find(item => item.id === claimId);
    target.status = CLAIM_STATUS.DELIVERED;
    target.note = '发布复核已办结，范围以已核准补件为准';
    target.finishedAt = new Date().toISOString();
  });
  return findClaim(claimId);
}

// ── 查证：按回执自身登记范围重新取数并比对摘要 ───────────────────────────────

// 只查旧交互首开回执时只装载第一段；要真正核对第二段才传第二段材料。
export async function verifyReceipt(receiptId) {
  const receipt = findReceipt(receiptId)
    ?? listAllReceipts().find(item => item.id === receiptId);
  if (!receipt) throw new Error('找不到原回执');
  const { rows, segments } = await loadScopeRows(receipt.scope);
  const { hash, recordCount, inputBytes } = await digestOfRows(rows);
  const matches = hash === receipt.digest?.value
    || hash === (receipt.result?.length ? receipt.result[receipt.result.length - 1] : null);
  return {
    receiptId: receipt.id,
    format: receipt.format,
    scope: receipt.scope,
    scopeLabel: receipt.scopeLabel,
    loadedSegments: segments,
    recordCount,
    inputBytes,
    expectedHash: receipt.digest?.value ?? receipt.result?.at(-1),
    actualHash: hash,
    matches,
  };
}

// 从本次补证查回当初的四条旧回执。
export function traceSupplementToLegacy(supplementId) {
  const supplement = findSupplement(supplementId);
  if (!supplement) throw new Error('找不到补件');
  const receipt = listAllReceipts().find(item => item.id === supplement.receiptId);
  if (!receipt) throw new Error('补件关联的原回执缺失');
  return {
    supplement,
    legacyReceipt: normalizeLegacyReceipt(receipt),
  };
}

// ── 示例场景播种：同一发布保留旧四条与新八条两次核准 ─────────────────────────

export async function seedDemoLedger({ runs, budgetBytes = 24000 }) {
  if (localStorage.getItem(SEEDED_KEY)) return readLedger();
  const releaseId = 'REL-2024-首版';
  const interactiveRun = runs.find(run => run.recipe === 'digest' && run.variant === 'interactive');
  const detailRun = runs.find(run => run.recipe === 'digest' && run.variant === 'detail');
  // 还没有摘要试测运行时不播种，待用户先跑试测后再进入工作台即可生成示例。
  if (!interactiveRun && !detailRun) return readLedger();

  const ledger = { receipts: [], claims: [], supplements: [] };

  // 旧四条：按迁移前的 legacy-v1 结构签发，模拟“原来已签发的下载”。
  if (interactiveRun) {
    const { rows } = await loadScopeRows(SCOPE_FIRST);
    const { hash, recordCount, inputBytes } = await digestOfRows(rows);
    const legacyId = crypto.randomUUID();
    ledger.receipts.push({
      id: legacyId,
      // 故意不带 format 字段，模拟迁移前已落盘的旧回执。
      runId: interactiveRun.id,
      recipe: 'digest',
      variant: 'interactive',
      transferBytes: interactiveRun.transferBytes,
      budgetBytes,
      verdict: interactiveRun.transferBytes <= budgetBytes ? '通过' : '超限',
      result: [`${recordCount} 条记录 · ${inputBytes} B`, hash],
      releaseId,
      seeded: true,
    });
    // 复核员甲：从历史查证领取旧四条的签发复核，已受理但因历史出处不足未交付。
    ledger.claims.push({
      id: crypto.randomUUID(),
      receiptId: legacyId,
      releaseId,
      reviewer: '复核员甲（历史查证）',
      purpose: CLAIM_PURPOSE.HISTORY,
      status: CLAIM_STATUS.CLAIMED,
      claimedAt: new Date().toISOString(),
      note: '已受理，因历史出处不足尚未交付',
    });
  }

  // 新八条：同一发布的完整复核，按 v2 格式签发。
  if (detailRun) {
    const receipt = await buildV2Receipt({ run: detailRun, budgetBytes, releaseId });
    receipt.seeded = true;
    ledger.receipts.push(receipt);
  }

  writeLedger(ledger);
  // 旧 key 同步一份旧回执，保证“原来已签发的下载可继续查证”。
  writeJson(RECEIPTS_KEY, [...readReceipts(), ...ledger.receipts]);
  localStorage.setItem(SEEDED_KEY, new Date().toISOString());
  return readLedger();
}

export function resetDigestLedger() {
  localStorage.removeItem(DIGEST_LEDGER_KEY);
  localStorage.removeItem(SEEDED_KEY);
}
