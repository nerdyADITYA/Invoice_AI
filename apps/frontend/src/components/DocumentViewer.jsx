// Aditya: Week 4 document viewer for the review screen (plan module 6): page navigation, zoom, and a
// highlight box over the selected field. PDFs render with pdf.js; images are shown as-is. Boxes are
// fractions of the page (0..1), so they line up at any zoom.
// shortcut: rotated PDF pages are not handled (boxes would be misplaced); add rotation when a pilot file needs it.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useEffect, useRef, useState } from 'react';
import InfoPill from './InfoPill.jsx';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export default function DocumentViewer({ blob, mimeType, name, highlight }) {
  const [pdf, setPdf] = useState(null);
  const [imageUrl, setImageUrl] = useState(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(null);
  const [size, setSize] = useState(null); // CSS size of the rendered page
  const canvasRef = useRef(null);
  const boxRef = useRef(null);
  // Aditya: the document's scrolling pane, so highlights scroll it alone (see the effect below).
  const scrollRef = useRef(null);
  const isPdf = mimeType === 'application/pdf';

  useEffect(() => {
    if (!blob) return;
    if (!isPdf) {
      const url = URL.createObjectURL(blob);
      setImageUrl(url);
      return () => URL.revokeObjectURL(url);
    }
    // Aditya: pdf.js 6 documents have no destroy(); the loading task does, and destroying it also cancels a
    // load still in progress (leaving the page used to crash the app with "destroy is not a function").
    let task;
    let closed = false;
    // isEvalSupported: false keeps pdf.js from compiling font code from the file (defence in depth).
    blob
      .arrayBuffer()
      .then((data) => {
        if (closed) return;
        task = pdfjs.getDocument({ data, isEvalSupported: false });
        return task.promise.then(setPdf);
      })
      .catch(() => !closed && setError('This PDF could not be displayed'));
    return () => {
      closed = true;
      task?.destroy();
    };
  }, [blob, isPdf]);

  // Jump to the page of the selected field and scroll its box into view.
  useEffect(() => {
    if (highlight?.page) setPage(highlight.page);
  }, [highlight]);
  useEffect(() => {
    // Aditya: scroll only the viewer's own pane to the box. scrollIntoView also scrolled every outer container,
    // including the page itself, which pushed the whole app sideways and left an empty strip on the right.
    const box = boxRef.current?.getBoundingClientRect();
    const pane = scrollRef.current;
    if (!box || !pane) return;
    const view = pane.getBoundingClientRect();
    pane.scrollTo({
      top: pane.scrollTop + box.top - view.top - (view.height - box.height) / 2,
      left: box.left < view.left || box.right > view.right ? pane.scrollLeft + box.left - view.left - 16 : pane.scrollLeft,
      behavior: 'smooth',
    });
  }, [highlight, page, zoom, pdf]);

  useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    let task;
    pdf.getPage(page).then((p) => {
      // Render at the screen's pixel density so text stays sharp, display at CSS size.
      const ratio = window.devicePixelRatio || 1;
      const viewport = p.getViewport({ scale: 1.25 * zoom * ratio });
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      setSize({ width: viewport.width / ratio, height: viewport.height / ratio });
      task = p.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
      task.promise.catch(() => {}); // cancelled by a newer render
    });
    return () => task?.cancel();
  }, [pdf, page, zoom]);

  const pages = isPdf ? (pdf?.numPages ?? 1) : 1;
  const box = highlight?.bbox && (highlight.page ?? 1) === page ? highlight.bbox : null;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-slate-200 p-2 text-sm">
        <button className="btn-secondary px-2 py-0.5" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} aria-label="Previous page">
          ‹
        </button>
        <span aria-live="polite">
          Page {page} of {pages}
        </span>
        <button className="btn-secondary px-2 py-0.5" onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages} aria-label="Next page">
          ›
        </button>
        <InfoPill variant="popover" label="Viewer tips" className="ml-1">
          <p>Use <b>− / +</b> to zoom. Focusing any extracted field on the right jumps to its page and outlines the matched value in marigold.</p>
        </InfoPill>
        <span className="ml-auto" />
        <button className="btn-secondary px-2 py-0.5" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label="Zoom out">
          −
        </button>
        <span className="w-12 text-center">{Math.round(zoom * 100)}%</span>
        <button className="btn-secondary px-2 py-0.5" onClick={() => setZoom((z) => Math.min(4, z + 0.25))} aria-label="Zoom in">
          +
        </button>
      </div>
      {/* Aditya: indigo tray behind the page (demo theme) instead of plain grey. */}
      <div ref={scrollRef} className="flex-1 overflow-auto bg-indigo-100 p-4">
        {error && <p className="p-4 text-sm text-red-700">{error}</p>}
        {!blob && <p className="p-4 text-sm text-slate-500">Loading document…</p>}
        <div className="relative mx-auto w-fit shadow-lg shadow-indigo-900/15" style={isPdf ? undefined : { width: `${zoom * 100}%` }}>
          {isPdf ? (
            <canvas ref={canvasRef} className="block" style={size ? { width: size.width, height: size.height } : { width: 0, height: 0 }} role="img" aria-label={`${name}, page ${page}`} />
          ) : (
            imageUrl && <img src={imageUrl} alt={`Original document: ${name}`} className="block w-full" />
          )}
          {/* Aditya: marigold highlight so the located value stands out against the indigo theme. */}
          {box && (
            <div
              ref={boxRef}
              className="pointer-events-none absolute rounded-sm border-2 border-marigold-400 bg-marigold-400/30"
              style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%`, margin: '-3px', padding: '3px', boxSizing: 'content-box' }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
