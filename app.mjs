import { compressPdf, openPdfPreview } from './engine.mjs?v=2';

const $ = id => document.getElementById(id);
const picker = $('files');
const drop = $('drop');
const target = $('target');
const mode = $('mode');
const quality = $('quality');
const presets = [...document.querySelectorAll('[data-target]')];
const comparisonDialog = $('compare');
let currentComparison;
const items = $('items');
const queue = [];
let currentRun;
let dragDepth = 0;
const descriptions = {
  smart: 'To reach the target, Smart may convert pages to images. Text selection, links and forms can be lost.',
  preserve: 'Optimizes PDF structure while keeping searchable text, links and forms. Large images may keep the file above the target.',
  mono: 'Makes pages black and white or gray. Text selection, links and forms can be lost.',
};
const qualityNotes = {
  detail: 'Keeps more image detail. The file may stay above the target.',
  balanced: 'Tries higher quality first and reduces it as needed.',
  compact: 'Starts at a lower resolution. Small print may be harder to read.',
};
const resultTypes = {
  original: 'Original file retained',
  signed: 'Original digital signature retained',
  preserved: 'PDF structure optimized',
  images: 'Pages converted to images',
  grayscale: 'Pages converted to grayscale images',
};

function size(bytes) {
  if (bytes >= 1e6) {
    const decimals = bytes % 1e6 === 0 ? 2 : bytes % 1000 === 0 ? 3 : 6;
    return (bytes / 1e6).toFixed(decimals) + ' MB';
  }
  if (bytes >= 1e3) return (bytes / 1e3).toFixed(bytes > 995000 ? 3 : 1) + ' KB';
  return bytes + ' B';
}

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label) node.textContent = label;
  return node;
}

function reset(entry) {
  if (entry.url) URL.revokeObjectURL(entry.url);
  entry.url = undefined;
  entry.result = undefined;
  entry.details.textContent = '';
  entry.message.removeAttribute('title');
  entry.message.textContent = '';
  entry.message.className = '';
  entry.progress.hidden = true;
  entry.preview.hidden = entry.download.hidden = entry.compare.hidden = true;
}

function controls() {
  const busy = Boolean(currentRun);
  $('queue').hidden = queue.length === 0;
  $('count').textContent = '(' + queue.length + ')';
  for (const control of [target, mode, $('choose'), $('clear'), $('compress'), ...presets]) control.disabled = busy;
  quality.disabled = busy || mode.value === 'preserve';
  for (const entry of queue) entry.remove.disabled = busy;
  $('cancel').hidden = !busy;
  $('cancel').disabled = currentRun?.signal.aborted ?? false;
}

function addFiles(files) {
  if (currentRun) return;
  let rejected = 0;
  let duplicates = 0;
  for (const file of files) {
    if ((!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') || file.size === 0) {
      rejected++;
      continue;
    }
    if (queue.some(entry => entry.file.name === file.name && entry.file.size === file.size && entry.file.lastModified === file.lastModified)) {
      duplicates++;
      continue;
    }
    const row = element('li', 'row');
    const info = element('div', 'file-info');
    const message = element('p');
    const details = element('p', 'result-details');
    const progress = element('progress');
    progress.setAttribute('aria-label', 'Compression progress for ' + file.name);
    info.append(element('strong', '', file.name), element('p', '', 'Original · ' + size(file.size)), message, details, progress);
    const links = element('div', 'row-links');
    const preview = element('a', 'secondary', 'Open PDF');
    const compare = element('button', 'secondary', 'Compare pages');
    compare.type = 'button';
    compare.setAttribute('aria-label', 'Compare pages for ' + file.name);
    preview.target = '_blank';
    preview.rel = 'noopener';
    const download = element('a', 'primary', 'Download PDF');
    const remove = element('button', 'text-button', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove ' + file.name);
    links.append(compare, preview, download, remove);
    row.append(info, links);
    const entry = { file, row, message, details, progress, preview, compare, download, remove };
    compare.addEventListener('click', () => compareResults(entry));
    remove.addEventListener('click', () => {
      reset(entry);
      row.remove();
      queue.splice(queue.indexOf(entry), 1);
      $('status').textContent = '';
      controls();
    });
    reset(entry);
    queue.push(entry);
    items.append(row);
  }
  $('status').textContent = [
    rejected ? rejected + ' empty or non-PDF file(s) skipped.' : '',
    duplicates ? duplicates + ' duplicate file(s) skipped.' : '',
  ].filter(Boolean).join(' ');
  controls();
}

$('choose').addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  addFiles(picker.files);
  picker.value = '';
});
window.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
window.addEventListener('drop', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
drop.addEventListener('dragenter', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  dragDepth++;
  if (!currentRun) drop.classList.add('active');
});
drop.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) drop.classList.remove('active');
});
drop.addEventListener('drop', event => {
  dragDepth = 0;
  drop.classList.remove('active');
  addFiles(event.dataTransfer.files);
});
function refreshSettings() {
  $('mode-note').textContent = descriptions[mode.value];
  $('quality-note').hidden = mode.value === 'preserve';
  $('quality-note').textContent = qualityNotes[quality.value];
  for (const button of presets) {
    button.setAttribute('aria-pressed', String(target.valueAsNumber === Number(button.dataset.target)));
  }
  controls();
}
for (const button of presets) {
  button.addEventListener('click', () => {
    target.value = button.dataset.target;
    refreshSettings();
  });
}
target.addEventListener('input', refreshSettings);
mode.addEventListener('change', refreshSettings);
quality.addEventListener('change', refreshSettings);

async function closeReaders(readers) {
  await Promise.allSettled(readers.map(reader => reader.close()));
}

function updateCompareControls(view) {
  $('previous-page').disabled = view.busy || view.page <= 1;
  $('next-page').disabled = view.busy || view.page >= view.total;
  $('page-label').textContent = view.total ? 'Page ' + view.page + ' of ' + view.total : '';
}

async function drawComparison(view) {
  view.busy = true;
  updateCompareControls(view);
  $('compare-status').textContent = 'Rendering page…';
  $('compare-pages').hidden = true;
  const canvases = ['before-canvas', 'after-canvas'].map(id => $(id).cloneNode(false));
  try {
    await Promise.all(view.readers.map((reader, index) => reader.draw(view.page, canvases[index])));
    if (currentComparison !== view) return;
    for (const canvas of canvases) $(canvas.id).replaceWith(canvas);
    $('compare-pages').hidden = false;
    $('compare-status').textContent = '';
  } catch {
    if (currentComparison === view) $('compare-status').textContent = 'This page could not be previewed. Use Open PDF to inspect the result.';
  } finally {
    view.busy = false;
    if (currentComparison === view) updateCompareControls(view);
  }
}

async function compareResults(entry) {
  if (!entry.result || comparisonDialog.open) return;
  const view = { page: 1, total: 0, busy: true, readers: [] };
  currentComparison = view;
  $('compare-file').textContent = entry.file.name;
  $('before-label').textContent = 'Original · ' + size(entry.file.size);
  $('after-label').textContent = 'Result · ' + size(entry.result.blob.size);
  $('compare-status').textContent = 'Opening both PDFs…';
  $('compare-pages').hidden = true;
  updateCompareControls(view);
  comparisonDialog.showModal();
  const opened = await Promise.allSettled([openPdfPreview(entry.file), openPdfPreview(entry.result.blob)]);
  const readers = opened.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (currentComparison !== view) {
    await closeReaders(readers);
    return;
  }
  if (readers.length !== 2) {
    await closeReaders(readers);
    if (currentComparison === view) $('compare-status').textContent = 'Preview is unavailable for this file. Use Open PDF to inspect the result.';
    return;
  }
  view.readers = readers;
  view.total = Math.min(...readers.map(reader => reader.pageCount));
  await drawComparison(view);
}

for (const [id, direction] of [['previous-page', -1], ['next-page', 1]]) {
  $(id).addEventListener('click', () => {
    const view = currentComparison;
    if (!view || view.busy) return;
    view.page += direction;
    void drawComparison(view);
  });
}
$('close-compare').addEventListener('click', () => comparisonDialog.close());
comparisonDialog.addEventListener('close', () => {
  if (comparisonDialog.open || !currentComparison) return;
  const view = currentComparison;
  currentComparison = undefined;
  for (const id of ['before-canvas', 'after-canvas']) $(id).width = $(id).height = 1;
  void closeReaders(view.readers);
});
$('clear').addEventListener('click', () => {
  for (const entry of queue) reset(entry);
  queue.length = 0;
  items.replaceChildren();
  $('status').textContent = '';
  controls();
});
$('cancel').addEventListener('click', () => {
  currentRun?.abort();
  $('cancel').disabled = true;
  $('status').textContent = 'Stopping…';
});

$('settings').addEventListener('submit', async event => {
  event.preventDefault();
  if (currentRun || !queue.length) return;
  const limit = Math.round(target.valueAsNumber * 1e6);
  const selectedMode = mode.value;
  const profile = quality.value;
  const run = new AbortController();
  currentRun = run;
  controls();
  let completed = 0;
  let belowTarget = 0;
  let failed = 0;
  try {
    for (const entry of queue) {
      if (run.signal.aborted) break;
      reset(entry);
      $('status').textContent = 'Processing file ' + (completed + failed + 1) + ' of ' + queue.length + '…';
      entry.message.textContent = 'Checking PDF…';
      try {
        const result = await compressPdf(entry.file, {
          limit, mode: selectedMode, profile, signal: run.signal,
          progress({ attempt, attempts, page, total }) {
            entry.progress.hidden = false;
            entry.progress.max = total;
            entry.progress.value = page;
            entry.message.textContent = 'Pass ' + attempt + ' of ' + attempts + ' · page ' + page + ' of ' + total;
          },
        });
        run.signal.throwIfAborted();
        const under = result.blob.size < limit;
        const change = (1 - result.blob.size / entry.file.size) * 100;
        entry.message.title = result.blob.size.toLocaleString() + ' bytes';
        const comparison = Math.abs(change) < .1 ? '' : ' · ' + Math.abs(change).toFixed(1) + '% ' + (change > 0 ? 'smaller' : 'larger');
        entry.message.textContent = size(result.blob.size) + comparison + ' · ' +
          (under ? 'Under target' : 'Above or at target') + ' · ' + resultTypes[result.kind];
        entry.message.className = under ? 'success' : 'notice';
        const pageCount = result.pages + (result.pages === 1 ? ' page' : ' pages');
        entry.details.textContent = [pageCount, result.blob === entry.file ? '' : 'Page count and dimensions checked', result.warning].filter(Boolean).join(' · ');
        entry.result = result;
        entry.compare.hidden = result.blob === entry.file;
        entry.url = URL.createObjectURL(result.blob);
        entry.preview.href = entry.download.href = entry.url;
        const baseName = entry.file.name.replace(/\.pdf$/i, '');
        entry.download.download = baseName + (result.blob === entry.file ? '-original.pdf' : '-compressed.pdf');
        entry.download.textContent = result.blob === entry.file ? 'Download original' : 'Download PDF';
        entry.preview.hidden = entry.download.hidden = false;
        completed++;
        if (under) belowTarget++;
      } catch (error) {
        if (run.signal.aborted) {
          entry.message.textContent = 'Stopped.';
          break;
        }
        failed++;
        entry.message.textContent = error.message || 'This PDF could not be processed.';
        entry.message.className = 'error';
      } finally {
        entry.progress.hidden = true;
      }
    }
  } finally {
    const summary = belowTarget + ' of ' + completed + ' processed file(s) under ' + size(limit) + '.';
    $('status').textContent = (run.signal.aborted ? 'Stopped. ' : '') + summary + (failed ? ' ' + failed + ' file(s) could not be processed.' : '');
    currentRun = undefined;
    controls();
  }
});
