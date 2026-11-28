const pdfjsBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.624/';
const pdfLibModule = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm';

let writerPromise;
let rendererPromise;

function loadWriter() {
  writerPromise ??= import(pdfLibModule).catch(error => {
    writerPromise = undefined;
    throw new Error('The PDF compression engine could not load. Check your connection and try again.', { cause: error });
  });
  return writerPromise;
}

function loadRenderer() {
  rendererPromise ??= import(pdfjsBase + 'legacy/build/pdf.min.mjs').then(pdfjs => {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfjsBase + 'legacy/build/pdf.worker.min.mjs';
    return pdfjs;
  }).catch(error => {
    rendererPromise = undefined;
    throw new Error('The PDF rendering engine could not load. Check your connection and try again.', { cause: error });
  });
  return rendererPromise;
}

const balancedPasses = [
  { dpi: 155, quality: .77 },
  { dpi: 125, quality: .66 },
  { dpi: 100, quality: .56 },
  { dpi: 82, quality: .44 },
  { dpi: 65, quality: .34 },
  { dpi: 50, quality: .23 },
  { dpi: 38, quality: .17 },
];

const profiles = {
  detail: [{ dpi: 185, quality: .84 }, ...balancedPasses.slice(0, 3)],
  balanced: balancedPasses,
  compact: balancedPasses.slice(3),
};

async function startReading(bytes, strict = false) {
  const pdfjs = await loadRenderer();
  return pdfjs.getDocument({
    data: bytes,
    cMapUrl: pdfjsBase + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: pdfjsBase + 'standard_fonts/',
    wasmUrl: pdfjsBase + 'wasm/',
    iccUrl: pdfjsBase + 'iccs/',
    isEvalSupported: false,
    enableXfa: true,
    stopAtErrors: strict,
  });
}

export async function openPdfPreview(blob) {
  const loading = await startReading(new Uint8Array(await blob.arrayBuffer()));
  try {
    const pdf = await loading.promise;
    return {
      pageCount: pdf.numPages,
      async draw(pageNumber, canvas) {
        const page = await pdf.getPage(pageNumber);
        try {
          const original = page.getViewport({ scale: 1 });
          const scale = Math.min(1.55, 1200 / Math.max(original.width, original.height));
          const viewport = page.getViewport({ scale });
          canvas.width = Math.max(1, Math.ceil(viewport.width));
          canvas.height = Math.max(1, Math.ceil(viewport.height));
          await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport, background: '#ffffff' }).promise;
        } finally {
          page.cleanup();
        }
      },
      close: () => loading.destroy(),
    };
  } catch (error) {
    await loading.destroy().catch(() => {});
    throw error;
  }
}

function isSigned(doc, { PDFDict, PDFName }) {
  const byteRange = PDFName.of('ByteRange');
  const perms = PDFName.of('Perms');
  return doc.catalog.has(perms) ||
    doc.context.enumerateIndirectObjects().some(([, value]) =>
      value instanceof PDFDict && value.has(byteRange));
}

async function canvasJpeg(canvas, quality) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('This browser could not encode a page image.');
  return blob.arrayBuffer();
}

async function renderPass(pdf, writer, pass, grayscale, signal, progress) {
  const output = await writer.PDFDocument.create();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: grayscale });
  if (!context) throw new Error('Canvas rendering is unavailable in this browser.');
  const pageSizes = [];
  try {
    for (let index = 1; index <= pdf.numPages; index++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(index);
      try {
        const original = page.getViewport({ scale: 1 });
        const scale = Math.min(pass.dpi / 72, 3200 / Math.max(original.width, original.height));
        const viewport = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        signal.throwIfAborted();
        const task = page.render({ canvasContext: context, viewport, background: '#ffffff' });
        const cancel = () => task.cancel();
        signal.addEventListener('abort', cancel, { once: true });
        try {
          await task.promise;
        } finally {
          signal.removeEventListener('abort', cancel);
        }
        signal.throwIfAborted();
        if (grayscale) {
          const frame = context.getImageData(0, 0, canvas.width, canvas.height);
          const pixels = frame.data;
          for (let offset = 0; offset < pixels.length; offset += 4) {
            const luminance = .2126 * pixels[offset] + .7152 * pixels[offset + 1] + .0722 * pixels[offset + 2];
            pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = luminance;
          }
          context.putImageData(frame, 0, 0);
        }
        const image = await output.embedJpg(await canvasJpeg(canvas, pass.quality));
        const pageSize = [original.width, original.height];
        pageSizes.push(pageSize);
        output.addPage(pageSize).drawImage(image, {
          x: 0, y: 0, width: original.width, height: original.height,
        });
        progress(index, pdf.numPages);
      } finally {
        page.cleanup();
      }
    }
    signal.throwIfAborted();
    const encoded = await output.save({ useObjectStreams: true, updateFieldAppearances: false });
    return { encoded, pageSizes };
  } finally {
    canvas.width = canvas.height = 1;
  }
}

async function verifyOutput(writer, encoded, pageSizes) {
  const doc = await writer.PDFDocument.load(encoded, { updateMetadata: false });
  const pages = doc.getPages();
  if (pages.length !== pageSizes.length || pages.some((page, index) => {
    const [width, height] = pageSizes[index];
    return Math.abs(page.getWidth() - width) > .01 || Math.abs(page.getHeight() - height) > .01;
  })) throw new Error('The output did not pass the page count and size check.');
}

export async function compressPdf(file, { limit, mode, profile = 'balanced', signal, progress }) {
  signal.throwIfAborted();
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  if (!header.includes('%PDF-')) throw new Error('This file does not contain a PDF header.');
  const writer = await loadWriter();
  signal.throwIfAborted();
  let original;
  try {
    original = await writer.PDFDocument.load(bytes, { updateMetadata: false });
    if (!original.getPageCount()) throw new Error('No pages');
  } catch (error) {
    if (error instanceof writer.EncryptedPDFError) throw new Error('Unlock this PDF first, then try again.');
    throw new Error('This PDF is damaged or uses an unsupported format.', { cause: error });
  }
  signal.throwIfAborted();
  const pages = original.getPages();
  const sourcePageSizes = pages.map(page => [page.getWidth(), page.getHeight()]);
  const source = { blob: file, kind: 'original', pages: pages.length };
  if (isSigned(original, writer)) return { ...source, kind: 'signed' };
  if (file.size < limit && mode !== 'mono') return source;

  let best = source;
  try {
    const exact = await original.save({ useObjectStreams: true, updateFieldAppearances: false });
    signal.throwIfAborted();
    if (exact.length < file.size) {
      await verifyOutput(writer, exact, sourcePageSizes);
      best = { blob: new Blob([exact], { type: 'application/pdf' }), kind: 'preserved', pages: pages.length };
    }
  } catch {
    signal.throwIfAborted();
    best = { ...source, warning: 'The structure rewrite could not be verified.' };
  }
  if (mode === 'preserve' || (mode === 'smart' && best.blob.size < limit)) return best;

  const passes = profiles[profile] ?? profiles.balanced;
  let loading;
  let disposed;
  const dispose = () => { disposed ??= loading?.destroy().catch(() => {}); };
  try {
    loading = await startReading(bytes, true);
    signal.throwIfAborted();
    signal.addEventListener('abort', dispose, { once: true });
    const pdf = await loading.promise;
    if (pdf.numPages !== pages.length) throw new Error('The two PDF readers reported different page counts.');
    let smallest;
    for (const [index, pass] of passes.entries()) {
      const result = await renderPass(pdf, writer, pass, mode === 'mono', signal, (page, total) => {
        progress({ attempt: index + 1, attempts: passes.length, page, total });
      });
      signal.throwIfAborted();
      if (!smallest || result.encoded.length < smallest.encoded.length) smallest = result;
      if (result.encoded.length < limit) break;
    }
    if (mode !== 'mono' && smallest.encoded.length >= best.blob.size) return best;
    await verifyOutput(writer, smallest.encoded, smallest.pageSizes);
    signal.throwIfAborted();
    return {
      blob: new Blob([smallest.encoded], { type: 'application/pdf' }),
      kind: mode === 'mono' ? 'grayscale' : 'images',
      pages: pages.length,
    };
  } catch {
    signal.throwIfAborted();
    return { ...best, warning: 'Image compression could not be verified. This file uses the original PDF structure.' };
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
    await disposed;
  }
}
