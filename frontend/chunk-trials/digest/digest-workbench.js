// 校验制品摘要回执迁移工作台的交互控制。
import {
  CLAIM_PURPOSE,
  CLAIM_STATUS,
  SUPPLEMENT_STATUS,
  approveSupplement,
  buildV2Receipt,
  claimReleaseWithSupplement,
  createClaim,
  deliverHistoryClaim,
  deliverReleaseClaim,
  findClaim,
  findReceipt,
  findSupplement,
  listAllReceipts,
  readLedger,
  rejectSupplement,
  resetDigestLedger,
  saveReceipt,
  seedDemoLedger,
  submitSupplement,
  transferClaim,
  traceSupplementToLegacy,
  verifyReceipt,
} from './store.js';
import { SCOPE_FIRST, SCOPE_LABELS } from './checksum.js';

const TRIALS_KEY = 'bundle-audit-desk:chunk-trials';

function readRuns() {
  try {
    const records = JSON.parse(localStorage.getItem(TRIALS_KEY) ?? '[]');
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

function $(selector) {
  return document.querySelector(selector);
}

function setStatus(message, isError = false) {
  const node = $('#digest-status');
  node.textContent = message;
  node.classList.toggle('error', isError);
}

function esc(value) {
  const span = document.createElement('span');
  span.textContent = String(value ?? '');
  return span.innerHTML;
}

function formatTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}

const CLAIM_STATUS_TEXT = {
  [CLAIM_STATUS.CLAIMED]: '办理中',
  [CLAIM_STATUS.DELIVERED]: '已办结',
  [CLAIM_STATUS.TRANSFERRED]: '已转交发布',
};

const PURPOSE_TEXT = {
  [CLAIM_PURPOSE.HISTORY]: '历史查证',
  [CLAIM_PURPOSE.RELEASE]: '发布复核',
};

const SUPPLEMENT_STATUS_TEXT = {
  [SUPPLEMENT_STATUS.SUBMITTED]: '待核准',
  [SUPPLEMENT_STATUS.APPROVED]: '已核准',
  [SUPPLEMENT_STATUS.REJECTED]: '已退回',
};

// ── 签发：新格式回执 ─────────────────────────────────────────────────────────

function refreshRunOptions() {
  const select = $('#digest-run');
  const digestRuns = readRuns().filter(run => run.recipe === 'digest');
  select.replaceChildren(...digestRuns.map(run => {
    const variant = run.variant === 'detail' ? '完整复核（八条）' : '交互首开（四条）';
    return new Option(`${variant} · ${run.transferBytes} B · ${run.id.slice(0, 8)}`, run.id);
  }));
}

async function issueReceipt(event) {
  event.preventDefault();
  const run = readRuns().find(item => item.id === $('#digest-run').value);
  if (!run) {
    setStatus('请先在上方运行一次校验制品摘要试测', true);
    return;
  }
  const budgetBytes = Number($('#digest-budget').value);
  const releaseId = $('#digest-release').value.trim() || 'REL-未归批';
  try {
    const receipt = await buildV2Receipt({ run, budgetBytes, releaseId });
    saveReceipt(receipt);
    setStatus(`已按 ${receipt.format} 签发，登记范围：${receipt.scopeLabel}，摘要 ${receipt.digest.value.slice(0, 12)}…`);
    renderAll();
    downloadReceipt(receipt);
  } catch (error) {
    setStatus(error.message, true);
  }
}

function downloadReceipt(receipt) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], {
    type: 'application/json',
  }));
  link.download = `digest-receipt-${receipt.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ── 签发列表：可查每笔仍办历史 / 已转交或另领发布，以及关联的原回执 ─────────

function renderReceiptList() {
  const body = $('#digest-receipt-rows');
  const { claims, supplements } = readLedger();
  const rows = listAllReceipts().map(receipt => {
    const relatedClaims = claims.filter(claim => claim.receiptId === receipt.id);
    const historyClaim = relatedClaims.find(claim => claim.purpose === CLAIM_PURPOSE.HISTORY);
    const releaseClaim = relatedClaims.find(claim => claim.purpose === CLAIM_PURPOSE.RELEASE);
    const approvedSupplement = supplements.find(item =>
      item.receiptId === receipt.id && item.status === SUPPLEMENT_STATUS.APPROVED);

    let route;
    if (historyClaim?.status === CLAIM_STATUS.TRANSFERRED || releaseClaim) {
      route = '已转交/另领发布复核';
    } else if (historyClaim?.status === CLAIM_STATUS.DELIVERED) {
      route = '历史已办结（发布须另领）';
    } else if (historyClaim?.status === CLAIM_STATUS.CLAIMED) {
      route = '仍办历史查证';
    } else {
      route = '待领取';
    }

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(receipt.releaseId ?? '未归批')}</td>
      <td>${esc(receipt.format)}</td>
      <td>${esc(receipt.scopeLabel)}</td>
      <td><code>${esc((receipt.digest?.value ?? receipt.result?.at(-1) ?? '').slice(0, 16))}…</code></td>
      <td>${esc(route)}</td>
      <td>
        历史：${historyClaim ? esc(CLAIM_STATUS_TEXT[historyClaim.status]) : '无'}<br>
        发布：${releaseClaim ? esc(CLAIM_STATUS_TEXT[releaseClaim.status]) : '无'}<br>
        补件：${approvedSupplement ? '已核准' : '无已核准'}
      </td>
      <td class="actions">
        <button type="button" data-action="verify" data-id="${receipt.id}">查证</button>
        <button type="button" data-action="download" data-id="${receipt.id}">下载</button>
        <button type="button" data-action="claim-history" data-id="${receipt.id}"
          ${receipt.scope !== SCOPE_FIRST ? 'disabled' : ''}>领取历史查证</button>
        <button type="button" data-action="claim-release" data-id="${receipt.id}"
          ${approvedSupplement ? '' : 'disabled'}>凭补件另领发布</button>
      </td>`;
    return tr;
  });
  body.replaceChildren(...rows);
}

// ── 待办列表：历史领取与发布领取的两条路径 ───────────────────────────────────

function renderClaims() {
  const body = $('#digest-claim-rows');
  const { claims, supplements } = readLedger();
  const rows = claims.map(claim => {
    const receipt = listAllReceipts().find(item => item.id === claim.receiptId);
    const approvedSupplement = supplements.find(item =>
      item.receiptId === claim.receiptId && item.status === SUPPLEMENT_STATUS.APPROVED);
    const tr = document.createElement('tr');
    const canTransfer = claim.purpose === CLAIM_PURPOSE.HISTORY
      && claim.status === CLAIM_STATUS.CLAIMED && approvedSupplement;
    const canDeliverHistory = claim.purpose === CLAIM_PURPOSE.HISTORY
      && claim.status === CLAIM_STATUS.CLAIMED;
    const canDeliverRelease = claim.purpose === CLAIM_PURPOSE.RELEASE
      && claim.status === CLAIM_STATUS.CLAIMED;
    tr.innerHTML = `
      <td>${esc(claim.reviewer)}</td>
      <td>${esc(PURPOSE_TEXT[claim.purpose])}</td>
      <td>${esc(CLAIM_STATUS_TEXT[claim.status])}</td>
      <td>${esc(receipt?.scopeLabel ?? '原回执缺失')}</td>
      <td><code>${esc(claim.receiptId.slice(0, 8))}…</code></td>
      <td>${esc(claim.note ?? '')}</td>
      <td class="actions">
        ${canTransfer ? `<button type="button" data-action="transfer" data-id="${claim.id}">确认转交发布</button>` : ''}
        ${canDeliverHistory ? `<button type="button" data-action="deliver-history" data-id="${claim.id}">按四条原证据办结</button>` : ''}
        ${canDeliverRelease ? `<button type="button" data-action="deliver-release" data-id="${claim.id}">办结发布复核</button>` : ''}
      </td>`;
    return tr;
  });
  body.replaceChildren(...rows);
}

// ── 出处补件 ─────────────────────────────────────────────────────────────────

function renderSupplements() {
  const body = $('#digest-supplement-rows');
  const { supplements } = readLedger();
  const rows = supplements.map(supplement => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(supplement.reviewer)}</td>
      <td><code>${esc(supplement.receiptId.slice(0, 8))}…</code></td>
      <td>${esc(SCOPE_LABELS[supplement.scope] ?? supplement.scope)}</td>
      <td><a href="${esc(supplement.sourceUri)}" target="_blank" rel="noreferrer">${esc(supplement.sourceLabel)}</a></td>
      <td>${esc(SUPPLEMENT_STATUS_TEXT[supplement.status])}</td>
      <td class="actions">
        ${supplement.status === SUPPLEMENT_STATUS.SUBMITTED ? `
          <button type="button" data-action="approve" data-id="${supplement.id}">核准</button>
          <button type="button" data-action="reject" data-id="${supplement.id}">退回</button>` : ''}
        <button type="button" data-action="trace" data-id="${supplement.id}">查回四条旧回执</button>
      </td>`;
    return tr;
  });
  body.replaceChildren(...rows);
  refreshSupplementTargetOptions();
}

function refreshSupplementTargetOptions() {
  const select = $('#supplement-receipt');
  const current = select.value;
  const options = listAllReceipts()
    .filter(receipt => receipt.scope === SCOPE_FIRST)
    .map(receipt => new Option(
      `${receipt.releaseId ?? '未归批'} · ${receipt.format} · ${receipt.id.slice(0, 8)}…`,
      receipt.id));
  select.replaceChildren(...options);
  if (current) select.value = current;
}

function handleSupplementSubmit(event) {
  event.preventDefault();
  try {
    const supplement = submitSupplement({
      receiptId: $('#supplement-receipt').value,
      reviewer: $('#supplement-reviewer').value.trim() || '复核员乙（对外发布入口）',
      sourceLabel: $('#supplement-label').value.trim(),
      sourceUri: $('#supplement-uri').value.trim(),
      scope: SCOPE_FIRST,
    });
    setStatus(`补件 ${supplement.id.slice(0, 8)} 已提交，等待核准`);
    event.target.reset();
    renderAll();
  } catch (error) {
    setStatus(error.message, true);
  }
}

// ── 查证结果 ─────────────────────────────────────────────────────────────────

function renderVerification(node, result) {
  const box = document.createElement('div');
  box.className = `verification ${result.matches ? 'ok' : 'bad'}`;
  box.innerHTML = `
    <strong>${result.matches ? '摘要一致，回执可查证' : '摘要不一致'}</strong>
    <ul>
      <li>回执格式：${esc(result.format)}</li>
      <li>登记范围：${esc(result.scopeLabel)}</li>
      <li>本次实际装载分包：${esc(result.loadedSegments.join('、'))}（只在核对第二段时才传 register-second.json）</li>
      <li>记录条数：${result.recordCount}</li>
      <li>回执摘要：<code>${esc(result.expectedHash)}</code></li>
      <li>重算摘要：<code>${esc(result.actualHash)}</code></li>
    </ul>`;
  node.replaceChildren(box);
}

// ── 事件委托 ─────────────────────────────────────────────────────────────────

async function handleTableClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  try {
    if (action === 'verify') {
      const result = await verifyReceipt(id);
      renderVerification($('#digest-verify-result'), result);
      setStatus(`查证完成：装载 ${result.loadedSegments.length} 个分包，摘要${result.matches ? '一致' : '不一致'}`);
    } else if (action === 'download') {
      const receipt = findReceipt(id) ?? listAllReceipts().find(item => item.id === id);
      downloadReceipt(receipt);
      setStatus('已下载回执 JSON');
    } else if (action === 'claim-history') {
      const reviewer = $('#claim-reviewer').value.trim() || '接手复核员';
      createClaim({ receiptId: id, reviewer, purpose: CLAIM_PURPOSE.HISTORY });
      setStatus('已领取历史查证（仅证明原四条）');
      renderAll();
    } else if (action === 'claim-release') {
      const reviewer = $('#claim-reviewer').value.trim() || '接手复核员';
      claimReleaseWithSupplement(id, reviewer);
      setStatus('已凭已核准补件另领发布复核');
      renderAll();
    } else if (action === 'transfer') {
      transferClaim(id);
      const claim = findClaim(id);
      setStatus(`领取 ${id.slice(0, 8)} 已转交发布复核，沿用已核准补件办理原范围`);
      renderAll();
    } else if (action === 'deliver-history') {
      deliverHistoryClaim(id);
      setStatus('历史查证已按四条原证据办结；发布用途须凭补件另领');
      renderAll();
    } else if (action === 'deliver-release') {
      deliverReleaseClaim(id);
      setStatus('发布复核已办结');
      renderAll();
    } else if (action === 'approve') {
      approveSupplement(id);
      const supplement = findSupplement(id);
      setStatus(`补件已核准，旧件 ${supplement.receiptId.slice(0, 8)} 重新进入历史待办列表，原历史领取仍未交付`);
      renderAll();
    } else if (action === 'reject') {
      rejectSupplement(id);
      setStatus('补件已退回');
      renderAll();
    } else if (action === 'trace') {
      const { supplement, legacyReceipt } = traceSupplementToLegacy(id);
      const box = $('#digest-verify-result');
      box.replaceChildren();
      const detail = document.createElement('div');
      detail.className = 'verification ok';
      detail.innerHTML = `
        <strong>已从本次补证查回当初的四条旧回执</strong>
        <ul>
          <li>补件出处：${esc(supplement.sourceLabel)}（${esc(SUPPLEMENT_STATUS_TEXT[supplement.status])}）</li>
          <li>旧回执：<code>${esc(legacyReceipt.id)}</code></li>
          <li>格式：${esc(legacyReceipt.format)} · 范围：${esc(legacyReceipt.scopeLabel)}</li>
          <li>摘要：<code>${esc(legacyReceipt.digest?.value ?? legacyReceipt.result?.at(-1))}</code></li>
        </ul>`;
      box.append(detail);
      setStatus('已查回补件关联的四条旧回执');
    }
  } catch (error) {
    setStatus(error.message, true);
  }
}

function renderAll() {
  refreshRunOptions();
  renderReceiptList();
  renderClaims();
  renderSupplements();
}

export async function mountDigestWorkbench() {
  // 播种示例场景：同一发布的旧四条（含已受理未交付的历史领取）与新八条。
  await seedDemoLedger({ runs: readRuns() });
  $('#digest-issue-form').addEventListener('submit', issueReceipt);
  $('#digest-supplement-form').addEventListener('submit', handleSupplementSubmit);
  $('#digest-tables').addEventListener('click', handleTableClick);
  $('#digest-reset').addEventListener('click', () => {
    resetDigestLedger();
    setStatus('已清除摘要台账，刷新页面可重新播种示例');
  });
  renderAll();
}
