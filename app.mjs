import { compressPdf } from './engine.mjs';

const $ = id => document.getElementById(id);
const picker = $('files');
const drop = $('drop');
const target = $('target');
const mode = $('mode');
const items = $('items');
const queue = [];
let currentRun;
let dragDepth = 0;
const descriptions = {
  smart: 'To reach the target, Smart may convert pages to images. Text selection, links and forms can be lost.',
  preserve: 'Optimizes PDF structure while keeping searchable text, links and forms. Large images may keep the file above the target.',
  mono: 'Makes pages black and white or gray. Text selection, links and forms can be lost.',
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
  entry.message.textContent = '';
  entry.message.className = '';
  entry.progress.hidden = true;
  entry.preview.hidden = entry.download.hidden = true;
}

function controls() {
  const busy = Boolean(currentRun);
  $('queue').hidden = queue.length === 0;
  $('count').textContent = '(' + queue.length + ')';
  for (const control of [target, mode, $('choose'), $('clear'), $('compress')]) control.disabled = busy;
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
    const progress = element('progress');
    progress.setAttribute('aria-label', 'Compression progress for ' + file.name);
    info.append(element('strong', '', file.name), element('p', '', size(file.size)), message, progress);
    const links = element('div', 'row-links');
    const preview = element('a', 'secondary', 'Preview');
    preview.target = '_blank';
    preview.rel = 'noopener';
    const download = element('a', 'primary', 'Download PDF');
    const remove = element('button', 'text-button', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove ' + file.name);
    links.append(preview, download, remove);
    row.append(info, links);
    const entry = { file, row, message, progress, preview, download, remove };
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
mode.addEventListener('change', () => { $('mode-note').textContent = descriptions[mode.value]; });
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
          limit, mode: selectedMode, signal: run.signal,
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
