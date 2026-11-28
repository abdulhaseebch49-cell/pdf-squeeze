# PDF Squeeze

PDF Squeeze is a free, browser-based PDF compressor. Select or drop multiple files, choose a target in decimal MB, and download each result. The default target is strictly below 2,000,000 bytes. The results list shows the actual size and whether the target was met.

- **Smart** keeps already-small PDFs, tries a structure-only rewrite, then renders and recompresses pages at decreasing resolutions and JPEG qualities until the target is met.
- **Preserve searchable text** uses the structure-only rewrite and keeps the smaller of the revised PDF and the original.
- **Grayscale** renders the pages in grayscale and reports the size change. It may produce a larger file than an already optimized input.

Image-based output retains page order and visible layout as rendered, but removes searchable text, interactive elements, and attachments. Verify readability in the preview before submitting an image-based result. Signed inputs are retained as originals. Unlock password-protected PDFs before processing. Some large or complex files may remain above the target, and mobile browsers may run out of memory on very large documents.

Documents stay on the device. The site fetches the version-pinned [PDF.js](https://mozilla.github.io/pdf.js/) and [pdf-lib](https://pdf-lib.js.org/) dependencies from jsDelivr. There is no analytics, application server, account requirement, or paid API.

## Run locally

Serve this directory over HTTP, for example with `python3 -m http.server 8000`, then open `http://localhost:8000`.

## GitHub Pages

Put these files in a public repository. In **Settings → Pages** choose **Deploy from a branch**, then select **main** and **/ (root)**. The resulting URL appears in the same settings page once GitHub finishes publishing.
