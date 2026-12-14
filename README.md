<!-- Aditya: README expanded into a full, descriptive end-to-end guide (concepts, architecture, upload → extraction → validation → export, the role of Ollama, folder structure, setup, API, testing, security, troubleshooting), replacing the earlier short summary. -->
# Invoice AI — Sandbox

**AI-assisted processing of supplier invoices for Indian SMEs.**
Upload a GST invoice (a PDF, a scan or a phone photo). The app reads it, extracts every header field and line item, checks the numbers against Indian GST rules, lets you review and correct it side by side with the original document, and exports the result to Excel.

> **Current status: stateless in-browser sandbox.**
> There are no accounts, no database and no file storage. An uploaded invoice is scanned for malware and read **in memory**; the result goes straight back to your browser and lives only in that browser tab. Refresh the page (or press **Clear sandbox**) and everything is gone. Nothing is ever written to a server disk.

The long-term product plan (accounts, vendors, approvals, ERP/Tally posting, on-premise packaging) is in [docs/project-plan.md](docs/project-plan.md). This README describes what the repository does **today**.

---

## Table of contents

1. [What this project is, in one minute](#1-what-this-project-is-in-one-minute)
2. [Quick start](#2-quick-start)
3. [The problem it solves](#3-the-problem-it-solves)
4. [Applications and use cases](#4-applications-and-use-cases)
5. [Indian GST concepts you need to read this README](#5-indian-gst-concepts-you-need-to-read-this-readme)
6. [A tour of the application](#6-a-tour-of-the-application)
7. [Architecture](#7-architecture)
8. [End-to-end flow: from upload to Excel](#8-end-to-end-flow-from-upload-to-excel)
9. [Step 1 — Reading the document](#9-step-1--reading-the-document)
10. [Step 2 — Extraction: the deterministic fast-path](#10-step-2--extraction-the-deterministic-fast-path)
11. [Step 3 — Extraction: the LLM fallback](#11-step-3--extraction-the-llm-fallback)
12. [The role of Ollama](#12-the-role-of-ollama)
13. [Step 4 — Repairs and locating every value on the page](#13-step-4--repairs-and-locating-every-value-on-the-page)
14. [The extraction response, field by field](#14-the-extraction-response-field-by-field)
15. [Step 5 — Confidence scoring](#15-step-5--confidence-scoring)
16. [Step 6 — The validation engine](#16-step-6--the-validation-engine)
17. [Duplicate detection](#17-duplicate-detection)
18. [Review and correction in the browser](#18-review-and-correction-in-the-browser)
19. [Excel export](#19-excel-export)
20. [Backend internals](#20-backend-internals)
21. [AI service internals](#21-ai-service-internals)
22. [Frontend internals](#22-frontend-internals)
23. [API reference](#23-api-reference)
24. [Folder structure, file by file](#24-folder-structure-file-by-file)
25. [Running the project yourself](#25-running-the-project-yourself)
26. [Configuration reference](#26-configuration-reference)
27. [Tests, CI and the accuracy eval](#27-tests-ci-and-the-accuracy-eval)
28. [Sample invoices](#28-sample-invoices)
29. [Security and privacy model](#29-security-and-privacy-model)
30. [Performance and tuning](#30-performance-and-tuning)
31. [Hosting notes](#31-hosting-notes)
32. [Extending the project](#32-extending-the-project)
33. [Troubleshooting](#33-troubleshooting)
34. [Limitations and known shortcuts](#34-limitations-and-known-shortcuts)
35. [Frequently asked questions](#35-frequently-asked-questions)

---

## 1. What this project is, in one minute

Invoice AI turns an **invoice file** into **clean, checked, structured data**.

```
 invoice.pdf / scan.jpg / photo.png
            │
            ▼
   ┌───────────────────┐   ┌─────────────────────┐   ┌──────────────────┐   ┌──────────────┐
   │ 1. Safety checks  │──►│ 2. Read & extract   │──►│ 3. GST & maths   │──►│ 4. Human     │──► invoices.xlsx
   │ type + malware    │   │ rules first, local  │   │ checks +         │   │ review &     │
   │ scan              │   │ AI model second     │   │ confidence       │   │ correction   │
   └───────────────────┘   └─────────────────────┘   └──────────────────┘   └──────────────┘
```

Four ideas hold the design together:

1. **Cheapest, most reliable source first.** A digital PDF already contains its text with exact positions, so a set of deterministic rules reads it in under a second with no AI model. A local language model (served by Ollama) is only used when the rules cannot read the document confidently — scans, phone photos and unusual layouts.
2. **Never invent a value.** Every extracted value is searched for on the page. A value that cannot be found is marked low-confidence. Fields that are not printed on the invoice stay empty.
3. **Trust checks, not the model.** The model's own confidence is never used. Confidence and validation come from deterministic code: GSTIN check digits, tax-type vs state, line arithmetic, totals, amount in words, duplicates.
4. **A human stays in control.** The review screen shows the original document next to the extracted fields, highlights where each value came from, flags what looks wrong, and re-runs every check whenever you edit something.

Everything runs on your own machine through Docker Compose. The language model runs locally, so invoice text never leaves your computer.

---

## 2. Quick start

If you only want to see it working, this is the shortest path. Details, alternatives and troubleshooting are in [section 25](#25-running-the-project-yourself).

**Prerequisites:** Docker Desktop, and [Ollama](https://ollama.com/download) (only needed for scanned PDFs and photos).

```powershell
# 1. Create the settings file and set a secret
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
#    → paste the printed value after AI_SERVICE_TOKEN= in .env

# 2. Pull the local language model (only needed for scans and photos)
ollama pull qwen2.5:3b

# 3. Build and start everything
docker compose up -d --build
```

Then open **http://localhost:8080**.

- The very first start takes a few minutes: ClamAV (the malware scanner) downloads its virus signatures, and **uploads are refused until it is ready**. Watch it with `docker compose logs -f clamav`.
- No AI needed to explore: on the **Invoices** page, click **Open** next to any of the 12 sample invoices. They open instantly from saved results.
- To see the real pipeline, click **Read live** on a sample, or drop your own digital GST PDF onto the upload box. A digital PDF finishes in about a second.

---

## 3. The problem it solves

Small and mid-sized manufacturers, traders and service businesses in India receive dozens to hundreds of supplier invoices each month. Typically someone retypes each invoice into accounting software. This is slow, boring work and it goes wrong in predictable ways:

| What goes wrong | Why it matters |
|---|---|
| A GSTIN is typed with one wrong character | The buyer cannot claim input tax credit (ITC) on that invoice, or the GST return fails to match. |
| The supplier used the wrong tax type (IGST on a same-state sale, or CGST + SGST on an inter-state sale) | Tax is deposited under the wrong head; ITC claims are rejected or must be corrected. |
| The invoice total does not equal taxable value + taxes + round-off | A mistake in the supplier's invoice, or a typing error, flows straight into the books. |
| A line's quantity × rate does not equal its taxable value | Same problem at line level; often hides a pricing dispute. |
| The same invoice is entered twice (for example, the supplier re-sends a copy) | Duplicate payment. |
| The amount in words does not match the figures | A classic sign of a tampered or hand-edited invoice. |

Invoice AI automates the typing, and — more importantly — **checks each invoice the way an experienced accountant would before anyone relies on it**, pointing at exactly the field that looks wrong.

### What it deliberately does not do (yet)

- It does not store anything. There is no user database, document archive or audit log in the sandbox.
- It does not post to Tally or any ERP. Excel is the only export. (Tally export is deferred until a pilot accountant can verify the output.)
- It does not decide whether an invoice should be paid. It reports facts (checks passed, warned or failed) and leaves the decision to a person.

---

## 4. Applications and use cases

### 4.1 Accounts-payable data entry

The core use case. A clerk uploads a batch of supplier invoices. For clean digital PDFs the fields are already filled in; for scans and photos the clerk corrects the few fields the OCR misread. The result is exported to Excel for import into the company's accounting system. The time saved is the retyping; the quality gain is that every invoice has already been through the same checks.

### 4.2 Pre-posting audit

An accountant or CA reviewing a month of purchase invoices can run them through the checks to catch what a tired human eye misses: a GSTIN whose check digit is wrong, a tax type that does not match the states involved, a total that is off by a few rupees, an amount in words that disagrees with the figures.

### 4.3 Input tax credit (ITC) hygiene

ITC is only available when the supplier's details and tax charged are correct. Running purchase invoices through GSTIN, place-of-supply and tax-type checks *before* filing the return helps identify invoices that will cause a mismatch while there is still time to ask the supplier for a corrected copy.

### 4.4 Duplicate-payment prevention

Within a batch, the same invoice may appear twice (resent by email, or scanned twice). The duplicate rules compare IRN, supplier + normalised invoice number + financial year, and supplier + total + date proximity, and flag exact and likely duplicates.

### 4.5 Mixed-quality intake

Real invoice inboxes contain a bit of everything: clean PDFs from ERP systems, PDFs that are scans of paper, photos taken on a phone, tilted scans. One screen handles all of them, using the cheapest reading method that works for each.

### 4.6 Demonstration and evaluation

- **Sales and pilot demos.** The 12 built-in synthetic invoices (fictional companies, valid GSTINs) include deliberately wrong ones, so the checks can be demonstrated without any real data.
- **Accuracy evaluation.** The [eval harness](#27-tests-ci-and-the-accuracy-eval) scores the extractor against hand-labelled invoices, field by field, so changes to the rules, the prompt or the model can be measured.

### 4.7 A reference implementation

For developers, the repository is a worked example of a pattern that applies well beyond invoices: *deterministic extraction first, an LLM only as a fallback, every output verified by independent checks, and a human in the loop on the exceptions.*

---

## 5. Indian GST concepts you need to read this README

The code and this document use Indian GST vocabulary throughout. If you are new to it, this glossary is enough.

| Term | Meaning |
|---|---|
| **GST** | Goods and Services Tax — India's indirect tax on supply of goods and services. |
| **GSTIN** | The 15-character GST Identification Number of a registered business. Layout: 2-digit state code + 10-character PAN + 1 entity number + the letter `Z` + 1 **check character**. Example: `27AAPFU0939F1ZV`. The check character is computed from the first 14, so a mistyped GSTIN is detectable. |
| **State code** | The first two digits of a GSTIN (for example `27` = Maharashtra, `29` = Karnataka, `33` = Tamil Nadu). |
| **PAN** | The 10-character Permanent Account Number embedded in positions 3–12 of a GSTIN. |
| **CGST / SGST** | Central GST and State GST. Charged **together, in equal halves**, when the supplier and the place of supply are in the **same state** (intra-state). An 18% GST rate is 9% CGST + 9% SGST. |
| **IGST** | Integrated GST. Charged **instead of** CGST + SGST when supply crosses a state border (inter-state). An 18% rate is 18% IGST. |
| **UTGST** | Union Territory GST, used instead of SGST in union territories without a legislature. The deterministic parser recognises the column heading. |
| **Place of supply** | The state where the supply is deemed to take place. With the supplier's state, it decides whether CGST + SGST or IGST applies. |
| **GST rate / slab** | The percentage charged. Standard slabs the validator accepts: 0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28 and 40. |
| **HSN / SAC** | Classification codes for goods (**HSN**, 4–8 digits) and services (**SAC**, 6 digits). Printed on each line of a GST invoice. The deterministic parser anchors each table row on this code. |
| **Taxable value** | The amount on which GST is calculated: quantity × rate − discount. |
| **Cess** | An extra levy on certain goods (tobacco, luxury cars, …) on top of GST. |
| **TCS** | Tax Collected at Source, which some suppliers add to the invoice total. |
| **Round-off** | A small adjustment (under ₹1) so the grand total is a whole rupee. |
| **Reverse charge** | A mechanism under which the **buyer** pays the tax to the government, not the supplier. A reverse-charge invoice should show no GST charged by the supplier. |
| **Credit note / debit note** | Documents that reduce / increase an earlier invoice. They may legitimately carry negative values. |
| **IRN** | Invoice Reference Number — a 64-character hash issued by the government's Invoice Registration Portal for **e-invoices**. |
| **e-invoice QR code** | A signed QR code printed on e-invoices. It encodes the seller and buyer GSTINs, document number and date, total value and the IRN. Values read from it are treated as verified. |
| **Ack number / Ack date** | Acknowledgement number and date returned by the government portal for an e-invoice. |
| **Financial year (FY)** | In India, 1 April to 31 March. `2026-12-05` falls in FY `2026-27`. Invoice numbers are only unique within a supplier and financial year. |
| **ITC** | Input Tax Credit — the GST a buyer paid on purchases, which can be set off against GST collected on sales. |
| **PO number** | Purchase order number the invoice refers to. |
| **Amount in words** | The grand total written out (for example, "Rupees One Lakh Eighteen Thousand Only"). Indian invoices use lakh and crore. |

---

## 6. A tour of the application

The interface is a single-page React app with the **Indigo & Marigold** theme: an indigo header band, marigold highlights for anything that needs attention, and a white-pill navigation bar. It has three pages and a global header.

### 6.1 Global header

- **Invoice AI** logo and navigation: **Dashboard**, **Invoices**, **Exports**.
- **Sandbox · nothing is stored** pill — a reminder that everything lives in the tab.
- **Guide: On/Off** toggle — shows or hides the small "info pills" scattered through the interface that explain what each area does.
- **Clear sandbox** — after confirmation, removes every invoice and export from memory.
- Because nothing is saved, the browser asks for confirmation (`beforeunload`) if you try to leave or refresh while the sandbox holds invoices.

### 6.2 Dashboard

An empty sandbox shows a short welcome and a "Upload or try a sample" button. Once invoices exist, the dashboard is calculated live in the browser from this visit's invoices:

- **Invoices by stage** — how many are *Ready to review & export* and how many are *Exported*, with a proportional bar.
- **This sandbox** — number of invoices added, their total value (₹), and the *typical reading time* (average of the last 10 reads).
- **Waiting on someone** — invoices ready for review; click a row to open it.
- **Top suppliers by value** — a bar list of the five suppliers with the largest total, with invoice counts.
- A banner shows how many invoices are being read right now, and a red notice appears if any could not be read.

### 6.3 Invoices page

- **Upload box** — drag and drop or *Choose files*. PDF, JPG and PNG, up to 20 MB each, several at a time. Files are processed one after another, because the sandbox allows one invoice in flight per visitor; the page shows how many are waiting their turn.
- **Sample gallery** — the 12 synthetic invoices. **Open** loads the saved AI result instantly. **Read live** sends the actual file through the whole pipeline.
- **Invoice list** — file name, invoice number, supplier, total, time added, status (*Processing*, *Needs review*, *Failed*, *Exported*), filterable by status. Samples carry a "Sample" tag.

### 6.4 Invoice detail (review) screen

The heart of the product. Two panels side by side:

- **Left — the original document.** PDFs are rendered with pdf.js; images are shown directly. Page navigation and zoom (50%–400%). Below it, an **activity trail** lists what happened to this invoice (*Uploaded*, *Read and checked*, *Edited*, *Exported to Excel*) and the next step it is waiting for.
- **Right — the review panel.** A confidence summary ring, the validation results, then every field grouped into **Supplier**, **Buyer**, **Invoice**, **Taxes and totals**, followed by one card per **line item**.

Interactions:

- **Click or focus any field** → the viewer jumps to the page and outlines the exact place that value was read from, in marigold.
- **Click a validation message** → focus moves to the field it is about.
- **Edit values, press Save (or Ctrl+S)** → the checks re-run, including duplicate detection against the other invoices in this tab.
- **Recalculate totals** → fills the header totals from the line items and recomputes the grand total.
- **+ Add line / ×** → add or remove line items.
- While an invoice is *Processing*, a progress bar estimates time against the typical read time and tells you if other invoices are queued ahead.
- A *Failed* invoice shows the reason and a **Try again** button.

### 6.5 Exports page

- **Export and download** builds one Excel workbook (sheets **Invoices** and **Line items**) from every invoice that has been read and not yet exported, and downloads it.
- **Earlier exports in this sandbox** can be downloaded again until you refresh the tab.

---
## 7. Architecture

### 7.1 Components

The system is four cooperating programs plus the browser:

| Component | Technology | Responsibility | Listens on |
|---|---|---|---|
| **Frontend (web)** | React 19 + Vite + Tailwind, served by Nginx | The whole UI; holds all working state in browser memory; proxies `/api` to the backend | `:80` in the container, `:8080` on your machine |
| **Backend** | Node.js 24 + Express 5 | Public API: file-type check, malware scan, queue and limits, calls the AI service, confidence scoring, validation, Excel export | `:4000` (internal) |
| **AI service** | Python 3.12 + FastAPI | Reads the document (PDF text, OCR, QR), runs the deterministic extractor and the LLM client, locates values on the page | `:8000` (internal; `127.0.0.1:18000` on your machine) |
| **ClamAV** | `clamav/clamav:stable` | Malware scanning daemon (`clamd`) | `:3310` (internal; `127.0.0.1:13310` on your machine) |
| **Ollama** | Runs on the **host**, not in Compose | Serves the local language model (`qwen2.5:3b` by default) | `:11434` on the host |

### 7.2 Deployment view

```
                         your computer
 ┌─────────────────────────────────────────────────────────────────────────┐
 │                                                                         │
 │   Browser tab ── http://localhost:8080 ──┐                              │
 │   (all invoice state lives here)         │                              │
 │                                          ▼                              │
 │   ┌──────────────────────── Docker Compose network ───────────────────┐ │
 │   │                                                                   │ │
 │   │   frontend (Nginx)                                                │ │
 │   │     ├─ serves the built React app (static files)                  │ │
 │   │     └─ /api/*  ─────────►  backend (Express :4000)                │ │
 │   │                              │            │                       │ │
 │   │                              │ INSTREAM   │ POST bytes + token    │ │
 │   │                              ▼            ▼                       │ │
 │   │                          clamav :3310   ai-service (FastAPI :8000) │ │
 │   │                                           │  Tesseract (subprocess)│ │
 │   └───────────────────────────────────────────┼───────────────────────┘ │
 │                                               │ HTTP (host.docker.internal)
 │                                               ▼                         │
 │                                         Ollama :11434  (qwen2.5:3b)     │
 └─────────────────────────────────────────────────────────────────────────┘
```

Why this shape:

- **One origin.** Nginx serves the static app *and* proxies `/api`, so the browser talks to one address and no CORS configuration is needed.
- **The AI service is not public.** It is only reachable on the Compose network (and on a localhost-only port for the eval script). Every request needs a bearer token shared with the backend.
- **Ollama is a host process.** Keeping the model outside Compose avoids bundling several gigabytes of weights in an image and lets it use the host's GPU if you have one.

### 7.3 Statelessness: where does the data live?

| Data | Where it exists | How long |
|---|---|---|
| The uploaded file | Browser memory (a `File`/`Blob` object); transiently in RAM in Nginx, the backend and the AI service while being processed | Until you refresh the tab or clear the sandbox |
| Extraction result, edits, status, activity trail | React state in the browser (`useSandbox` hook) | Same |
| Excel exports | Browser memory (a `Blob`) | Same |
| Queue and per-visitor counters | Backend process memory | Until the backend restarts |
| ClamAV virus signatures | Docker volume `clamav-data` | Persistent (this is not invoice data) |
| Ollama model weights | Host disk | Persistent (this is not invoice data) |

There is no database, no Redis, no object storage, no session cookie and no `localStorage` usage. The server forgets an invoice the moment it has sent the response. Whenever the server needs context (for example, the other invoices of the visit to detect duplicates, or the invoices to export) **the browser sends it with the request**.

### 7.4 Trust boundaries

1. **Browser → Nginx → backend:** untrusted input. The backend verifies the *real* file type from magic bytes, caps size, scans for malware, and validates every JSON body with Zod.
2. **Backend → AI service:** authenticated with a shared bearer token (≥ 32 characters; the AI service refuses to start without one). The AI service is not exposed publicly.
3. **AI service → Ollama:** the model only receives text and must answer in a fixed JSON schema. Its output is data, never instructions: it is parsed, range-checked, searched for on the page, and then judged by deterministic checks.

---

## 8. End-to-end flow: from upload to Excel

This section follows one invoice through the entire system. Later sections zoom into each stage.

### 8.1 Sequence

```
Browser            Nginx           Backend                 ClamAV    AI service            Ollama
   │                 │                │                       │           │                   │
   │ POST /api/v1/sandbox/extract (raw file bytes)            │           │                   │
   ├────────────────►│───────────────►│                       │           │                   │
   │                 │                │ 1. detect type (magic bytes)      │                   │
   │                 │                │ 2. scan ─────────────►│           │                   │
   │                 │                │◄──────────── OK/FOUND │           │                   │
   │                 │                │ 3. wait for a slot (queue + per-visitor limits)       │
   │                 │                │ 4. POST bytes + bearer token ────►│                   │
   │                 │                │                       │           │ 5. read document  │
   │                 │                │                       │           │    text / OCR / QR│
   │                 │                │                       │           │ 6. fast-path rules│
   │                 │                │                       │           │    ├─ accepted ───┼─► (skip 7)
   │                 │                │                       │           │    └─ declined ───┼──► 7. LLM
   │                 │                │                       │           │◄──────────────────┤
   │                 │                │                       │           │ 8. repair + locate│
   │                 │                │◄──────────────────────────────────┤ 9. JSON result    │
   │                 │                │ 10. confidence scoring            │                   │
   │                 │                │ 11. GST validation (no duplicates yet)                │
   │◄────────────────┴────────────────┤ 12. JSON response                 │                   │
   │ 13. browser re-validates with the visit's other invoices (/sandbox/validate)             │
   │ 14. you review, edit → /sandbox/validate on every save                                   │
   │ 15. Export → /sandbox/export (invoices in, .xlsx out)                                    │
```

### 8.2 The stages, one line each

| # | Stage | Where | What happens |
|---|---|---|---|
| 1 | File-type check | Backend | First bytes must be `%PDF-`, a PNG signature or a JPEG signature. File name and browser-sent type are ignored. Anything else → `415`. |
| 2 | Malware scan | Backend + ClamAV | The bytes are streamed to `clamd` with `INSTREAM`. Infected → `422`. Scanner unreachable → the upload fails (it never proceeds unscanned). |
| 3 | Queue and limits | Backend | One invoice per visitor in flight, 20 per hour, at most 10 waiting. A bounded number of reads run at once (default 1). |
| 4 | Hand-off | Backend → AI service | Bytes posted with `Authorization: Bearer <token>`. |
| 5 | Read the document | AI service | Native PDF text where a page has it, Tesseract OCR where it does not, plus the e-invoice QR if there is one. Words come with page positions. |
| 6 | Deterministic fast-path | AI service | For all-text PDFs, rules read the header, the line-item table and the totals; a strict gate accepts or declines the result. |
| 7 | LLM fallback | AI service + Ollama | If the fast-path declined, the layout text goes to the local model under a fixed JSON schema. |
| 8 | Repair and locate | AI service | Row-level repairs fix typical model slips; each value is found on the page to give it a page number and a bounding box. |
| 9 | Result | AI service | JSON with header fields, line items, engine information, timing and token usage. |
| 10 | Confidence | Backend | Each field gets *verified / high / medium / low* from deterministic cross-checks. |
| 11 | Validation | Backend | All GST, arithmetic and (later) duplicate rules run. |
| 12 | Response | Backend → browser | `fields`, `lineItems`, `extraction` (with confidence) and `validation`. |
| 13 | Duplicate re-check | Browser → Backend | Because the server holds no list of invoices, the browser calls `/sandbox/validate` with the other invoices' keys so duplicate rules can run. |
| 14 | Review and edit | Browser | Every Save re-runs the checks. |
| 15 | Export | Browser → Backend | The invoices are sent; the server builds the workbook and returns it for download. |

### 8.3 Two worked examples

**Example A — a digital GST PDF from an ERP system.**

1. The upload passes the type check and the malware scan.
2. Every page has native text, so no OCR is run. The e-invoice QR (if printed) is decoded from a low-resolution render of the first two pages.
3. The fast-path finds the GSTINs, the header labels, the table header row (with HSN, rate and taxable-value columns), each item row anchored on its 4–8 digit HSN code, and the totals block.
4. The acceptance gate confirms: required fields present, every line has a description and taxable value, the lines add up to the taxable amount (±₹1), and taxable + taxes + round-off equals the grand total (±₹1).
5. Accepted: **no LLM call at all**. The response reports `engine.llm = "deterministic"` and zero tokens. Total time: typically well under a second.

**Example B — a phone photo of a printed invoice.**

1. The image passes the type check and the malware scan. Its EXIF rotation is corrected.
2. The page has no native text, so Tesseract OCR runs on it (and the QR decode runs in parallel).
3. The deterministic path does not apply (it requires every page to be native text), so the layout text is sent to Ollama with the JSON schema.
4. The model's answer is repaired against the OCR words (for example, a line's rate re-read from the printed row if the model invented it), each value is located on the page, and confidence is computed from the checks.
5. Expect OCR misreads on poor photos: the review screen outlines the fields that deserve a second look. Time: from tens of seconds to a few minutes on CPU, depending on the model and the machine.

---

## 9. Step 1 — Reading the document

Implemented in [apps/ai-service/app/document.py](apps/ai-service/app/document.py). The goal of this step is to turn *any* supported file into one common structure:

```python
ReadResult(
    pages=[Page(number, method, text, words=[Word(text, page, bbox), ...]), ...],
    page_count=...,
    qr={...} or None,
)
```

- `method` is `"text"` (native PDF text) or `"ocr"` (Tesseract).
- `text` is the page rebuilt in **visual reading order** (see 9.3).
- Each `Word` has a `bbox` of `(left, top, right, bottom)` as **fractions of the page (0–1, origin top-left)**. Fractions make the highlight overlay independent of zoom level and render resolution.

### 9.1 PDFs

For each page (up to `MAX_PAGES = 10`):

1. Open the page with **pypdfium2** (the Python binding to PDFium, the engine used by Chrome).
2. Extract **native text** character by character, with each character's box, and merge characters into words by whitespace.
3. If the page has fewer than `MIN_TEXT_CHARS = 40` characters of native text, treat it as **scanned**: render it at **300 DPI** and queue it for OCR.
4. For the first `QR_PAGES = 2` pages, render a picture for QR decoding (150 DPI for native-text pages — four times fewer pixels than OCR needs; the 300 DPI OCR image for scanned pages).

Control characters and the PDFium soft-hyphen marker (`U+FFFE`) are cleaned up so they cannot later break the Excel file (XML 1.0 forbids them).

PDFium handles are not thread-safe, so text extraction and rendering stay on the calling thread; Tesseract (an external process) and QR decoding fan out over a thread pool of `OCR_WORKERS` threads.

### 9.2 Images (JPG / PNG)

The image is opened with Pillow, its EXIF orientation is applied (so a sideways phone photo becomes upright), and it is treated as a single scanned page: Tesseract OCR and QR decoding run in parallel. Very large photos are down-scaled so that width × height never exceeds `MAX_PIXELS = 40,000,000`, which also protects against decompression bombs.

### 9.3 OCR with Tesseract

Pages needing OCR are encoded as PNG and piped into the `tesseract` command (`tesseract stdin stdout -l eng tsv`). The TSV output gives, for every recognised word, its text, confidence and pixel box. Words with negative confidence or blank text are dropped. Boxes are converted to page fractions. Lines are re-assembled from Tesseract's own block/paragraph/line numbering. Each OCR call has a 120-second timeout. OCR language is English (`OCR_LANG = "eng"`).

### 9.4 Rebuilding reading order: `layout_text()`

A PDF's internal text order is often *not* the order a human reads. A form can store all the labels first ("Invoice No:", "Invoice Date:") and all the values afterwards, which makes a language model pair the wrong label and value. So for native-text pages the service **rebuilds each page as rows**: words are sorted by vertical centre, grouped into lines, and placed horizontally by their x-position on a 160-character-wide grid.

Details that matter:

- Words closer than two character-widths are joined with a single space (so a large-font title is not split into `PayGURU      Technosoft`).
- A word whose left edge lines up with a word on a nearby line begins a *column* and is never merged into the previous phrase (so "Billed To" and "Shipped To" names stay separate).

The result is text in which each label sits next to its value and each table row stays on one line — which is also the form the language model finds easiest to read.

### 9.5 The e-invoice QR code

For e-invoices, the government portal prints a signed QR code. The reader decodes barcodes with **zxing-cpp**, tries each candidate, and parses those that look like the portal's format: a three-part JWT whose payload `data` holds the invoice summary. From it the service takes:

| QR key | Extracted field |
|---|---|
| `SellerGstin` | `supplier_gstin` |
| `BuyerGstin` | `buyer_gstin` |
| `DocNo` | `invoice_number` |
| `Irn` | `irn` |
| `DocTyp` (`INV`/`CRN`/`DBN`) | `document_type` |
| `DocDt` | `invoice_date` |
| `TotInvVal` | `grand_total` |

A malformed or unrelated QR is silently ignored — a damaged code must never stop extraction. QR values **override** whatever the rules or the model produced and are labelled `source: "qr"`, which the confidence step turns into **verified**.

> The QR's signature is **not** verified against the government's public key (this is a documented shortcut in the code). The values are trusted as "read from a QR", not as "cryptographically verified".

### 9.6 Limits

| Limit | Value | Why |
|---|---|---|
| Pages read per document | 10 | Bounds OCR and model time. |
| Native text threshold | 40 characters | Below this a page is treated as scanned. |
| OCR resolution | 300 DPI | Good Tesseract accuracy. |
| Maximum pixels | 40 million | Memory safety, decompression-bomb protection. |
| OCR timeout | 120 s per page | A stuck process cannot hold a worker forever. |
| Upload size | 20 MB (backend), 25 MB (AI service and Nginx) | Layered limits; the backend's is the tightest. |

If a document yields no text at all (no native text and OCR found nothing), the service raises `UnreadableDocument`, which becomes a `422` — retrying the same file will not help.

---

## 10. Step 2 — Extraction: the deterministic fast-path

Implemented in [apps/ai-service/app/deterministic.py](apps/ai-service/app/deterministic.py).

### 10.1 Purpose

Most invoices that businesses receive from other businesses are **digital PDFs generated by software**. Their text and layout are regular enough to be read with rules. Doing so is:

- **Fast** — well under a second, no model load.
- **Deterministic** — the same file always gives the same answer.
- **Cheap** — no GPU, little CPU.
- **Verifiable** — values come straight from the page, with exact positions.

The fast-path is allowed to say "I am not sure" by returning nothing. Whenever it does, the document falls through to the language model. **A wrong confident answer is worse than a slow correct one**, so the gate is strict.

### 10.2 When it applies

Only when *every* page was read from native text. Any OCR page (a scan, a photo) disqualifies the document immediately. Setting `FAST_PATH=false` disables it entirely (useful for testing the LLM path).

### 10.3 What it reads, and how

| Item | Method |
|---|---|
| **Document type** | `credit_note` / `debit_note` if those words appear in the top 1,200 characters, otherwise `invoice`. |
| **GSTINs** | A regular expression for the GSTIN layout, de-duplicated in reading order. The first is the supplier, the second the buyer. |
| **Invoice number** | A labelled-value search ("Invoice No: …"). |
| **Invoice date, due date** | Labelled search; many formats parsed (`17-03-2026`, `17/03/26`, `17-Mar-2026`, …) and normalised to `YYYY-MM-DD`. |
| **PO number, place of supply** | Labelled search ("PO Number", "P.O. No", "Buyer's Order No", "Place of Supply"). |
| **Amount in words** | A pattern for "Rupees … Only" / "INR … Only", split on wide gaps so a neighbouring column does not bleed in. |
| **Reverse charge** | "Reverse Charge: Yes/Applicable" → `true`. |
| **Supplier name** | In order of preference: the signature block "For *Supplier Name*" (printed on almost every Indian invoice, searched from the bottom), then the text below a "From" label on page 1, then the line above the supplier GSTIN in the same column. |
| **Buyer name** | The text below a "Billed To" / "Bill To" label, stopping before the next column ("Shipped To", "Invoice No"). |
| **Supplier state** | Only if explicitly printed ("State: Karnataka"). |

> **It never infers.** The state is *not* derived from the GSTIN prefix and the place of supply is *not* guessed. If it is not printed, it is left empty. This rule runs through the whole project.

### 10.4 Reading the line-item table

1. **Group words into visual rows** (words whose vertical centres are close enough share a row).
2. **Find the table header.** A header row must mention `HSN` or `SAC` and at least two of `qty`, `rate`, `taxable`, `amount`, `description`, `total`. The header may span up to three visual rows (for example "CGST" above "Rate / Amount"), and a group header row above can contribute `CGST`, `SGST` or `IGST`.
3. **Record each column's x-centre**: HSN, qty, unit, rate, taxable, GST %, CGST, SGST, IGST, amount. The columns `hsn`, `rate` and `taxable` are mandatory; without them the table is not recognised and the path declines.
4. **Find the footer** — the first row containing "amount in words", "taxable amount", "grand total", "total invoice amount" or "declaration".
5. **Find item rows.** A row is an item if it contains a 4–8 digit number (an HSN/SAC) aligned with the HSN column, *and* a number to its right.
6. **For each item row** build the description (words between the serial number and the HSN column, plus a wrapped line above or below when the row itself holds none; wrapped serial-number lists are skipped), then read quantity, rate, taxable value, GST % and the per-line CGST/SGST/IGST by picking the number **nearest to each column's x-centre** within a tolerance.
7. **Handle an unlabelled summary row** between the last item and the footer (some generators print a totals row without labels).
8. **Read the totals** from labelled footer rows: taxable amount/value, CGST, SGST, IGST, round-off and grand total/total invoice amount/net amount. The rightmost number on the row is taken as the value.

### 10.5 The acceptance gate

After reading, the result is **rejected** (the function returns `None`) unless *all* of these hold:

1. `invoice_number`, `invoice_date`, `supplier_name`, `taxable_amount`, `grand_total` are all present, and at least one line item was read.
2. Every line has a description and a taxable value.
3. The sum of line taxable values equals the header taxable amount within **₹1.00**.
4. Taxable amount + CGST + SGST + IGST + round-off equals the grand total within **₹1.00** — unless the grand total was explicitly labelled as such on the page.

This is deliberately the same arithmetic the validation engine will check later: if the fast-path cannot produce numbers that add up, a language model reading the same text has a better chance than a rule that has already failed to find a consistent reading.

### 10.6 Output

An `InvoiceExtraction` object (the same schema the model fills — see [11.2](#112-the-fixed-schema)), tagged in the final response as `engine.llm = "deterministic"`, `engine.model = "fast-path"`, with zero token usage.

---

## 11. Step 3 — Extraction: the LLM fallback

Implemented in [apps/ai-service/app/extraction.py](apps/ai-service/app/extraction.py) and [apps/ai-service/app/schema.py](apps/ai-service/app/schema.py).

### 11.1 When it runs

The language model is called whenever `try_deterministic_extract` returns nothing:

- the document contains a scanned or photographed page (OCR text);
- or the document is a digital PDF whose layout the rules did not recognise, or whose numbers did not pass the acceptance gate.

### 11.2 The fixed schema

Both the rules and the model produce the same object, defined once with Pydantic (`InvoiceExtraction` plus `LineItem`):

| Header fields | Line-item fields |
|---|---|
| `document_type` (`invoice` / `credit_note` / `debit_note`), `irn`, `ack_number`, `ack_date`, `reverse_charge`, `original_invoice_number`, `supplier_name`, `supplier_gstin`, `supplier_address`, `supplier_state`, `buyer_name`, `buyer_gstin`, `buyer_address`, `place_of_supply`, `invoice_number`, `invoice_date`, `due_date`, `po_number`, `payment_terms`, `currency`, `subtotal`, `discount`, `taxable_amount`, `cgst`, `sgst`, `igst`, `cess`, `other_charges`, `tcs`, `round_off`, `grand_total`, `amount_in_words` | `description`, `hsn_sac`, `quantity`, `unit`, `rate`, `discount`, `taxable_value`, `gst_rate`, `cgst`, `sgst`, `igst`, `cess`, `total` |

The same schema is sent to the model as its required output format (JSON schema constrained decoding) *and* used to validate what comes back, so the two can never drift apart.

### 11.3 What the model is told

A system prompt (currently `PROMPT_VERSION = "v6"`) sets the rules:

- Fill every field whose value is printed on the document.
- Copy values exactly as printed; **never guess**. Use `""` (text) or `0` (numbers) when the document does not show a value.
- Dates as `YYYY-MM-DD`; amounts and quantities as plain numbers (no currency symbols or thousands separators).
- A GSTIN is 15 characters; the supplier issues the invoice, the buyer is billed.
- Company names: copy every word, including suffixes such as "Private Limited"; a name may continue on the next line.
- `gst_pct` is the rate in percent. One `lines` entry per item row; skip subtotal and tax rows.
- `doc_type` is `credit_note` or `debit_note` only when the document says so.
- Output compact JSON on one line.

The user message is the **layout text** of the document (see 9.4), clipped to `MAX_PROMPT_CHARS = 24,000` characters.

### 11.4 Speed-oriented schema design

On a CPU, *writing* the answer takes most of the time (the code notes roughly 90% of extraction time), so the schema sent to the model is trimmed and shaped to minimise output:

| Technique | Effect |
|---|---|
| **Short keys** (`inv_no`, `inv_date`, `supplier`, `buyer`, `taxable`, `qty`, `hsn`, `desc`, `gst_pct`, `lines`, …) | Every key is repeated for every line item; shorter keys mean fewer output tokens. They stay recognisable abbreviations the invoice itself uses, never single letters. |
| **Skipped line fields** (`cgst`, `sgst`, `igst`, `cess`, `total`) | The model is not asked for per-line tax amounts. They are read from the item's printed row afterwards ([13.2](#132-per-line-repairs)), which is faster *and* more reliable than model output. |
| **Skipped header fields** (`supplier_address`, `buyer_address`, `payment_terms`, `supplier_state`, `subtotal`, `discount`) | Verbose and unneeded by validation. Saves roughly 100–130 output tokens. |
| **All other fields required and non-nullable** | With nullable fields the small local model skipped names, GSTINs and totals that were plainly on the page. Forcing a value fixed that; `""` and `0` are converted back to `null` afterwards. |
| **Few optional fields** (at most 7: `irn`, `ack_number`, `ack_date`, `original_invoice_number`, `cess`, `other_charges`, `tcs`) | Many optional keys make llama.cpp's grammar compiler stall for 100+ seconds on CPU, so the optional set is kept deliberately small. |
| **Pre-extracted fields removed** | Values already known (QR fields, the "amount in words" read by a regex) are dropped from the schema so the model does not spend tokens copying them. |

### 11.5 Single call or split mode

- **Single call (default).** One request carries the whole document; the model writes the header and all lines.
- **Split mode** (`EXTRACTION_SPLIT=true`). The document is split into *header + totals* text and *line-item batches* of up to `SPLIT_BATCH_ROWS` (20) rows. A header call and one call per batch run concurrently (up to `EXTRACTION_WORKERS`) and the pieces are merged. This helps with long item tables, but only gives real parallelism if Ollama itself serves requests in parallel (`OLLAMA_NUM_PARALLEL` on the host).

### 11.6 After the model answers

The raw JSON is parsed by `from_llm`, which maps short keys back to long names, converts the `""`/`0` placeholders to `null`, and validates against the Pydantic model. Then the shared post-processing in the next sections applies. If Ollama cannot be reached the service raises `LlmUnavailable` → HTTP `503`, which the backend reports to the user as a retryable `502`.

---
## 12. The role of Ollama

### 12.1 What Ollama is

[Ollama](https://ollama.com) is a small program that downloads open-source large language models and serves them over a local HTTP API (default `http://localhost:11434`). It handles model loading, quantisation, memory management and — importantly for this project — **structured output**: you can give it a JSON schema and it forces the model to produce JSON that matches it.

### 12.2 What it does in this project

Ollama hosts **`qwen2.5:3b`** (configurable with `LLM_MODEL`) and acts as the **fallback reader**. It reads the layout text of documents the rules could not handle and returns the invoice fields as JSON.

It is **not** the main path. It is used for:

| Input | Why the rules cannot handle it | What happens |
|---|---|---|
| Scanned PDF (no text layer) | The words come from OCR, which is noisy, and the fast-path requires native text. | Tesseract → layout text → Ollama |
| Phone photo / scan image (JPG, PNG) | Same. | Tesseract → layout text → Ollama |
| A digital PDF with an unusual layout | The table header was not recognised, or the numbers failed the acceptance gate. | Ollama on the native text |

### 12.3 What it is *not* used for

- **Validation.** Every GST rule, every arithmetic check and every duplicate check is plain code. The model never decides whether an invoice is correct.
- **Confidence.** The model's own confidence is never consulted. Confidence is derived from cross-checks.
- **Locating values.** Positions come from the document's words, not from the model.
- **Anything with internet access.** The model runs locally; no invoice text is sent to a third party.

### 12.4 Why a local model

| Reason | Detail |
|---|---|
| **Privacy** | Invoices contain supplier and buyer names, GSTINs, amounts and bank details. They never leave the machine. |
| **Cost** | No per-invoice API charges, no rate limits. |
| **Predictability** | `temperature: 0` and a pinned model version give repeatable behaviour. |
| **Offline use** | Works without an internet connection once the model is downloaded. |

The trade-off is speed and capability: a small model on a CPU is slower and less accurate than a large hosted model. That is exactly why the design **limits** what the model is trusted with — see [section 13](#13-step-4--repairs-and-locating-every-value-on-the-page) (repairs), [15](#15-step-5--confidence-scoring) (confidence) and [16](#16-step-6--the-validation-engine) (validation).

### 12.5 How the AI service talks to Ollama

For each model call the service sends `POST {OLLAMA_URL}/api/chat` with:

```json
{
  "model": "qwen2.5:3b",
  "messages": [
    { "role": "system", "content": "<system prompt>" },
    { "role": "user",   "content": "<layout text, max 24,000 chars>" }
  ],
  "format": { "...JSON schema derived from the Pydantic model..." },
  "stream": false,
  "keep_alive": "30m",
  "options": { "temperature": 0, "num_ctx": 4096, "num_thread": 0 }
}
```

| Setting | Why |
|---|---|
| `format` = schema | Forces valid JSON in exactly the expected shape (constrained decoding). |
| `temperature: 0` | Deterministic, no creative variation. |
| `keep_alive: 30m` | Keeps the model in memory between invoices. Loading it costs tens of seconds to minutes on CPU. |
| `num_ctx: 4096` (constant) | **Kept constant across calls on purpose.** Changing the context size between requests makes Ollama reload the model (about 60–140 s on CPU). |
| `num_thread` (0 = automatic) | Set it to your physical core count to tune CPU speed. |
| `stream: false` | One complete response, with timing statistics. |

The reply's statistics are turned into a `usage` record that is returned with every extraction and shown in the eval tool:

| Field | Meaning |
|---|---|
| `inputTokens` / `outputTokens` | Tokens read / written. |
| `loadMs` | Time Ollama spent loading the model into memory (large on a cold start). |
| `readMs` | Time spent processing the prompt. |
| `writeMs` | Time spent generating the answer — the dominant cost on CPU. |
| `llmMs` | Total model time. |
| `durationMs` | Total extraction time in the AI service, including reading and OCR. |

### 12.6 Behaviour when Ollama is missing or slow

| Situation | Result |
|---|---|
| Ollama is not running | Scans and photos fail with a retryable error ("AI could not read this invoice right now"); digital PDFs on the fast-path **keep working**. |
| Model not pulled | Ollama returns an error; same as above. |
| First request after idle | Includes `loadMs` (model loading) — noticeably slower. |
| Model takes longer than `LLM_TIMEOUT_S` (600 s) | The call fails and is reported as retryable. |
| Several invoices queued | The backend queues them (see [20.3](#203-queue-and-per-visitor-limits)); the UI shows how many are ahead. |

### 12.7 Choosing and swapping the model

`LLM_MODEL` accepts any Ollama model that supports structured output. The shipped default `qwen2.5:3b` is a compromise that runs on a laptop CPU. A larger model (for example `qwen2.5:7b`, which the earlier on-premise documentation assumed) will be more accurate on messy scans and slower. After changing the model or the prompt, **re-run the [eval](#27-tests-ci-and-the-accuracy-eval)** to measure the effect — without `--reuse`, because cached results belong to the old model.

> Note: some comments in the AI service source mention a "7B model"; they predate the switch to the 3B default. The behaviour they describe (small local models skip optional fields; small models invent a rate or amount occasionally) applies at least as much to the 3B model, which is why the repair step in the next section exists.

### 12.8 Should I install Ollama?

- **Only digital PDFs?** You can skip it. The fast-path handles them and the app works fully for those files.
- **Scans, photos or unusual layouts?** Install it. Without it those uploads fail.
- **No Ollama, just want to try the UI?** Use the 12 built-in samples: **Open** needs no AI at all.

---

## 13. Step 4 — Repairs and locating every value on the page

After the rules or the model have produced values, the AI service runs shared post-processing (the end of `extract()` in [extraction.py](apps/ai-service/app/extraction.py)). This is where "never invent a value" is enforced in practice.

### 13.1 Defaults

- If `currency` is empty it becomes `INR`.
- `amount_in_words` found by regex is used when the model left it empty.
- QR values replace model/rule values (`source: "qr"`).

### 13.2 Per-line repairs

Small models occasionally *invent* a line's rate or amount even though the printed row is in their input (for example `9000` for a printed `7,950.00`, or a quantity equal to the HSN code). `repair_lines` / `repair_line` use the page's own words to correct this:

1. **Find the item's row.** The row is located through the item's HSN code if it is printed once; if the code repeats (two items sharing an HSN) or was misread, through the item's taxable value, if exactly one row prints it. If the row cannot be identified unambiguously, **nothing is repaired** — a wrong "fix" is worse than none.
2. **Re-derive quantity × rate = taxable value.** Unless quantity, rate and taxable value are all printed on the row *and* consistent, search the row's numbers for a triple `(a, b, c)` with `a × b ≈ c` (±₹1), preferring the largest product and the leftmost rate. (Largest-first avoids mistaking *serial number × quantity = GST rate* for the real triple.) If all three were printed, the printed taxable value is kept — only a quantity and rate that make it up are taken, so a supplier's genuine arithmetic error is **left for the checks to flag**, not silently corrected.
3. **Put the HSN back.** If the model wrote the row's HSN code into `quantity`, the real quantity is restored and the code returned to `hsn_sac`.
4. **Read the line's taxes from the row.** If the row shows *half* of `taxable × rate%` it is CGST + SGST; if it shows the *whole* amount it is IGST (or, when the header says the supply is intra-state, the rate was the per-component one, so CGST and SGST). The line total is filled when the row shows taxable + tax. Nothing is filled from a guess.
5. **Drop a duplicated row.** An item identical to the one before it is removed when its HSN is printed only once on the page.
6. **Single-line invoices with no per-line tax** inherit the header taxes as the line's taxes.

Header context steers the choice: if the header has CGST but no IGST (or the reverse), line taxes are filed accordingly, which stops a printed `5,850` next to `9%` from being filed as IGST.

### 13.3 Completing wrapped company names

A company name that wraps in its box ("CLEAN SOLAR POWER (TUMKUR)" over "PRIVATE LIMITED") reaches the model as two lines, and it tends to keep only the first. `complete_name` finds the name on the page and, **only** if the line directly below starts at the same left edge, is short (at most four words) and ends in a company suffix (Private/Pvt Limited/Ltd, Limited, LLP), appends it. An address line is never added.

### 13.4 Locating each value on the page

`locate(name, value, words)` searches the page words for each value and returns the union bounding box:

- **Numbers** — the first word that parses to the same number (±0.005). Numbers with fewer than three digits (a quantity of 1, an 18% rate) are *not* matched, because they appear everywhere and a match would prove nothing.
- **Text** — normalised (lower-cased, punctuation removed) and matched across a *run* of consecutive words on the same page, so multi-word names are found as one box.
- **Dates** — the ISO value is tried in several printed formats (`17/03/2026`, `17-Mar-2026`, `17 March 2026`, `17/03/26`, `17-Mar-26`, `2026-03-17`, `17/3/2026`).
- **Short values** (under three characters, such as units "MT", "KG") must match a *whole* word.

The result is `page` and `bbox` for each value. A value the model returned but that **cannot be found on the page** has no box — and that is precisely what the confidence step treats as suspicious.

### 13.5 Source tags

Every field is tagged with where it came from:

| `source` | Meaning |
|---|---|
| `qr` | Decoded from the e-invoice QR code. |
| `text` | Found on a page read from native PDF text. |
| `ocr+llm` | Found on, or defaulted for, an OCR page. |
| `null` | The field has no value. |

---

## 14. The extraction response, field by field

The AI service returns this structure from `POST /internal/v1/extract-invoice` (shortened):

```json
{
  "engine": {
    "text": ["text"],
    "llm": "deterministic",
    "model": "fast-path",
    "promptVersion": "v6"
  },
  "pageCount": 1,
  "pagesRead": 1,
  "qrFound": false,
  "header": {
    "supplier_name":  { "value": "Copperleaf Office Supplies Pvt Ltd", "source": "text", "page": 1, "bbox": [0.071, 0.052, 0.481, 0.071] },
    "supplier_gstin": { "value": "29AACCC5590D1Z4", "source": "text", "page": 1, "bbox": [0.071, 0.081, 0.318, 0.095] },
    "invoice_number": { "value": "CL-2026-0871",     "source": "text", "page": 1, "bbox": [0.612, 0.118, 0.744, 0.131] },
    "invoice_date":   { "value": "2026-03-17",       "source": "text", "page": 1, "bbox": [0.612, 0.135, 0.703, 0.148] },
    "grand_total":    { "value": 12980.0,           "source": "text", "page": 1, "bbox": [0.801, 0.612, 0.905, 0.626] },
    "po_number":      { "value": null, "source": null, "page": null, "bbox": null }
  },
  "lineItems": [
    {
      "description":   { "value": "A4 copier paper 75 GSM", "source": "text", "page": 1, "bbox": [0.071, 0.301, 0.265, 0.314] },
      "hsn_sac":       { "value": "4802", "source": "text", "page": 1, "bbox": [0.31, 0.301, 0.352, 0.314] },
      "quantity":      { "value": 50.0 },
      "taxable_value": { "value": 11900.0 }
    }
  ],
  "usage": { "inputTokens": 0, "outputTokens": 0, "llmMs": 0, "loadMs": 0, "readMs": 0, "writeMs": 0, "durationMs": 412 }
}
```

(The values above are illustrative of the *shape*; every field is an object `{ value, source, page, bbox }`.)

| Key | Meaning |
|---|---|
| `engine.text` | Which readers were used across pages: `["text"]`, `["ocr"]` or both. |
| `engine.llm` / `engine.model` | `deterministic` / `fast-path`, or `ollama` / the model name. |
| `engine.promptVersion` | Version of the prompt and schema logic; bump it when behaviour changes so eval results are comparable. |
| `pageCount` / `pagesRead` | Pages in the file vs pages actually read (capped at 10). |
| `qrFound` | Whether an e-invoice QR was decoded. |
| `header.*` | One object per header field. |
| `lineItems[]` | One object of field objects per line. |
| `usage` | Token counts and timings (see [12.5](#125-how-the-ai-service-talks-to-ollama)). |

The **backend** then adds `confidence` and `validation` and flattens plain values into `fields` and `lineItems` (see [23](#23-api-reference)).

---

## 15. Step 5 — Confidence scoring

Implemented in [apps/backend/src/modules/invoices/confidence.js](apps/backend/src/modules/invoices/confidence.js). **Confidence is derived from checks — never from the model's opinion.**

### 15.1 The four levels

| Level | Meaning |
|---|---|
| **verified** | The value was decoded from the e-invoice QR code. |
| **high** | Found on the page *and* confirmed by an independent cross-check. |
| **medium** | Found on the page (it has a bounding box) but not independently confirmed. |
| **low** | Not found on the page (no bounding box), or a cross-check failed. |
| *(none)* | The field is empty. Defaults that need no evidence (`currency = INR`, `reverse_charge = false`) also get no level, instead of a false "low". |

### 15.2 The algorithm

1. **Start from the source.** `qr` → verified; has a bounding box → medium; otherwise → low.
2. **Apply cross-checks.** Each check *raises* the fields it covers by one level on success (`low → medium`, `medium → high`) and sets them to `low` on failure. `verified` is never changed.

| Cross-check | Fields it covers | Pass condition |
|---|---|---|
| **GSTIN validity** | `supplier_gstin`, `buyer_gstin` | Valid format and check digit → keeps its level; invalid → `low`. (Matching a known vendor or company GSTIN would raise it to `high`; the sandbox has neither, so this branch is inactive here.) |
| **Line arithmetic** | each line's `quantity`, `rate`, `taxable_value` | quantity × rate − discount ≈ taxable value (±₹1) |
| **Line tax** | each line's `gst_rate`, `igst`, `cgst`, `sgst` | taxable value × GST % ≈ the line's tax (±₹1) |
| **Lines vs header taxable** | header `taxable_amount` and every line's `taxable_value` | Line taxables sum to the header taxable amount (±₹1) — only checked when *every* line has a taxable value |
| **Grand total** | `taxable_amount`, `cgst`, `sgst`, `igst`, `cess`, `other_charges`, `tcs`, `round_off`, `grand_total` | Sum of the parts ≈ grand total (±₹1) |
| **Amount in words** | `grand_total`, `amount_in_words` | The words (Indian numbering, lakh/crore, paise) parse to a number equal to the grand total (±₹0.01) |

3. **`lowCount`** — the total number of low-confidence values is returned for quick scanning.

### 15.3 Why this is meaningful

A single field read from the page is only "medium": text was found, but nothing proves it is the *right* text. A grand total that equals the sum of its parts **and** matches the amount in words is very unlikely to be a coincidence, so those fields rise to "high". A model that invents a number leaves a trail: it cannot be found on the page (no box → low) and usually breaks an arithmetic check (→ low).

The eval harness reports accuracy **by evidence** (QR / found on page / not found) so you can verify that "found on the page" really does mean "usually correct" for your own invoices.

### 15.4 What the UI does with it

- Each field card shows a badge: *Verified, High, Medium, Low* — or *Edited* once you have changed it.
- Medium, low and failing fields get a marigold ring.
- The summary ring at the top of the review panel shows the percentage of fields that are *high or verified* and how many fields, lines and failed checks still need a look.

### 15.5 Amount in words

`wordsToNumber` converts text such as *"Rupees Two Lakh Twenty Two Thousand Seventy Six and Fifty Paise Only"* to `222076.50`. It understands units, teens, tens, *hundred*, *thousand*, *lakh/lakhs/lac/lacs*, *crore/crores*, *million*, and an "… and N Paise" tail. It returns `null` when it cannot parse, in which case the check is simply skipped.

---

## 16. Step 6 — The validation engine

Implemented in [apps/backend/src/modules/validations/engine.js](apps/backend/src/modules/validations/engine.js). It is a **pure function**: `validateInvoice(context)` takes the invoice, its lines, the date, and the duplicate candidates, and returns results. No database or network is involved.

### 16.1 Result model

Each rule has an ID and a default severity and returns **issues**, an empty list (the rule applied and passed), or `null` (the rule does not apply to this invoice). The engine reports:

```json
{
  "results": [
    { "ruleId": "BASIC.REQUIRED", "severity": "passed" },
    { "ruleId": "ARITH.TOTAL", "severity": "failed", "field": "grand_total",
      "message": "Taxable amount + taxes + charges + round-off does not equal the grand total",
      "expected": "11800.00", "actual": "12000.00" },
    { "ruleId": "TAX.SLAB", "severity": "warning", "field": "line 2 · gst_rate",
      "line": 2, "message": "Not a standard GST rate", "actual": "17%" }
  ],
  "failed": 1,
  "warnings": 1
}
```

- **failed** — something is wrong and must be fixed or explained.
- **warning** — suspicious but possibly legitimate.
- **passed** — the rule applied and found nothing.

`field` is either a header field name (`grand_total`) or a line reference (`line 2 · gst_rate`); the review screen uses it to jump to the right input.

### 16.2 Constants

| Constant | Value | Meaning |
|---|---|---|
| `TOLERANCE` | ₹1 | Allowed difference for per-line and total comparisons (invoices round to the rupee). |
| `MAX_ROUND_OFF` | ₹0.99 | Largest sensible round-off. |
| `GST_SLABS` | 0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40 | Accepted GST rates. |
| `POSSIBLE_DUPLICATE_DAYS` | 7 | Window for the "possible duplicate" rule. |

All of these are plain constants in the source; the code notes they should become company settings once a pilot accountant confirms the values.

### 16.3 Every rule

#### Basic

| Rule | Severity | What it checks |
|---|---|---|
| `BASIC.REQUIRED` | failed | `invoice_number`, `invoice_date`, `supplier_name`, `taxable_amount` and `grand_total` must not be empty. |
| `BASIC.DATES` | failed | The invoice date is not in the future (compared in **Indian time**); the due date, if present, is not before the invoice date. |
| `BASIC.GSTIN` | failed | A present supplier or buyer GSTIN must be 15 letters and digits, have a known state code (including legacy codes) and pass the **check-digit test**. An empty supplier GSTIN is only a *warning* (fine for an unregistered supplier). |
| `BASIC.BUYER` | failed | *Skipped in the sandbox* (needs a company GSTIN): billed-to entity matches the company. |
| `BASIC.NUMBERS` | failed | No negative quantity, rate, taxable value or totals — except on **credit notes**. |
| `BASIC.ITEMS` | failed | Line items exist (otherwise a *warning*), and each has a description. |

#### Tax

| Rule | Severity | What it checks |
|---|---|---|
| `TAX.TYPE` | failed | **IGST vs CGST + SGST must match the states.** The supplier's state comes from the supplier GSTIN prefix; the destination from the place of supply (parsed from a code like `24`, or a name like "Gujarat (24)") or, failing that, from the buyer GSTIN. Same state with IGST charged → fail; different states with CGST/SGST → fail. Skipped for reverse-charge invoices and for invoices with no tax charged. |
| `TAX.CGST_SGST` | failed | CGST must equal SGST — in the header and on every line (±₹1). |
| `TAX.LINE` | failed | For each line with a rate, a taxable value and a tax amount: taxable × rate % ≈ the line's tax (±₹1). |
| `TAX.SLAB` | warning | Each line's GST rate is one of the standard slabs. |
| `TAX.REVERSE_CHARGE` | failed | A reverse-charge invoice must not show GST charged by the supplier. |

#### Arithmetic

| Rule | Severity | What it checks |
|---|---|---|
| `ARITH.LINE` | failed | quantity × rate − discount ≈ taxable value on each line. |
| `ARITH.LINES_SUM` | failed | Lines add up to the header: taxable amount, CGST, SGST and IGST. Taxable value is compared only when *every* line has one; tax columns are compared only if at least one line carries them (many invoices print taxes only in the footer). |
| `ARITH.TOTAL` | failed | Taxable amount + CGST + SGST + IGST + cess + other charges + TCS + round-off ≈ grand total. A special message ("Invoices do not match: tax columns are missing or use the wrong tax type…") appears when tax columns are empty but the gap between total and taxable matches a standard GST slab — the signature of an invoice generated with the wrong tax template. |
| `ARITH.ROUND_OFF` | warning | |round-off| ≤ ₹0.99. |
| `ARITH.WORDS` | warning | The amount in words equals the grand total (±₹0.01). Skipped if the words cannot be parsed. |

#### Duplicates

| Rule | Severity | What it checks |
|---|---|---|
| `DUP.IRN` | failed | Another invoice in this visit has the same IRN — an exact duplicate. |
| `DUP.NUMBER` | failed | Same supplier GSTIN, same **normalised** invoice number, same financial year. |
| `DUP.POSSIBLE` | warning | Same supplier, same grand total, dates within 7 days, but a *different* invoice number. |

(See [17](#17-duplicate-detection).)

### 16.4 Reading a failed check

Every failed result carries `expected` and `actual` where meaningful, so the UI can say *"Line items add up to a different taxable amount (expected 118000.00, found 119000.00)"* and not merely "mismatch". The review panel lists issues at the top, sorted *failed* before *warning*; clicking one moves focus to the field.

### 16.5 State and place-of-supply parsing

`stateCodeOf(placeOfSupply)` accepts:

- a two-digit code anywhere in the text (`"24"`, `"Gujarat (24)"`, `"24-Gujarat"`);
- a state name in any case or spacing (`"GUJARAT"`, `"Tamil Nadu"`);
- legacy codes and spellings still printed on invoices (`25 → 26` Daman, `28 → 37` old Andhra Pradesh, `Orissa`, `Pondicherry`, `New Delhi`, …).

The longest matching state name wins, which prevents "Dadra and Nagar Haveli" being read as a shorter name.

### 16.6 GSTIN check digit

[apps/backend/src/utils/gstin.js](apps/backend/src/utils/gstin.js) validates the format `NN AAAAA NNNN A N Z N` and computes the check character: for each of the first 14 characters take its index in `0-9A-Z`, multiply by 1 (even positions) or 2 (odd positions), add the quotient and remainder of dividing by 36, sum everything, and the check character is `CHARS[(36 − sum mod 36) mod 36]`. A single mistyped character is caught with high probability.

---

## 17. Duplicate detection

The server holds no list of invoices, so duplicates are checked **against the other invoices in the same browser tab**, supplied by the browser.

### 17.1 How the browser supplies them

`useSandbox` ([sandbox.js](apps/frontend/src/services/sandbox.js)) sends, with every `/sandbox/validate` call, a list of lightweight "keys" for the *other* invoices only: `id`, `invoice_number`, `irn`, `supplier_gstin`, `grand_total`, `invoice_date`. No files and no AI output travel — just those six fields. After an upload finishes, the checks run once more with this list, because the first server response had nothing to compare against.

### 17.2 The three duplicate rules

| Rule | Condition |
|---|---|
| **Exact (`DUP.IRN`)** | Same IRN on both. |
| **Same number (`DUP.NUMBER`)** | Same supplier GSTIN **and** same normalised invoice number **and** same financial year. |
| **Possible (`DUP.POSSIBLE`)** | Same supplier GSTIN and same grand total, dates within 7 days, but a *different* normalised number. |

### 17.3 Invoice-number normalisation

`INV/0042-a` and `inv 42 A` are the same number. The normaliser upper-cases, splits on spaces and `/ - _ .`, strips leading zeros per segment and after letters (`27/0412` = `27 412`, `INV0042` = `INV42`), and joins what is left. This makes the comparison robust to the way OCR and humans retype numbers.

### 17.4 Financial year

April–March: `2026-12-05` → `2026-27`; `2026-02-10` → `2025-26`. Two invoices with the same number from the same supplier in *different* financial years are not duplicates.

### 17.5 Try it

Open both **Copperleaf Office Supplies** and **Copperleaf resent copy (duplicate)** from the sample gallery. The second one is flagged as a duplicate of the first.

---

## 18. Review and correction in the browser

Implemented mainly in [ReviewPanel.jsx](apps/frontend/src/components/ReviewPanel.jsx), [DocumentViewer.jsx](apps/frontend/src/components/DocumentViewer.jsx) and [InvoiceDetailPage.jsx](apps/frontend/src/pages/invoices/InvoiceDetailPage.jsx).

### 18.1 Field groups

| Group | Fields |
|---|---|
| **Supplier** | name, GSTIN, address, state |
| **Buyer** | name, GSTIN, address, place of supply |
| **Invoice** | document type, invoice number, invoice date, due date, PO number, payment terms, currency, reverse charge, IRN, ack number, ack date, original invoice number |
| **Taxes and totals** | subtotal, discount, taxable amount, CGST, SGST, IGST, cess, other charges, TCS, round-off, grand total, amount in words |
| **Line items** | description, HSN/SAC, quantity, unit, rate, discount, taxable value, GST %, CGST, SGST, IGST, cess, total |

### 18.2 Highlighting where a value came from

Focusing any field calls `onHighlight(extracted)` with the field's `{ page, bbox }`. The viewer switches to that page and draws a marigold rectangle over the box, scrolling only its own pane so the rest of the app never jumps sideways. Because boxes are fractions of the page, the rectangle lines up at any zoom (50%–400%) and for both PDFs and images.

### 18.3 Editing and saving

- Dates use a date picker, numbers a decimal input (commas, `₹` and spaces are tolerated when saving), the document type a drop-down and *reverse charge* a checkbox.
- Edits are held as a draft. **Unsaved changes** is shown, and leaving the invoice asks for confirmation.
- **Save** (button or **Ctrl+S**) converts the draft to typed values, calls `/sandbox/validate` with the visit's other invoices, and stores the new values and fresh check results. The activity trail records "Edited — N field(s) changed; M failed check(s)".
- Server-side validation errors from Zod are shown inline.

### 18.4 Recalculate totals

Fills `taxable_amount` from the sum of line taxable values (when every line has one), fills each of CGST/SGST/IGST/cess from the line sums where lines carry them, then sets `grand_total` to the sum of taxable, taxes, cess, other charges, TCS and round-off. It changes the draft only; **Save** then re-runs the checks.

### 18.5 What counts as "editable"

An invoice is editable while its status is *Needs review* and it has not been exported. After export it is read-only. A *Failed* invoice shows its error and a *Try again* button that re-sends the stored file.

### 18.6 Statuses

| Status | Meaning |
|---|---|
| **Processing** | The file has been sent and is being read (or waiting in the queue). |
| **Needs review** | Read and checked; ready for you to review, edit and export. |
| **Failed** | Reading failed (unreadable file, scanner rejected, AI unavailable); shows the reason and a retry button. |
| **Exported** | Included in an Excel export (shown as its own status; internally *Needs review* plus an `exportedAt` timestamp). |

> Earlier phases of the project planned a full approval workflow (submit, approve, reject, revise). The sandbox keeps the activity trail component, but no approval step exists today: the visitor reviews, edits and exports.

---

## 19. Excel export

Implemented in [apps/backend/src/modules/exports/excel.js](apps/backend/src/modules/exports/excel.js) with ExcelJS.

### 19.1 How it is triggered

On the **Exports** page, **Export and download** sends every invoice that has been read and not yet exported (`fields`, `lineItems`, `revision`, and an approval date if any) to `POST /api/v1/sandbox/export`. The server builds the `.xlsx`, returns it, keeps nothing, and the browser downloads it as `invoices-YYYY-MM-DD-<id>.xlsx`. Earlier exports stay in browser memory so you can download them again before refreshing.

### 19.2 The workbook

Two sheets with frozen header rows and auto-filters:

**Invoices** — one row per invoice: invoice number, invoice date, document type, supplier name, supplier GSTIN, buyer GSTIN, place of supply, reverse charge (Yes/No), PO number, due date, taxable amount, CGST, SGST, IGST, cess, other charges, TCS, round-off, grand total, currency, IRN, revision, and the invoice ID. (The template also contains *Vendor*, *Vendor code*, *Purchase ledger*, *Approved by* and *Approved on* columns reserved for the full product; in the sandbox they are blank.)

**Line items** — one row per item, linked to its invoice by invoice number, supplier GSTIN and invoice ID: line number, description, HSN/SAC, quantity, unit, rate, discount, taxable value, GST %, CGST, SGST, IGST, cess, total.

### 19.3 Accountant-friendly details

- **Real numbers and real dates.** Amounts are numeric cells formatted `#,##0.00`, dates are date cells formatted `dd-mm-yyyy` (written at UTC midnight so the day never shifts with the server's time zone). You can filter, sum and build PivotTables without cleaning the file.
- **No formulas.** Every value is written as a plain cell, so extracted text such as `=HYPERLINK(...)` can never execute as an Excel formula.
- **Invalid XML characters are stripped** (control characters and `U+FFFE`/`U+FFFF`), so Excel never discards the string table when opening the file.
- Limits: 1 to 200 invoices per export, up to 500 lines per invoice.

---
## 20. Backend internals

The backend ([apps/backend](apps/backend)) is a small, **stateless** Express 5 application written as ES modules. It has no database driver, no session store and no queue library.

### 20.1 Assembly and dependency injection

[src/server.js](apps/backend/src/server.js) builds the real collaborators and starts the HTTP server; [src/app.js](apps/backend/src/app.js) builds the Express app from collaborators passed in:

```js
createApp({ extract, scanFile })   // extract: AI-service client, scanFile: malware scanner or null
```

Routes read them from `app.locals`. Production passes the real AI client and ClamAV scanner; the tests pass fakes, which is why the whole backend can be tested without Docker, ClamAV, Python or Ollama.

Startup rules in `server.js`:

- `AI_SERVICE_URL` and `AI_SERVICE_TOKEN` are required; the process refuses to start without them.
- If `CLAMAV_HOST` is set, scanning is on. If it is not set, the process **refuses to start** unless `MALWARE_SCAN=disabled` is set explicitly (and then prints a warning). Scanning can therefore never be skipped by accident.
- `server.requestTimeout` is set to the AI timeout plus 60 seconds, so Node does not cut off a long upload request while the model is still working; `headersTimeout` is 60 seconds.

[src/app.js](apps/backend/src/app.js) also sets `trust proxy` to `loopback, uniquelocal` (the backend sits behind Nginx on a private network, and the real client IP is needed for per-visitor limits), disables `x-powered-by`, parses JSON bodies up to 5 MB, and adds `Cache-Control: no-store` to every response (responses carry invoice data and must never be cached).

### 20.2 Modules

| Module | File(s) | Purpose |
|---|---|---|
| **sandbox** | `modules/sandbox/routes.js` | The four sandbox endpoints; orchestrates type check → scan → queue → extract → score → validate. |
| | `modules/sandbox/aiClient.js` | HTTP client for the AI service. |
| | `modules/sandbox/limits.js` | In-memory queue and per-visitor limits. |
| **documents** | `fileType.js` | Magic-byte type detection. |
| | `scanner.js` | ClamAV `INSTREAM` client over a TCP socket (no dependency). |
| **invoices** | `fields.js` | The single definition of every editable field (type + Zod schema), plus `fromExtraction`, `financialYear` and `normaliseInvoiceNumber`. |
| | `confidence.js` | Confidence scoring and `wordsToNumber`. |
| **validations** | `engine.js` | All GST/arithmetic/duplicate rules, state tables, `validateInvoice`. |
| **exports** | `excel.js` | The Excel workbook builder. |
| **utils** | `gstin.js` | GSTIN format and check-digit validation. |
| **middleware** | `errors.js` | `HttpError` and the error handler. |
| **config** | `index.js` | Reads environment variables once. |

### 20.3 Queue and per-visitor limits

A local model reads one invoice at a time, and an open endpoint must not let one visitor monopolise it. [limits.js](apps/backend/src/modules/sandbox/limits.js) implements an in-memory limiter (`createLimiter`):

| Rule | Default | Failure |
|---|---|---|
| Concurrent reads | `SANDBOX_CONCURRENCY` (default 1) | Excess uploads wait in a FIFO queue. |
| Invoices in flight per visitor (by IP) | 1 | `429` — "Your previous invoice is still being read. Wait for it to finish." |
| Invoices per visitor per hour | 20 | `429` — "…reads up to 20 invoices per hour per visitor. Try the sample invoices meanwhile." |
| Maximum waiting | 10 | `503` — "The sandbox is busy reading other invoices…" |

`GET /api/v1/sandbox/status` returns `{ running, waiting }` — the UI polls it every 3 seconds while an invoice is processing and tells you when others are queued ahead of you. The queue holds only *callbacks*, never files: an upload's bytes are held by its own request until its turn comes.

> **Known shortcut.** Counters live in process memory, so they reset when the backend restarts and assume a single backend instance. A shared store would be needed for several instances.

### 20.4 The AI-service client

[aiClient.js](apps/backend/src/modules/sandbox/aiClient.js) posts the bytes to `{AI_SERVICE_URL}/internal/v1/extract-invoice` with `Authorization: Bearer <token>` and the file's MIME type. It uses Node's `http`/`https` modules directly instead of `fetch`, because `fetch` abandons a request after about five minutes without response headers — much shorter than the configured timeout, and a busy CPU-only model can take longer than that.

| AI-service status | Backend behaviour |
|---|---|
| `2xx` | The JSON is returned. |
| `422` (document unreadable) | An error named `UnrecoverableError` with the message "Could not read the document: …" → surfaced as HTTP `422`. |
| Any other non-2xx (for example `503` model down) | Generic error → surfaced as `502` "The AI could not read this invoice right now. Try again in a minute." |
| No answer within `AI_SERVICE_TIMEOUT_MS` | An error "AI service did not answer within N s" → `502`. |

Error messages never contain invoice content; the failure is logged by message only.

### 20.5 Error handling

[errors.js](apps/backend/src/middleware/errors.js) gives every failure the same JSON shape:

| Cause | HTTP | Body |
|---|---|---|
| Zod validation failure | 400 | `{ "error": "Invalid request", "details": [{ "path": "invoice.fields.grand_total", "message": "…" }] }` |
| Malformed JSON | 400 | `{ "error": "Malformed JSON" }` |
| `HttpError(status, message)` | status | `{ "error": message }` |
| Upload over the size limit | 413 | `{ "error": "File is too large" }` |
| Anything unexpected | 500 | `{ "error": "Internal server error" }` (details are logged, never sent) |

If the malware scanner cannot be reached, the scan promise rejects and the request ends in the generic `500`; the upload is **not** processed. This is the "fail closed" behaviour.

### 20.6 Field definitions (`fields.js`)

One table, `HEADER_FIELDS`, and one, `ITEM_FIELDS`, define every field's **type** (`text`, `amount`, `quantity`, `percent`, `date`, `bool`, `enum`) and its **Zod schema** (maximum lengths, numeric ranges, ISO dates). Three things read it:

1. the edit/validate API (`headerPatchSchema`, `itemSchema`);
2. the conversion of extraction output to plain values (`fromExtraction`);
3. the validation engine (to build blank invoices).

`fromExtraction` is forgiving by design: a value that does not fit its type is **dropped to `null`** rather than failing the whole invoice, so one bad AI value never blocks the rest (validation then reports the missing field). It also trims over-long text and rounds GST percentages to three decimals, because small models sometimes emit float noise such as `12.000000000000002` that would fail the slab check.

Blank strings from the UI become `null`: "not on the invoice".

### 20.7 Tests

See [27](#27-tests-ci-and-the-accuracy-eval). The backend suite uses Node's built-in `node:test` runner.

---

## 21. AI service internals

The AI service ([apps/ai-service](apps/ai-service)) is a FastAPI application with a deliberately small surface.

### 21.1 Endpoints and auth

| Endpoint | Purpose |
|---|---|
| `GET /internal/v1/health` | Returns `{ "status": "ok" }`. No token needed. |
| `POST /internal/v1/extract-invoice` | Body = the raw document bytes (max 25 MB). Requires `Authorization: Bearer <AI_SERVICE_TOKEN>`. Returns the extraction JSON of [section 14](#14-the-extraction-response-field-by-field). |

- The token comparison uses `hmac.compare_digest` (constant time).
- The module **refuses to start** unless `AI_SERVICE_TOKEN` has at least 32 characters, so the endpoint can never be accidentally open.
- OpenAPI docs and Swagger UI are disabled (`docs_url=None`, `redoc_url=None`, `openapi_url=None`).
- Extraction runs in a thread pool (`run_in_threadpool`) because OCR and model calls block for seconds to minutes and must not freeze the event loop.

| Error | HTTP | Meaning |
|---|---|---|
| `UnreadableDocument` | 422 | The document cannot be read; retrying will not help. |
| `LlmUnavailable` | 503 | Ollama is down or the call failed; retry later. |
| Missing / wrong token | 401 | |
| Empty body or over 25 MB | 400 | |

### 21.2 Modules

| File | Purpose |
|---|---|
| `app/main.py` | FastAPI app, token check, error mapping. |
| `app/document.py` | Reading PDFs and images: native text, rendering, Tesseract OCR, QR decoding, `layout_text`. |
| `app/deterministic.py` | The rule-based fast-path (`try_deterministic_extract`). |
| `app/extraction.py` | The pipeline `extract()`, the Ollama client, prompts, split mode, per-line repairs, name completion, value location. |
| `app/schema.py` | The Pydantic extraction schema and the helpers that shape the model's JSON schema and map short keys back. |

### 21.3 Dependencies

`requirements.txt` is intentionally short:

| Package | Why |
|---|---|
| `fastapi`, `uvicorn` | The web service. |
| `pypdfium2` | PDF text extraction with per-character boxes and page rendering. |
| `pillow` | Image decoding, EXIF rotation, resizing, PNG encoding for OCR. |
| `zxing-cpp` | QR / barcode decoding. |

Pydantic arrives with FastAPI. Tesseract is a system package installed in the Dockerfile (`tesseract-ocr`, English data included). The Ollama call uses only the Python standard library (`urllib`), so there is no model SDK to install.

### 21.4 Container

[apps/ai-service/Dockerfile](apps/ai-service/Dockerfile): `python:3.12-slim`, installs Tesseract with `apt-get`, installs the Python requirements, copies `app/`, drops privileges with `USER nobody`, and starts `uvicorn app.main:app --host 0.0.0.0 --port 8000`.

---

## 22. Frontend internals

The frontend ([apps/frontend](apps/frontend)) is a React 19 single-page app built with Vite and styled with Tailwind CSS 4. Fonts (Bricolage Grotesque for headings, Inter for text) are bundled in `public/fonts`, so the app makes no third-party font requests.

### 22.1 Pages and components

| File | Role |
|---|---|
| `src/main.jsx`, `index.html` | Entry point. |
| `src/app/App.jsx` | App shell: header, navigation, global info-pill toggle, "Clear sandbox", page switching by state, leave-page warning. |
| `src/pages/dashboard/DashboardPage.jsx` | Welcome screen and live summary. |
| `src/pages/invoices/InvoicesPage.jsx` | Upload box, sample gallery, invoice list. |
| `src/pages/invoices/InvoiceDetailPage.jsx` | Review screen: viewer + review panel, progress while processing, retry on failure. |
| `src/pages/exports/ExportsPage.jsx` | Export button and earlier exports. |
| `src/components/DocumentViewer.jsx` | pdf.js rendering, image viewer, page nav, zoom, highlight overlay. |
| `src/components/ReviewPanel.jsx` | The editable form, confidence summary, validation list, line-item cards. |
| `src/components/ApprovalTimeline.jsx` | The activity trail under the document. |
| `src/components/StatusBadge.jsx` | Status labels with colour **and** text (colour is never the only signal). |
| `src/components/InfoPill.jsx` | The small "guide" hints and pop-overs. |
| `src/services/api.js` | A thin `fetch` wrapper (`/api/v1`). |
| `src/services/sandbox.js` | **The store** (`useSandbox`). |
| `src/utils/format.js` | INR formatting. |
| `src/index.css` | Tailwind setup and theme tokens. |

### 22.2 The sandbox store (`useSandbox`)

All working state is one React hook holding an array of invoices and an array of finished exports. There is no router and no external state library. An invoice object looks like this:

```js
{
  id, createdAt, revision: 1,
  name,                 // file name
  blob, mimeType,       // the original file, kept in this tab only
  status,               // 'processing' | 'needs_review' | 'processing_failed'
  startedAt, readMs,    // for the progress bar and "typical reading time"
  extraction,           // { engine, header, lineItems, confidence, qrFound, pageCount, ... }
  values,               // plain header values (what you edit)
  lineItems,            // plain line values (what you edit)
  validation,           // { results, failed, warnings }
  history: [{ at, action, detail }],  // the activity trail
  exportedAt,           // set when included in an export
  sample,               // true for built-in samples
  lastError             // reason when status = processing_failed
}
```

Actions exposed by the hook:

| Action | What it does |
|---|---|
| `upload(file)` | Adds an invoice as *Processing*, posts the raw file to `/sandbox/extract`, turns the response into the working copy, then calls `recheck` for duplicates. Failure → *Failed* with the message. |
| `addSample(sample, { live })` | Fetches the sample file; without `live`, loads its saved `.result.json` instantly; with `live`, uploads it for real. |
| `retry(id)` | Re-sends a failed invoice's stored file. |
| `save(id, fields, lineItems)` | Calls `/sandbox/validate` with the other invoices' keys and stores the edited values and new results. |
| `exportApproved()` | Sends all read, not-yet-exported invoices to `/sandbox/export`; stores the resulting blob. (The name is a leftover from the full product's approval workflow; today it exports everything that has been read and not yet exported.) |
| `clear()` | Empties everything. |

Files are uploaded **one at a time**, in order, because the backend allows one invoice in flight per visitor.

### 22.3 The document viewer

- PDFs are rendered to a `<canvas>` with **pdf.js** at 1.25× scale × zoom × device pixel ratio, so text is sharp on high-DPI screens, and displayed at CSS size. The pdf.js library is loaded lazily the first time an invoice is opened.
- `isEvalSupported: false` stops pdf.js from compiling font code from the file (defence in depth).
- Images are shown with an `<img>` scaled by zoom.
- The highlight is an absolutely positioned `div` using the box's fractions as percentages, so it needs no knowledge of the render size.
- The pdf.js worker is an `.mjs` module; Nginx is configured to serve `.mjs` with a JavaScript MIME type, otherwise browsers refuse to run it.
- Known shortcut: rotated PDF pages are not handled (boxes would be misplaced).

### 22.4 Accessibility notes

Status colours are always paired with text; the viewer's buttons have `aria-label`s; page number changes are announced (`aria-live="polite"`); the progress bar is a real `role="progressbar"`; errors use `role="alert"`; the confidence ring has an accessible label with the percentage. The "guide" pills can be switched off entirely.

### 22.5 Development proxy

`vite.config.js` proxies `/api` to `http://localhost:4000`, so during development the browser also sees a single origin (`http://localhost:5173`).

---

## 23. API reference

All routes are under `/api/v1`. Every response has `Cache-Control: no-store`.

### 23.1 `GET /health`

```json
{ "status": "ok" }
```

### 23.2 `GET /sandbox/status`

Queue state, for the progress UI.

```json
{ "running": 1, "waiting": 2 }
```

### 23.3 `POST /sandbox/extract`

Reads one invoice.

- **Body:** the raw file bytes (any `Content-Type`; the app sends `application/octet-stream`). Maximum **20 MB**.
- **Success `200`:**

```json
{
  "mimeType": "application/pdf",
  "extraction": {
    "engine":   { "text": ["text"], "llm": "deterministic", "model": "fast-path", "promptVersion": "v6" },
    "header":   { "invoice_number": { "value": "…", "source": "text", "page": 1, "bbox": [0, 0, 0, 0] }, "…": {} },
    "lineItems":[ { "description": { "value": "…", "source": "text", "page": 1, "bbox": [0, 0, 0, 0] }, "…": {} } ],
    "confidence": { "header": { "grand_total": "high", "…": null }, "lineItems": [ { "taxable_value": "high" } ], "lowCount": 0 },
    "qrFound": false,
    "pageCount": 1,
    "pagesRead": 1,
    "usage": { "inputTokens": 0, "outputTokens": 0, "durationMs": 380 }
  },
  "fields":    { "invoice_number": "…", "supplier_gstin": "…", "grand_total": 11800, "…": null },
  "lineItems": [ { "description": "…", "quantity": 2, "rate": 5000, "taxable_value": 10000 } ],
  "validation":{ "results": [ { "ruleId": "BASIC.REQUIRED", "severity": "passed" } ], "failed": 0, "warnings": 0 }
}
```

`fields` and `lineItems` are the plain, typed values (numbers as numbers, dates as `YYYY-MM-DD`) that the UI edits; `extraction` keeps the page boxes and sources.

- **Errors:**

| Status | When |
|---|---|
| `400` | Empty body. |
| `413` | File larger than 20 MB. |
| `415` | Not a real PDF, JPEG or PNG (checked by magic bytes). |
| `422` | The malware scanner flagged the file, or the document could not be read. |
| `429` | A previous invoice from this visitor is still in flight, or the hourly limit (20) was reached. |
| `500` | Unexpected error, including the malware scanner being unreachable (the upload is refused). |
| `502` | The AI service or model failed or timed out; retry later. |
| `503` | The queue is full (10 waiting). |

### 23.4 `POST /sandbox/validate`

Runs all checks on edited values, with the visit's other invoices for duplicate detection.

```json
{
  "invoice": {
    "fields":    { "invoice_number": "INV/0042", "supplier_gstin": "27AAPFU0939F1ZV", "grand_total": 11800, "…": null },
    "lineItems": [ { "description": "Widget", "quantity": 2, "rate": 5000, "taxable_value": 10000 } ]
  },
  "others": [
    { "id": "…", "invoice_number": "INV/0041", "irn": null, "supplier_gstin": "27AAPFU0939F1ZV", "grand_total": 5900, "invoice_date": "2026-03-10" }
  ]
}
```

- `invoice.fields` accepts any subset of the header fields; text fields have maximum lengths, amounts are finite numbers, dates are ISO (`YYYY-MM-DD`); unknown keys are rejected (strict schema).
- `invoice.lineItems`: up to **500** lines.
- `others`: up to **200** entries, optional (default empty).
- **Response:** the `validation` object (`results`, `failed`, `warnings`).
- **Errors:** `400` with `details` listing each invalid path.

### 23.5 `POST /sandbox/export`

Builds the Excel workbook.

```json
{
  "invoices": [
    {
      "id": "7b0c…",
      "revision": 1,
      "approvedAt": null,
      "fields": { "…": null },
      "lineItems": [ { "…": null } ]
    }
  ]
}
```

- 1 to **200** invoices; each `id` up to 64 characters; `revision` 1–1000; `approvedAt` an ISO date or `null`.
- **Response:** `200` with `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` and `Content-Disposition: attachment; filename="invoices.xlsx"`.

### 23.6 AI service (internal)

| Method | Path | Notes |
|---|---|---|
| `GET` | `/internal/v1/health` | No auth. |
| `POST` | `/internal/v1/extract-invoice` | `Authorization: Bearer <AI_SERVICE_TOKEN>`; body = raw bytes; max 25 MB. Returns the extraction JSON. |

For debugging and the eval script it is also published on `127.0.0.1:18000` (localhost only) by Docker Compose.

### 23.7 Trying the API from the command line

```bash
# Health
curl http://localhost:8080/api/v1/health

# Read an invoice (use the sample files shipped in the repo)
curl -X POST --data-binary @apps/frontend/public/samples/copperleaf-office-supplies.pdf \
     -H "Content-Type: application/octet-stream" \
     http://localhost:8080/api/v1/sandbox/extract

# Queue status
curl http://localhost:8080/api/v1/sandbox/status
```

(On Windows PowerShell use `curl.exe` so the real curl runs instead of the `Invoke-WebRequest` alias.)

---

## 24. Folder structure, file by file

```
invoice-ai/
├── README.md                          ← this document
├── package.json                       npm workspaces root (backend + frontend); scripts: dev:backend, dev:frontend, test, build
├── package-lock.json                  Lockfile for both workspaces
├── docker-compose.yml                 Dev stack: clamav, backend, ai-service, frontend
├── .env.example                       Template for .env (copy it; never commit .env)
├── .gitignore                         Excludes node_modules, dist, .env, eval data/results, storage, certificates, backups
├── .gitattributes
├── .dockerignore
│
├── .github/
│   └── workflows/
│       └── ci.yml                     GitHub Actions: backend tests + frontend build + AI-service tests
│
├── apps/
│   ├── backend/                       ── Node.js + Express API ───────────────────────────────
│   │   ├── package.json               Dependencies: express, zod, exceljs. Scripts: start, dev, test
│   │   ├── Dockerfile                 node:24-alpine; runs as the unprivileged "node" user
│   │   ├── src/
│   │   │   ├── server.js              Entry point: config, scanner, AI client, listen, timeouts
│   │   │   ├── app.js                 createApp({ extract, scanFile }): middleware + /api/v1 routes
│   │   │   ├── config/index.js        Environment configuration and requireConfig()
│   │   │   ├── middleware/errors.js   HttpError + JSON error handler
│   │   │   ├── utils/gstin.js         GSTIN format + check-digit validation
│   │   │   └── modules/
│   │   │       ├── sandbox/
│   │   │       │   ├── routes.js      /extract, /validate, /export, /status
│   │   │       │   ├── aiClient.js    Calls the AI service over http(s)
│   │   │       │   └── limits.js      In-memory queue + per-visitor limits
│   │   │       ├── documents/
│   │   │       │   ├── fileType.js    Magic-byte detection (PDF / PNG / JPEG)
│   │   │       │   └── scanner.js     ClamAV clamd INSTREAM client
│   │   │       ├── invoices/
│   │   │       │   ├── fields.js      Field definitions, fromExtraction, FY, number normaliser
│   │   │       │   └── confidence.js  Confidence scoring + amount-in-words parser
│   │   │       ├── validations/
│   │   │       │   └── engine.js      All validation rules + state tables
│   │   │       └── exports/
│   │   │           └── excel.js       Workbook builder
│   │   └── test/                      node:test suites (see section 27)
│   │       ├── helpers.js
│   │       ├── aiClient.test.js
│   │       ├── confidence.test.js
│   │       ├── gstin.test.js
│   │       ├── sandbox.test.js
│   │       └── validation.test.js
│   │
│   ├── frontend/                      ── React + Vite + Tailwind SPA ───────────────────────────
│   │   ├── package.json               react, react-dom, pdfjs-dist; vite, tailwind
│   │   ├── Dockerfile                 Multi-stage: build with Node, serve with Nginx
│   │   ├── vite.config.js             React + Tailwind plugins; dev proxy /api → :4000
│   │   ├── index.html
│   │   ├── public/
│   │   │   ├── fonts/                 Bundled Inter and Bricolage Grotesque
│   │   │   └── samples/               12 synthetic invoices + <file>.result.json (saved AI results) + index.json
│   │   ├── scripts/
│   │   │   └── make_samples.py        Generates the sample invoices (fictional data, valid GSTIN check digits)
│   │   └── src/
│   │       ├── main.jsx
│   │       ├── index.css
│   │       ├── app/App.jsx
│   │       ├── pages/{dashboard,invoices,exports}/…
│   │       ├── components/            DocumentViewer, ReviewPanel, ApprovalTimeline, StatusBadge, InfoPill
│   │       ├── services/              api.js, sandbox.js
│   │       └── utils/format.js
│   │
│   └── ai-service/                    ── Python FastAPI service ───────────────────────────────
│       ├── requirements.txt           fastapi, uvicorn, pypdfium2, pillow, zxing-cpp
│       ├── Dockerfile                 python:3.12-slim + tesseract-ocr
│       ├── app/
│       │   ├── main.py                Endpoints, token auth, error mapping
│       │   ├── document.py            PDF/image reading, OCR, QR, layout_text
│       │   ├── deterministic.py       Rule-based fast-path extractor
│       │   ├── extraction.py          Pipeline, Ollama client, repairs, value location
│       │   └── schema.py              Pydantic schema + LLM-schema shaping
│       └── tests/test_extraction.py   unittest suite
│
├── eval/                              ── Accuracy and latency evaluation ─────────────────────
│   ├── README.md                      How to label invoices and run the scorer
│   ├── score.py                       Standard-library scorer
│   ├── data/                          Your labelled invoices (gitignored — confidential)
│   └── results/                       Run outputs and the result cache (gitignored)
│
├── infrastructure/
│   ├── nginx/default.conf             Dev Nginx: static SPA, /api proxy, 25 MB in-memory body, 900 s timeouts, .mjs MIME
│   ├── on-premise/                    Compose file, TLS template and backup/upgrade/rollback scripts (earlier full product)
│   └── release.sh                     Release packaging script (earlier full product)
│
└── docs/
    ├── project-plan.md                The full product development plan
    └── deployment/on-premise.md       On-premise installation guide (earlier full product)
```

Local-only directories you may see (all gitignored): `node_modules/`, `dist/` (frontend build output), `storage/` (a leftover from the earlier storage-backed version; the sandbox does not use it), `__pycache__/`.

> `infrastructure/on-premise/` and `docs/deployment/on-premise.md` describe the **earlier, database-backed** product (eight containers, MySQL, Redis, a worker, licensing). They predate the stateless sandbox; check them against the current stack before relying on them.

---
## 25. Running the project yourself

### 25.1 What you need

| Requirement | Needed for | Notes |
|---|---|---|
| **Docker Desktop** (Compose v2) | Everything in Option A, and the supporting services in Option B | On Linux, Docker Engine with the Compose plugin works too. |
| **Ollama** | Scanned PDFs, phone photos, unusual layouts | Not needed for digital PDFs or the samples. Download from <https://ollama.com/download>. |
| **Node.js 24 + npm** | Option B (local development) and running tests outside Docker | CI uses Node 24. |
| **Python 3.12** | Only if you want to run the AI service or its tests without Docker | Also needs the `tesseract` binary on your `PATH`. |
| **RAM** | | Plan for about 2–3 GB for ClamAV plus about 3 GB for the 3B model while it is loaded, plus the rest of your system. 8 GB is tight; 16 GB is comfortable. |
| **Disk** | | A few GB for Docker images, ClamAV signatures and the model. |

### 25.2 Option A — everything in Docker (recommended)

**1. Create your settings file.**

```powershell
Copy-Item .env.example .env          # macOS / Linux: cp .env.example .env
```

Generate a secret and paste it after `AI_SERVICE_TOKEN=` in `.env` (at least 32 characters):

```powershell
node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
```

If `AI_SERVICE_TOKEN` is missing, `docker compose` stops with the message `set in .env`.

**2. Pull the local model** (skip if you only need digital PDFs and samples):

```powershell
ollama pull qwen2.5:3b
```

Make sure Ollama is running (the desktop app or `ollama serve`).

**3. Build and start:**

```powershell
docker compose up -d --build
```

This starts four containers: `clamav`, `backend`, `ai-service` and `frontend`.

**4. Wait for ClamAV.** The first start downloads virus signatures; uploads fail until it is ready.

```powershell
docker compose logs -f clamav        # wait until the signature download finishes and clamd reports it is ready
docker compose ps                    # all four should be running
```

**5. Open the app:** <http://localhost:8080>

**Everyday commands**

```powershell
docker compose logs -f backend ai-service   # follow logs
docker compose restart backend              # restart one service (also resets the in-memory limits)
docker compose down                         # stop and remove the containers (the clamav-data volume is kept)
docker compose down -v                      # ...and also delete the ClamAV signature volume
docker compose up -d --build frontend       # rebuild one service after changing its code
```

### 25.3 Option B — local development with hot reload

Run only the supporting services in Docker and the backend and frontend directly on your machine, so code changes reload instantly.

```powershell
docker compose up -d clamav ai-service    # supporting services (ClamAV on localhost:13310, AI on localhost:18000)
npm install                                # installs both workspaces
npm run dev:backend                        # http://localhost:4000  (reads ../../.env automatically)
npm run dev:frontend                       # http://localhost:5173  (proxies /api to :4000)
```

Open <http://localhost:5173>. With the shipped `.env.example`, the backend finds ClamAV at `localhost:13310` and the AI service at `http://localhost:18000`.

If you cannot run ClamAV locally, set `MALWARE_SCAN=disabled` in `.env` and leave `CLAMAV_HOST` unset. **Use this on a development machine only** — it removes a security check.

### 25.4 Option C — the AI service without Docker

Useful for working on extraction code with a debugger.

```bash
cd apps/ai-service
python -m venv .venv
# Windows: .venv\Scripts\activate     macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
# install Tesseract: Windows installer / `brew install tesseract` / `apt install tesseract-ocr`
export AI_SERVICE_TOKEN="a-random-string-of-at-least-32-characters"   # PowerShell: $env:AI_SERVICE_TOKEN = "..."
export OLLAMA_URL="http://localhost:11434"                              # Ollama runs on this machine here
uvicorn app.main:app --port 18000 --reload
```

Note `OLLAMA_URL`: the default (`http://host.docker.internal:11434`) only resolves inside Docker; outside Docker use `http://localhost:11434`.

### 25.5 A first walkthrough

1. **Samples, no AI.** Go to **Invoices**, open *Ironbark Fasteners – wrong total*. The review panel lists a failed `ARITH.TOTAL`; click it and focus jumps to the grand-total field, while the viewer outlines the printed total.
2. **Duplicates.** Open *Copperleaf Office Supplies* and then *Copperleaf resent copy (duplicate)*. The second shows a duplicate failure.
3. **Wrong tax type.** Open *Orchid Valley Pharma – wrong tax type*; `TAX.TYPE` explains that CGST + SGST on an inter-state sale is wrong.
4. **Bad GSTIN.** Open *Pebblestone Logistics – bad GSTIN*; `BASIC.GSTIN` reports the failing check digit.
5. **Live read of a digital PDF.** Click **Read live** on *Nilgiri Mist Tea Co.*. It finishes in about a second and the trail says "Read and checked".
6. **Live read of a scan.** Click **Read live** on *Velvetine Paints (phone photo)*. Watch the progress bar; this exercises Tesseract and Ollama.
7. **Edit.** Change a quantity, press **Recalculate totals** and **Save**; watch the checks update.
8. **Export.** Go to **Exports**, click **Export and download**, and open the workbook in Excel.

### 25.6 Stopping and cleaning up

```powershell
docker compose down              # stop everything
docker image prune               # optional: remove unused images
```

Because nothing is stored, there is no invoice data to delete.

---

## 26. Configuration reference

All settings are environment variables. Copy [.env.example](.env.example) to `.env`; Docker Compose and `npm run dev:backend` both read it.

### 26.1 Backend

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | Port the backend listens on. |
| `AI_SERVICE_URL` | *(required)* | Base URL of the AI service. Compose sets `http://ai-service:8000`; for local dev use `http://localhost:18000`. |
| `AI_SERVICE_TOKEN` | *(required)* | Shared secret, at least 32 characters. Must be identical for the backend and the AI service. |
| `AI_SERVICE_TIMEOUT_MS` | `600000` | How long the backend waits for a read (10 minutes). |
| `CLAMAV_HOST` | *(unset)* | Hostname of `clamd`. Compose sets `clamav`. |
| `CLAMAV_PORT` | `3310` | Port of `clamd`. For local dev against the Compose published port use `13310`. |
| `MALWARE_SCAN` | *(on)* | `disabled` allows starting without ClamAV. Development only. |
| `SANDBOX_CONCURRENCY` | `1` | How many invoices are read at once. Raise only if the model can truly run in parallel. |

### 26.2 AI service

| Variable | Default | Meaning |
|---|---|---|
| `AI_SERVICE_TOKEN` | *(required)* | At least 32 characters; the service will not start otherwise. |
| `OLLAMA_URL` | `http://host.docker.internal:11434` | Where Ollama is. |
| `LLM_MODEL` | `qwen2.5:3b` | Model used for the fallback. |
| `LLM_KEEP_ALIVE` | `30m` | How long Ollama keeps the model in memory after a request. |
| `LLM_TIMEOUT_S` | `600` | Per-call timeout for Ollama. |
| `LLM_NUM_CTX` | `4096` | Model context size. Keep it constant (changing it forces a model reload). |
| `LLM_NUM_THREAD` | `0` | CPU threads for the model; `0` lets Ollama decide. Try your physical core count. |
| `OCR_WORKERS` | `4` (or CPU count if lower) | Parallel OCR/QR workers. |
| `FAST_PATH` | `true` | `false` sends every document to the LLM (useful for comparing). |
| `EXTRACTION_SPLIT` | `false` | Split header and line-item extraction into separate model calls. |
| `EXTRACTION_WORKERS` | `2` | Concurrent model calls in split mode. |
| `SPLIT_BATCH_ROWS` | `20` | Line-item rows per batch in split mode (minimum 4). |

To make Ollama itself answer several requests at once (needed for split mode to be faster), set `OLLAMA_NUM_PARALLEL=2` (or `4`) in the **host's** Ollama environment and restart Ollama.

### 26.3 Docker Compose host ports

| Variable | Default | Published as |
|---|---|---|
| *(fixed)* | `8080` | `0.0.0.0:8080 → frontend:80` |
| `AI_SERVICE_HOST_PORT` | `18000` | `127.0.0.1:18000 → ai-service:8000` |
| `CLAMAV_HOST_PORT` | `13310` | `127.0.0.1:13310 → clamav:3310` |

The backend is **not** published at all; it is reachable only through Nginx.

### 26.4 Hard-coded limits (change in source)

| Limit | Value | Where |
|---|---|---|
| Upload size | 20 MB | `MAX_UPLOAD_BYTES` in `sandbox/routes.js`; the UI enforces 20 MB too |
| AI-service request size | 25 MB | `main.py`; Nginx `client_max_body_size 25m` |
| Invoices per request to validate/export | 200 | `MAX_INVOICES` in `sandbox/routes.js` |
| Lines per invoice | 500 | `invoiceSchema` |
| Pages read per document | 10 | `MAX_PAGES` in `document.py` |
| Per-visitor reads per hour | 20 | `createLimiter` default |
| Maximum queue length | 10 | `createLimiter` default |
| Prompt size | 24,000 characters | `MAX_PROMPT_CHARS` in `extraction.py` |

---

## 27. Tests, CI and the accuracy eval

### 27.1 Backend tests (Node's built-in runner)

```powershell
npm test                  # runs: node --test "test/**/*.test.js" in apps/backend
```

No database, Docker, AI service or Ollama is needed.

| Test file | What it covers |
|---|---|
| `gstin.test.js` | Correct check digit accepted; wrong check digit, bad format and non-strings rejected. |
| `confidence.test.js` | Values that add up and are found on the page score *high* and QR stays *verified*; failed arithmetic and bad GSTINs score *low*; amount-in-words parsing with Indian numbering. |
| `validation.test.js` | A clean invoice passes every rule; a **table-driven test per rule** (a mutated invoice triggers exactly the intended rule); credit notes may carry negatives; footer-only tax columns are not compared line by line; place-of-supply parsing, financial-year key and invoice-number normalisation; AI-read percentages are rounded. |
| `aiClient.test.js` | The client posts the bytes and returns JSON; 422 is unrecoverable, 500 is retryable, a timeout aborts. |
| `sandbox.test.js` | An upload is read and checked in memory with **nothing written to disk**; only PDF/JPG/PNG accepted; duplicates found among the visit's invoices; the Excel export is built from the sent invoices and strips invalid XML characters; per-visitor limits and the bounded queue. |

### 27.2 AI-service tests (`unittest`)

Run inside Docker (so Tesseract and PDFium are present):

```powershell
docker compose run --rm --no-deps -v "${PWD}/apps/ai-service/tests:/app/tests" ai-service python -m unittest discover tests
```

Or locally from `apps/ai-service` after installing the requirements and Tesseract: `python -m unittest discover -v tests`.

| Group | What it covers |
|---|---|
| QR | Parses an e-invoice payload; ignores other QR codes. |
| Reading | Native PDF text with boxes; a scanned page falls back to OCR; garbage input is rejected. |
| Schema | `""`/`0` placeholders become null; short keys map back; rare fields are optional. |
| Extraction | Values are located and sourced correctly. |
| Layout | Rows follow the visual page, not the PDF's internal order. |
| Repairs | An invented rate is taken from the printed row; serial number × quantity is not mistaken for the row; printed values are left alone; wrapped company suffixes are added but other text is not; large-font titles stay one phrase; IGST copied from the rate column is fixed; line taxes come from the row; a misread HSN does not take another item's row; intra-state tax with a per-component rate is CGST; a duplicated row is dropped; repeated HSN rows are told apart by taxable value; an HSN read as the quantity is put back; a supplier's wrong arithmetic is kept for the checks to flag. |
| Split mode | Header and batches are separated; skipped fields are absent from the schemas; parallel batches merge; amount in words extraction; the deterministic fast-path skips the LLM on a structured PDF. |

### 27.3 Frontend build check

```powershell
npm run build            # production build of the SPA (must succeed with no errors)
```

### 27.4 Continuous integration

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs on every push and pull request with two jobs:

1. **node** — Node 24: `npm ci`, `npm test`, `npm run build`.
2. **ai-service** — Python 3.12: install Tesseract, `pip install -r apps/ai-service/requirements.txt`, then `python -m unittest discover -v tests` inside `apps/ai-service`.

Neither job needs Ollama, ClamAV or any secret.

### 27.5 The accuracy eval (`eval/`)

Unit tests prove the code behaves as designed; the **eval** measures how *accurate* extraction is on real invoices — the number that decides whether a change to the rules, the prompt or the model is an improvement.

**Concept.** For each invoice file you create a same-named `.json` label with the correct values. The scorer sends each file to the AI service, compares the result field by field, and reports accuracy, latency and where the time goes.

```
eval/data/
  sgs-0412.pdf        sgs-0412.json
  scan-17.jpg         scan-17.json
```

If two files share a name with different extensions (`scan-17.png`, `scan-17.jpeg`) name the labels `scan-17.png.json` and `scan-17.jpeg.json`.

**Label format** — the extraction schema's field names; label only what you checked (omitted fields are not scored); `null` means "not on the document"; dates `YYYY-MM-DD`; amounts as numbers:

```json
{
  "supplier_name": "Shree Ganesh Steels Pvt Ltd",
  "supplier_gstin": "27AAPFU0939F1ZV",
  "invoice_number": "SGS/26-27/0412",
  "invoice_date": "2026-12-05",
  "taxable_amount": 188200,
  "igst": 33876,
  "grand_total": 222076,
  "line_items": [
    { "description": "MS Plate 10mm", "hsn_sac": "7208", "quantity": 2.5, "rate": 52000, "taxable_value": 130000 }
  ]
}
```

**Run** (with the stack up, from the repository root, PowerShell):

```powershell
$env:AI_SERVICE_TOKEN = (Select-String '^AI_SERVICE_TOKEN=' .env).Line.Split('=', 2)[1]
python eval/score.py eval/data --limit 5      # quick check on the first 5
python eval/score.py eval/data                # full run
python eval/score.py eval/data --reuse        # re-score cached results after editing labels (no model calls)
python eval/score.py eval/data --all          # also extract unlabelled files and report how many fields were filled
```

Results are cached in `eval/results/cache/` by file hash. **Drop `--reuse` after changing the prompt, rules or model.**

**What it reports**

| Output | Meaning |
|---|---|
| `header`, `line items`, `GST amounts` | Percentage of labelled fields matched (text compared ignoring case and extra spaces; numbers within 0.01). |
| `by evidence: qr / found on page / not found` | Accuracy split by where the value came from — the basis for calibrating confidence. |
| Latency | Median and 95th percentile seconds, and median tokens per invoice. |
| Model time | Median `load`, `read` (prompt) and `write` (answer) times. |
| `Filled` | Median number of header fields filled per invoice. |
| `Failed` | Documents that errored. |

Detailed per-file misses are written to `eval/results/eval-<timestamp>.json`.

**Pilot targets.** The project plan ([section 8.1](docs/project-plan.md)) sets these goals for a pilot: header field accuracy ≥ 95%, line-item accuracy ≥ 90%, grand total and GST amounts ≥ 98%, p95 processing time ≤ 2 minutes. They are targets, not measured results of this repository.

> Real invoices are confidential. `eval/data/` and `eval/results/` are gitignored; never commit them.

---

## 28. Sample invoices

Twelve synthetic invoices ship in [apps/frontend/public/samples](apps/frontend/public/samples). All companies, products, addresses and PANs are invented, and every GSTIN is generated with a **valid check digit** (so only the *deliberate* mistakes trip the checks). Each has a saved AI result (`<file>.result.json`) so **Open** works instantly with no services.

| Sample | Format | What it demonstrates |
|---|---|---|
| Nilgiri Mist Tea Co. | Text PDF | Inter-state sale, IGST. |
| Copperleaf Office Supplies | Text PDF | Same-state sale, CGST + SGST. |
| Kestrel Byte Systems | Text PDF | IT services with SAC codes, same state. |
| Bluepeak Hardware Traders | Text PDF | Eight lines, 18% and 28% rates. |
| Velvetine Paints (phone photo) | JPG | Photo taken on a phone; expect a few OCR misreads to correct. |
| Tarangini Ceramics (tilted scan) | PNG | Slightly tilted scan, two GST rates. |
| Sundarvan Agro Foods (scanned PDF) | PDF without a text layer | Forces the OCR + LLM path. |
| Ironbark Fasteners – wrong total | Text PDF | **Deliberate mistake:** the grand total does not add up. |
| Pebblestone Logistics – bad GSTIN | Text PDF | **Deliberate mistake:** the supplier GSTIN check digit is wrong. |
| Orchid Valley Pharma – wrong tax type | Text PDF | **Deliberate mistake:** CGST + SGST on an inter-state sale. |
| Copperleaf resent copy (duplicate) | Text PDF | **Deliberate mistake:** the same invoice as Copperleaf; open both to see the duplicate check. |
| Saffron Kite Printers – line error | Text PDF | **Deliberate mistake:** quantity × rate does not match line 1. |

The gallery is driven by [index.json](apps/frontend/public/samples/index.json). The buyers in the generated invoices are two invented companies (Lotus Grid Retail Pvt Ltd and Harbourline Hospitality LLP).

**Regenerating the samples.** [scripts/make_samples.py](apps/frontend/scripts/make_samples.py) writes the PDFs with a tiny built-in PDF writer and rasterises the photo and scan variants with pypdfium2 and Pillow, so it needs those libraries (the AI-service container has them):

```powershell
docker compose run --rm --no-deps -v "${PWD}/apps/frontend:/work" -w /work ai-service python scripts/make_samples.py
```

The saved results are made separately by sending each file to `/api/v1/sandbox/extract` and saving the JSON next to the file.

---

## 29. Security and privacy model

### 29.1 Principles

1. **Nothing uploaded is persisted.** No database, no disk, no object store. Nginx keeps request bodies up to the size limit in memory (`client_body_buffer_size 25m`) and never spills responses to temporary files (`proxy_max_temp_file_size 0`). The backend and the AI service process the bytes in memory. Logs record error messages only, never invoice content.
2. **Every upload is untrusted.** It is identified by its real bytes, size-capped and scanned.
3. **The AI is not trusted either.** Model output is parsed against a schema, searched for on the page, repaired from the page's own words, and judged by independent deterministic checks. It cannot invent a value that survives with high confidence.
4. **Fail closed.** If the malware scanner is unreachable the upload does not proceed; if the shared token is missing the AI service does not start.
5. **Least exposure.** Only the Nginx port is public. The backend, ClamAV and (apart from a localhost-only debugging port) the AI service are not.

### 29.2 Control by control

| Threat | Control |
|---|---|
| Spoofed file type (an `.exe` renamed `.pdf`) | Magic-byte detection; only PDF, PNG, JPEG pass. |
| Malware in an upload | ClamAV `INSTREAM` scan before anything else touches the file; infected files → `422`. |
| Oversized uploads / memory exhaustion | 20 MB cap in the backend (and the UI), 25 MB in Nginx and the AI service; page cap of 10; pixel cap of 40 M with down-scaling. |
| Decompression bombs (huge images) | `MAX_PIXELS` down-scaling before OCR. |
| Direct access to the AI service | Not exposed on the Compose network's public side; bearer token compared in constant time; ≥ 32-character secret enforced at startup. |
| Abuse of the model by one visitor | One in flight per IP, 20 per hour, bounded queue. |
| Malicious JSON | Zod validation with strict schemas and size limits on every body. |
| Excel formula injection from extracted text | All cells are written as plain values, never formulas; invalid XML characters are stripped. |
| Malicious PDF in the browser viewer | pdf.js runs with `isEvalSupported: false`; the file never leaves the tab except to be read in memory. |
| Cached sensitive responses | `Cache-Control: no-store` on every API response. |
| Leaking internals in errors | Unexpected errors return a generic `500`; details are only logged server-side. |
| Prompt injection via invoice text | The model has no tools and no instructions to follow beyond filling a fixed schema; its output is data that is validated and cross-checked, never executed. |
| Container privileges | Backend runs as `node`, AI service as `nobody`. |
| Secrets in git | `.env`, keys, certificates and backups are gitignored. |

### 29.3 What the sandbox does *not* protect against

- **Anyone who can reach the URL can use it.** There are no accounts. If you expose it to the internet, add authentication or an IP allow-list in front of it, and keep the rate limits.
- **Rate limits are per process and per IP.** Behind a shared NAT many people look like one visitor; with several backend instances the counters are not shared.
- **No TLS in the dev stack.** Put it behind an HTTPS terminator (a reverse proxy or tunnel) before exposing it.
- **ClamAV catches known malware.** It is one layer, not a guarantee.
- **The QR signature is not verified** (see [9.5](#95-the-e-invoice-qr-code)).

---

## 30. Performance and tuning

### 30.1 Where the time goes

| Document | Dominant cost | Typical order of magnitude |
|---|---|---|
| Digital PDF on the fast-path | Reading text and rendering for QR | **Well under a second** (the UI states "< 1 s") |
| Digital PDF, fast-path declined | Model | Tens of seconds to minutes on CPU |
| Scanned PDF / photo | OCR, then the model | Tens of seconds to minutes on CPU; the review screen's progress bar assumes about 55 s until real timings from your visit replace that estimate |
| First request after idle | Model **load** | Adds the model's load time on CPU |

Absolute numbers depend entirely on your CPU, the model and the document; run the [eval](#275-the-accuracy-eval-eval) to measure your own (`load`, `read` and `write` times are reported separately).

### 30.2 Levers

| Lever | Effect |
|---|---|
| Keep `LLM_KEEP_ALIVE` long (default 30 min) | Avoids reloading the model between invoices. |
| Keep `LLM_NUM_CTX` constant | Changing it per request forces a reload (60–140 s on CPU). |
| Set `LLM_NUM_THREAD` to your **physical** core count | Often faster than automatic selection on laptops. |
| Use a GPU-enabled Ollama on the host | Much faster model calls; no code changes (Ollama uses the GPU automatically when it can). |
| Smaller model (e.g. `qwen2.5:1.5b`) | Faster, less accurate — measure with the eval. |
| Larger model (e.g. `qwen2.5:7b`) | More accurate, slower, more RAM. |
| `EXTRACTION_SPLIT=true` with `OLLAMA_NUM_PARALLEL≥2` | Parallel line-item batches for long tables. |
| `OCR_WORKERS` | More parallel pages for multi-page scans (bounded by CPU). |
| `FAST_PATH=true` (default) | Keeps digital PDFs off the model entirely. |
| `SANDBOX_CONCURRENCY` | Raise only when the model server can genuinely run reads in parallel. |

### 30.3 Why the schema is shaped the way it is

Writing the answer is most of the model time on a CPU. Short keys, skipped fields, a small set of optional keys and pre-extracted fields all exist purely to reduce output tokens ([11.4](#114-speed-oriented-schema-design)). When you change the schema, re-run the eval and compare `write` time and accuracy together.

---

## 31. Hosting notes

The project is built to run on one machine with Docker. If you later want to host it publicly, these are the facts that matter. (They are planning notes; nothing here has been deployed or load-tested, and any provider's free-tier limits change — check the provider's current terms.)

| Component | Resource need | Consequence |
|---|---|---|
| Frontend | Static files | Can be hosted anywhere (CDN, static hosting). The app calls a **relative** `/api/v1`, so it needs the API on the same origin, a rewrite/proxy rule, or a small change to use a configurable API base URL plus CORS on the backend. |
| Backend | Light | Fits tiny instances. |
| AI service | About 1–2 GB RAM for OCR | Too large for the smallest free instances. |
| ClamAV | About 2–3 GB RAM | The main reason small free tiers are not enough; without it you would have to run with `MALWARE_SCAN=disabled`, which removes a security check. |
| Ollama + model | About 3 GB RAM for the 3B model, CPU-only is slow | Not available on free PaaS tiers; alternatives are a larger VM, or replacing the Ollama call in `extraction.py` with a hosted model API. |

Practical options, from simplest to most constrained:

1. **One VM with enough RAM (about 8 GB or more) running the whole Compose stack**, behind an HTTPS reverse proxy. This is the configuration the project is designed and documented for; some cloud providers offer free-tier ARM VMs large enough for it.
2. **Static frontend on a CDN + backend and AI service on a VM**, which needs the API-base-URL/CORS change.
3. **Digital-PDF-only demo on small PaaS instances**, with malware scanning disabled and no Ollama: samples and fast-path PDFs work; scans and photos do not. Services that sleep when idle add a long cold start.

Before exposing any deployment, add authentication or an allow-list (see [29.3](#293-what-the-sandbox-does-not-protect-against)), and serve it over HTTPS.

---

## 32. Extending the project

### 32.1 Add a validation rule

1. Open [engine.js](apps/backend/src/modules/validations/engine.js) and append an object to `RULES`:
   ```js
   {
     id: 'GROUP.NAME',
     severity: 'failed',            // default severity: 'failed' or 'warning'
     run: ({ inv, items, today, duplicates }) => {
       if (/* rule does not apply */) return null;   // null = not applicable
       const issues = [];                             // [] = applied and passed
       // issues.push({ field: 'grand_total', message: '…', expected: '…', actual: '…' });
       return issues;
     },
   },
   ```
2. Use a header field name, or `line N · field` (see `lineField`), in `field` so the UI can jump to it.
3. Add a case to the table-driven tests in `test/validation.test.js` and run `npm test`.

### 32.2 Add an extracted field

1. [schema.py](apps/ai-service/app/schema.py): add it to `InvoiceExtraction` (or `LineItem`). If it needs a short key, add it to `SHORT_KEYS`; if it is rarely present, add it to `OPTIONAL_FIELDS` (keep that list small — see [11.4](#114-speed-oriented-schema-design)).
2. [deterministic.py](apps/ai-service/app/deterministic.py): read it in the fast-path if it is regular enough.
3. [fields.js](apps/backend/src/modules/invoices/fields.js): add it to `HEADER_FIELDS` or `ITEM_FIELDS` with its type and Zod schema.
4. [ReviewPanel.jsx](apps/frontend/src/components/ReviewPanel.jsx): add it to `GROUPS` (or `LINE_FIELDS`), and to `NUMBERS` / `DATES` if relevant.
5. [excel.js](apps/backend/src/modules/exports/excel.js): add a column to `HEADER_COLUMNS` or `LINE_COLUMNS`.
6. Bump `PROMPT_VERSION` in `extraction.py` and re-run the eval.

### 32.3 Change the model or the prompt

Change `LLM_MODEL` (and `ollama pull` the new model), or edit the prompts in `extraction.py`. Then bump `PROMPT_VERSION`, run the eval **without** `--reuse`, and compare accuracy and `write` time against the previous run before adopting the change.

### 32.4 Support another OCR language

Install the Tesseract language data in the AI-service Dockerfile (for example `tesseract-ocr-hin`) and change `OCR_LANG` in `document.py` (for example `"eng+hin"`). Re-check OCR timing; each language adds work.

### 32.5 Change tolerances or GST slabs

`TOLERANCE`, `MAX_ROUND_OFF`, `GST_SLABS` and `POSSIBLE_DUPLICATE_DAYS` are constants at the top of `engine.js`. The code comments mark them as candidates for per-company settings once a pilot accountant confirms the values. The same ₹1 tolerance appears in `confidence.js` and in the fast-path's gate; keep them in step.

### 32.6 Add a sample invoice

Add an entry to the generator in `scripts/make_samples.py`, regenerate (see [28](#28-sample-invoices)), send the new file to `/api/v1/sandbox/extract`, save the response as `<file>.result.json` beside it, and make sure `index.json` lists it.

### 32.7 Replace Ollama with a hosted model

All model access is in `_ollama_chat()` in `extraction.py`, which takes a system prompt, text and JSON schema and returns the raw JSON text plus a usage record. Re-implement that one function against another provider's structured-output API, keep the return shape, and everything else — repairs, location, confidence, validation — continues to work unchanged. Remember this sends invoice text to that provider, which changes the privacy story of [section 29](#29-security-and-privacy-model).

---

## 33. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `docker compose up` fails with `set in .env` | `AI_SERVICE_TOKEN` is missing | Copy `.env.example` to `.env` and set a token of at least 32 characters. |
| AI service container exits at start with "AI_SERVICE_TOKEN must be set to at least 32 characters" | Token too short | Use the `node -e …randomBytes(36)…` command to generate one. |
| Uploads fail with "Internal server error" right after first start | ClamAV is still downloading signatures, so the scan connection fails and the upload is refused | Wait; check `docker compose logs -f clamav`. |
| Upload rejected: "The file was rejected by the malware scanner" | ClamAV flagged the file | Use a clean file. |
| "Only PDF, JPG and PNG files are accepted" (415) | The file's real bytes are not a PDF/JPEG/PNG (a renamed file) | Re-export the document properly. |
| "File is too large" (413) | Over 20 MB | Compress or split the file. |
| "Your previous invoice is still being read" (429) | One invoice per visitor in flight | Wait for it to finish; the UI uploads files one by one. |
| "…up to 20 invoices per hour…" (429) | Hourly limit | Wait, restart the backend (`docker compose restart backend`), or use samples. |
| "The sandbox is busy…" (503) | More than 10 invoices waiting | Try again shortly. |
| "The AI could not read this invoice right now" (502) | Ollama not running, model not pulled, model timed out, or AI service down | Start Ollama, run `ollama pull qwen2.5:3b`, check `docker compose logs ai-service`. Digital PDFs still work. |
| Scans fail but digital PDFs work | Ollama unreachable from the container | Make sure Ollama is running on the host; on Linux, `host.docker.internal` is provided by `extra_hosts` in the compose file; check `OLLAMA_URL`. |
| First scan after a while is very slow | The model was unloaded and must reload | Increase `LLM_KEEP_ALIVE`; expect it once per idle period. |
| "Could not read the document: No text could be read" (422) | Blank or unreadable page, or OCR found nothing | Try a clearer scan or a higher-resolution photo. |
| PDF viewer area stays blank / "This PDF could not be displayed" | The pdf.js worker (`.mjs`) is served with the wrong MIME type, or the PDF is damaged | Use the provided Nginx config (it sets the `.mjs` type); check the browser console. |
| Highlight box is misplaced | The PDF page is rotated (a known shortcut) | Rotate the source PDF upright. |
| Port 8080 already in use | Another program uses it | Change the `ports` mapping of `frontend` in `docker-compose.yml`. |
| Backend exits: "Set CLAMAV_HOST, or MALWARE_SCAN=disabled…" | Running `npm run dev:backend` without ClamAV configured | Start `clamav`, set `CLAMAV_HOST=localhost`/`CLAMAV_PORT=13310`, or (dev only) set `MALWARE_SCAN=disabled`. |
| Backend exits: "Missing configuration: aiServiceUrl, aiServiceToken" | `.env` not found or incomplete | Create `.env` in the repository root. |
| Refreshing the page lost my invoices | By design — the sandbox stores nothing | Export to Excel before leaving; the browser warns before you leave. |
| Excel opens with an error / empty strings | Invalid XML characters from a PDF | Already stripped by the exporter; if you still see it, please report the PDF. |
| `npm test` fails to start | Wrong Node version | Use Node 24. |
| AI-service tests fail on OCR | Tesseract not installed | Install it (`apt install tesseract-ocr`, `brew install tesseract`, or the Windows installer) or run the tests in Docker. |

**Where to look:** `docker compose logs -f backend ai-service clamav`; the browser's developer console and Network tab (the `extract` request shows the exact status and message); and `usage` in the extraction response for timing.

---

## 34. Limitations and known shortcuts

**Product scope**

- **Sandbox only.** No login, history or storage; a refresh clears everything. Page navigation is state-based, so invoices cannot be bookmarked.
- **No approval workflow** (it existed in the earlier full product; the activity trail is the remnant). The visitor is reviewer and exporter.
- **Excel only.** Tally export is deferred until a pilot accountant can verify it. No ERP posting.
- **No vendor master or company GSTIN**, so vendor matching and "billed to the right company" checks (`BASIC.BUYER`) are skipped.

**Extraction**

- **Scans and photos are slow on CPU**, and a 3B model is less accurate than a large hosted one on messy layouts. Always review the fields marked medium or low.
- **English OCR only; at most 10 pages per document.**
- **The fast-path covers common layouts, not all.** It needs an HSN/SAC column plus rate and taxable columns; invoices without them go to the model.
- **Rotated PDF pages** are not handled by the highlight overlay; heavily rotated *images* rely on EXIF orientation.
- **The e-invoice QR signature is not verified.**
- **Long documents are cut** to 24,000 characters for the model and 10 pages overall.

**Engineering**

- **Limits are in-process:** the queue and per-IP counters reset on restart and assume one backend instance.
- **Validation constants** (tolerance, slabs, duplicate window) are fixed in code.
- **One fixed Excel layout**, with a few columns reserved for features of the full product.
- The system prompt and speed optimisations are tuned for small local models; larger models may not need them.
- A number of constants are marked in the source with `shortcut:` comments describing the limit and when to upgrade; search for them to see the deferred work.

---

## 35. Frequently asked questions

**Does my invoice data leave my computer?**
No. The files are processed by containers on your machine and the language model runs locally through Ollama. Nothing is stored on the server, and the app makes no calls to third-party AI APIs.

**Do I need Ollama?**
Only for scanned PDFs, photos and layouts the rules cannot read. Digital GST PDFs from standard software, and the 12 samples, work without it.

**Why does a digital PDF take under a second while a photo takes minutes?**
A digital PDF contains its text and positions, so rules can read it directly. A photo must be OCR'd first and then interpreted by a language model running on a CPU.

**How accurate is it?**
It depends on your invoices, the model and the layout, and there is no accuracy figure in this repository — real invoices are confidential and are not included. Use the [eval harness](#275-the-accuracy-eval-eval) with your own labelled invoices to measure it. The design does not rely on perfect extraction: low-confidence fields and failed checks are surfaced for human review.

**Can I trust a "high confidence" field?**
It means the value was found on the page *and* an independent arithmetic or format check passed. It is strong evidence, not a guarantee; GSTINs, totals and line maths are the best-covered.

**Why not just ask a large language model to do everything?**
Cost, privacy and reliability. Rules are instant, free and repeatable for the common case; a model is only used where rules cannot read the document; and independent checks, not the model, decide what to trust.

**What if the model gets a number wrong?**
Usually one of three things catches it: the repair step re-reads line values from the printed row, the locate step fails to find an invented value on the page (low confidence), or an arithmetic rule fails. You see the exact field flagged and can correct it.

**Can it read multi-page invoices?**
Yes, up to 10 pages. The fast-path handles all-text multi-page PDFs whose table and totals can be found; otherwise the model gets the pages' text.

**Can it read credit notes and debit notes?**
Yes. `document_type` is detected from the text (or the QR); negative values are allowed on credit notes; `original_invoice_number` is part of the schema.

**Does it support currencies other than INR?**
`currency` defaults to `INR` when empty and is editable, but the validation logic, amount-in-words parser and formatting are built for Indian rupees and GST.

**Can I use it without Docker?**
Yes — see [25.3](#253-option-b--local-development-with-hot-reload) and [25.4](#254-option-c--the-ai-service-without-docker). You still need ClamAV (or `MALWARE_SCAN=disabled` for development), Tesseract and, for scans, Ollama.

**Where are my exports kept?**
In browser memory until you refresh or clear the sandbox. Download them before leaving.

**Why are some Excel columns blank?**
*Vendor*, *Vendor code*, *Purchase ledger*, *Approved by* and *Approved on* belong to features of the full product (vendor master and approvals) that the sandbox does not have.

**How do I reset the rate limits?**
They live in the backend's memory: `docker compose restart backend`.

**What does "sandbox" mean here?**
A deliberately stateless, accountless build: it demonstrates the entire read → check → review → export loop without storing anything, which makes it safe to try and easy to run.

**Where is the bigger picture?**
[docs/project-plan.md](docs/project-plan.md) describes the full product (tenants, vendors, approvals, integrations, database) and the delivery plan; [docs/deployment/on-premise.md](docs/deployment/on-premise.md) describes the earlier on-premise packaging.

---

*Invoice AI — read it, check it, review it, export it.*
