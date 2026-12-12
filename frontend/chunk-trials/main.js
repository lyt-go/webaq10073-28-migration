import { recipeLabels, recipes } from './recipes.js';
import { mountDigestWorkbench } from './digest/digest-workbench.js';

const TRIALS_KEY = 'bundle-audit-desk:chunk-trials';
const RECEIPTS_KEY = 'bundle-audit-desk:chunk-trial-receipts';
const trialForm = document.querySelector('#trial');
const acceptanceForm = document.querySelector('#acceptance');
const runSelect = acceptanceForm.elements.run;
const status = document.querySelector('#trial-status');
const trialResult = document.querySelector('#trial-result');
const acceptanceStatus = document.querySelector('#acceptance-status');
const exportButton = document.querySelector('#export');
let receipt;

function readRecords(key) {
  try {
    const records = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

function refreshRuns() {
  const options = readRecords(TRIALS_KEY).map(run => {
    const label = recipeLabels[run.recipe];
    const variant = run.variant === 'detail' ? '完整复核' : '交互首开';
    return new Option(`${label} · ${variant} · ${run.transferBytes} B`, run.id);
  });
  runSelect.replaceChildren(...options);
}

function showRows(rows) {
  const list = document.createElement('ul');
  for (const row of rows) {
    const item = document.createElement('li');
    item.textContent = row;
    list.append(item);
  }
  trialResult.replaceChildren(list);
}

trialForm.addEventListener('submit', async event => {
  event.preventDefault();
  const fields = new FormData(trialForm);
  const recipe = fields.get('recipe');
  const variant = fields.get('variant');
  const button = trialForm.querySelector('button');
  if (!Object.hasOwn(recipes, recipe)) return;
  button.disabled = true;
  status.textContent = '正在办理试测';
  try {
    const start = performance.now();
    const rows = await recipes[recipe](variant);
    const resources = performance.getEntriesByType('resource')
      .filter(entry => entry.startTime >= start && entry.name.startsWith(location.origin + '/'))
      .map(entry => ({
        url: new URL(entry.name).pathname,
        start: Math.round(entry.startTime - start),
        finish: Math.round(entry.responseEnd - start),
        transferBytes: entry.transferSize,
        encodedBytes: entry.encodedBodySize,
      }));
    const transferBytes = resources.reduce((sum, resource) => sum + resource.transferBytes, 0);
    const id = crypto.randomUUID();
    const run = { id, recipe, variant, rows, resources, transferBytes };
    const history = readRecords(TRIALS_KEY);
    localStorage.setItem(TRIALS_KEY, JSON.stringify([...history, run]));
    showRows(rows);
    status.textContent = `已完成 ${rows.length} 项，浏览器传输 ${transferBytes} B`;
    refreshRuns();
    runSelect.value = id;
  } catch {
    status.textContent = '本次试测未完成，可以重新进入页面再试';
  } finally {
    button.disabled = false;
  }
});

acceptanceForm.addEventListener('submit', event => {
  event.preventDefault();
  const run = readRecords(TRIALS_KEY).find(item => item.id === runSelect.value);
  if (!run) return;
  const limit = Number(acceptanceForm.elements.limit.value);
  receipt = {
    id: crypto.randomUUID(),
    runId: run.id,
    recipe: run.recipe,
    variant: run.variant,
    transferBytes: run.transferBytes,
    budgetBytes: limit,
    verdict: run.transferBytes <= limit ? '通过' : '超限',
    result: run.rows,
  };
  const history = readRecords(RECEIPTS_KEY);
  localStorage.setItem(RECEIPTS_KEY, JSON.stringify([...history, receipt]));
  acceptanceStatus.textContent = `${receipt.verdict} · ${receipt.transferBytes} / ${limit} B`;
  exportButton.disabled = false;
});

exportButton.addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], {
    type: 'application/json',
  }));
  link.download = `chunk-trial-${receipt.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

refreshRuns();
mountDigestWorkbench().catch(error => {
  document.querySelector('#digest-status').textContent = `摘要工作台初始化失败：${error.message}`;
});
