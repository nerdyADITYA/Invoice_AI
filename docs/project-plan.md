# Invoice AI Automation
## Project Development Plan — v2

**Project:** Invoice AI
**Company:** Ampitics
**Project Type:** AI-powered invoice processing and accounting automation
**Architecture:** Modular monolith + separate AI service, integration-ready
**Deployment:** Cloud first; on-premise from the same release when a customer requires it
**Primary Goal:** Automate supplier invoice processing for Indian SME manufacturers using OCR, AI extraction, deterministic validation, human review and configurable accounting exports.

---

## What changed from v1

| Area | v1 | v2 |
|---|---|---|
| MVP scope | Almost every feature "Must have" in 8 weeks | Pilot MVP trimmed to one complete workflow; the rest moved to Phase 2 |
| Accounting export | Excel + ERP only | **Tally export added as Must have** (target customers use Tally) |
| GST handling | Format checks and arithmetic only | E-invoice QR/IRN, GSTIN checksum, place of supply, document types, financial year, retention |
| Confidence | Model-reported scores | Confidence derived from deterministic cross-checks |
| Data model | Tenants only | Tenant → Company (GSTIN/branch) hierarchy |
| Status model | One status list incl. Exported/Posted | Workflow status separate from export/posting status |
| Queue | BullMQ shared with Python (not workable) | Node worker owns BullMQ and calls the AI service over internal HTTP |
| Approvals | Roles did not match thresholds; no segregation of duties | Roles aligned; editor cannot approve the same invoice |
| Email ingestion | Mailbox OAuth in MVP | Per-tenant forwarding address in MVP; OAuth mailboxes in Phase 2 |
| Testing | Eval dataset and security tests late | Eval dataset in Week 1; cross-tenant test from Week 1 |
| Success criteria | "Sufficiently accurate" | Numeric targets |
| Missing items | — | Lead-time tasks, data privacy, retention, licensing, monitoring, revision workflow |

---

# 1. Project Overview

Invoice AI receives supplier invoices, extracts structured data, validates it with deterministic rules, routes it through human review and approval, and exports it to Excel, Tally or an ERP.

It runs in three commercial modes from **one codebase**:

1. **Standalone** — Excel or Tally as the accounting output.
2. **With Ampitics ERP** — bundled module via a dedicated adapter.
3. **With a third-party ERP** — via an adapter implementing a common interface.

## 1.1 Core Objectives

- Reduce manual invoice data entry.
- Extract invoice data reliably, preferring verified sources (e-invoice QR) over AI.
- Validate GST, arithmetic and duplicates with deterministic rules.
- Keep a human in the loop for every invoice until accuracy is proven.
- Approve invoices through a configurable, auditable workflow.
- Export to Excel and Tally; post to ERPs through adapters.
- Keep complete, immutable processing and audit history.

## 1.2 Non-goals for the pilot MVP

- WhatsApp notifications or intake.
- Third-party ERP connectors (the interface exists; no connector is built).
- On-premise packaging (the code stays deployable on-prem; the package is built on demand).
- Payments, anomaly detection, AI agents, advanced analytics.

---

# 2. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React + Vite, Tailwind CSS |
| Backend | Node.js + Express (modular monolith) |
| AI / document service | Python + FastAPI |
| Database | MySQL 8 |
| Background jobs | Redis + BullMQ (Node only) |
| OCR | Pluggable provider (cloud OCR or local engine) |
| AI extraction | Pluggable LLM provider, structured JSON output; local model option for on-prem |
| QR decoding | Python QR/barcode library for e-invoice signed QR |
| Excel | ExcelJS (Node) — single library for import and export |
| Authentication | JWT access tokens + rotating refresh tokens |
| API documentation | OpenAPI / Swagger |
| File storage | S3-compatible (cloud) / local volume (on-prem) behind one storage interface |
| Malware scanning | ClamAV (or provider equivalent) on upload |
| Observability | Structured JSON logs, metrics, error tracking, alerting |
| Deployment | Docker, Docker Compose, Nginx |
| Version control / CI | Git + GitHub + GitHub Actions |

## 2.1 Architecture Principles

- Modular monolith for the Node backend; module boundaries match the folder structure.
- The Python service is stateless and internal-only: it receives a document reference, returns extraction output. It never writes to the business database.
- **Job flow:** Node enqueues a BullMQ job → a Node worker calls `POST /internal/v1/extract-invoice` on the AI service (service-to-service auth) → the worker stores results and advances the workflow. This avoids a cross-language queue.
- All long-running work runs as jobs with IDs; HTTP requests never wait on extraction.
- ERP-specific logic lives only in adapters, never in the core invoice schema.
- Tenant isolation is enforced in one data-access layer, not by convention in each query.
- Business rules (thresholds, tolerances, approval chains) are configuration, not code.
- Same versioned release for cloud and on-prem.

---

# 3. Tenancy Model

```
Tenant (customer organisation / subscription)
 └── Company (legal entity or branch — one GSTIN each)
      ├── Vendors
      ├── Invoices
      └── Approval workflows
```

- A tenant can have several companies (manufacturers often have multiple GSTINs or plants).
- Users belong to a tenant and are granted access per company.
- Every tenant-owned row carries `tenant_id`; company-scoped rows also carry `company_id`.
- Tenant and company are resolved server-side from the session, never from request input.
- MySQL has no row-level security, so all queries go through a scoped repository layer that injects `tenant_id` (and `company_id`). Raw queries outside it are blocked in code review and lint.
- A cross-tenant access test suite exists from Week 1 and runs in CI.

---

# 4. Core Modules

## Module 1: Authentication, Tenants and Users

### Features
- Login, logout, password reset, refresh-token rotation.
- Tenant creation (sales-led for the pilot; self-serve registration later).
- Company (GSTIN/branch) management.
- User invitation, activation, deactivation.
- Role-based access control, scoped per company.
- Audit of all security-relevant actions.

### Roles

| Role | Permissions |
|---|---|
| Super Admin | Platform and tenant management (Ampitics staff only) |
| Company Admin | Company configuration, users, approval rules, integrations |
| Accountant | Upload, review, edit, submit invoices; export |
| Approver | Approve or reject invoices within assigned limits |
| Viewer | Read-only access to permitted records |

Approval levels (e.g. "Accounts Manager", "Authorized Manager") are **approval limits assigned to Approver users**, not separate roles. See Module 7.

### Rules
- **Segregation of duties:** a user who edited an invoice's extracted data cannot approve that invoice. Company Admins can relax this per company, and the override is audited.

---

## Module 2: Vendor Management

### Features
- Create, edit, deactivate vendors (no hard delete once invoices exist).
- Search and filter.
- Import from Excel/CSV with column mapping, preview and error report.
- Export.
- Vendor invoice history.

### Vendor fields
Name, vendor code, GSTIN, PAN (derived from GSTIN where present), address, state, state code, contact person, email, phone, default purchase ledger, default tax configuration, payment terms, TDS section and rate (optional), MSME status (optional, affects payment-term monitoring), status.

### AI integration
1. Extract supplier name and GSTIN.
2. Match by GSTIN first (exact), then fuzzy name match.
3. Exact GSTIN match → auto-link. Name-only match → suggest. No match → flag "Unknown vendor".
4. Authorised users can create a vendor from extracted data.

---

## Module 3: Document Intake and Storage

### Supported formats
PDF, JPG, JPEG, PNG. Configurable size limit (default 20 MB) and page limit.

### Intake methods (MVP)
1. Single upload (drag and drop).
2. Bulk upload.
3. **Email forwarding address** per company (e.g. `<company-slug>@in.<domain>`), processed by an inbound mail service.
4. API submission (authenticated, rate-limited).

Phase 2: connected Gmail / Microsoft 365 mailboxes via OAuth; WhatsApp intake.

### On upload
- Validate type by content (magic bytes), not extension.
- Malware scan; quarantine failures.
- Compute SHA-256 fingerprint; flag exact re-uploads immediately.
- Store the original immutably; store metadata in MySQL.
- Detect and split multi-invoice PDFs (Phase 1: user can split manually in the review screen; Phase 2: automatic).
- Classify the document (invoice, credit note, debit note, not-an-invoice). Non-invoices are set aside, not processed.

### Workflow status (single field, backend-controlled)

```
Received → Queued → Processing → Needs Review → Pending Approval → Approved
                         │              │                │
                         ▼              ▼                ▼
                  Processing Failed  (edit / revalidate)  Rejected → Needs Review
```

- **Needs Review** covers both "extracted" and "validation failed"; the validation results show which.
- Status transitions are defined in one state machine in the backend. The frontend requests actions (`submit`, `approve`, `reject`), never statuses.

### Output status (separate fields)
- `export_status`: Not Exported / Exported (with export batch ID and timestamp).
- `posting_status` per integration: Not Posted / Posting / Posted / Failed (with ERP reference).

An invoice can be both exported and posted; these are not workflow stages.

---

## Module 4: Extraction

### Extraction order (cheapest and most reliable first)

1. **E-invoice signed QR code.** B2B invoices from suppliers above the notified e-invoicing turnover threshold carry a signed QR with IRN, supplier/buyer GSTIN, invoice number, date, total value and item count. Decode it and mark these fields as verified. (Signature verification against the published GSTN public key: Phase 2.)
2. **Native PDF text** for digital PDFs.
3. **OCR** for scanned PDFs and images, keeping word-level bounding boxes.
4. **LLM structured extraction** over the text/OCR output for everything not already verified, returning JSON that conforms to a fixed schema.

### Extraction fields

- **Document:** type (invoice / credit note / debit note), IRN, e-invoice ack number and date, reverse-charge flag, original invoice reference (for credit/debit notes).
- **Supplier:** name, GSTIN, address, state, state code.
- **Buyer:** name, GSTIN, address, state; place of supply.
- **Invoice:** number, date, due date, PO number, payment terms, reference number, currency (default INR).
- **Line items:** description, HSN/SAC, quantity, unit, rate, discount, taxable value, GST rate, CGST, SGST, IGST, cess, line total.
- **Totals:** subtotal, discount, taxable amount, CGST, SGST, IGST, cess, other charges, TCS, round-off, grand total, amount in words.

Each extracted field stores: value, source (`qr` / `text` / `ocr+llm` / `user`), page number and bounding box where available.

### Confidence

LLM self-reported confidence is poorly calibrated and is not used on its own. Field confidence is computed from checks:

| Signal | Effect |
|---|---|
| Value from e-invoice QR | Verified |
| GSTIN passes checksum and matches vendor master | High |
| Value found verbatim in OCR/text with a bounding box | Raises |
| Line items sum to taxable amount; tax + taxable = total | Raises all involved fields |
| Amount in words matches grand total | Raises grand total |
| Arithmetic fails / value not found in text | Low |

Thresholds for "highlight for review" are configurable. Calibration is measured against the eval dataset (Section 8).

### Rules
- AI output is never treated as verified and never approves anything.
- Each run is stored as an immutable extraction version (input fingerprint, provider, model, prompt version, output, cost, duration).
- Providers (OCR and LLM) are configurable per deployment and per tenant.
- **Data privacy:** tenants can choose which providers may receive their documents. On-prem deployments can use local OCR and a local model. Cloud LLM calls must use providers that do not train on submitted data. This is disclosed in the customer contract (DPDP Act compliance to be reviewed by counsel).
- Track LLM/OCR cost per invoice and per tenant.

---

## Module 5: Validation Engine

Deterministic rules only. Every rule has an ID, severity and configuration.

### A. Basic
- Mandatory fields present.
- Invoice date valid and not in the future; due date not before invoice date.
- **GSTIN:** 15-character format, valid state code, valid **check digit**.
- Buyer GSTIN matches one of the tenant's company GSTINs (catches invoices billed to the wrong entity).
- Numeric fields valid; no negative quantities (except on credit notes).
- Item descriptions present.

### B. Tax
- **Place of supply:** supplier state = place of supply → CGST + SGST expected; otherwise → IGST expected. Flag the wrong tax type.
- CGST = SGST on intra-state invoices.
- Tax amount = taxable value × rate per line, within tolerance.
- GST rate is one of the configured valid slabs.
- Reverse-charge invoices: no tax charged by supplier.

### C. Arithmetic
- Quantity × rate − discount = taxable value per line.
- Sum of lines = header totals.
- Taxable + taxes + cess + other charges + TCS ± round-off = grand total.
- Configurable tolerances (default ₹1 per line, ₹1 on totals; round-off ≤ ₹0.99 — verify with pilot customer).

### D. Duplicate detection
Key: tenant + company + vendor (or supplier GSTIN) + normalised invoice number + **financial year (April–March)**.

| Match | Result |
|---|---|
| Same SHA-256 fingerprint | Exact duplicate (blocked) |
| Same IRN | Exact duplicate (blocked) |
| Same key | Duplicate (failed) |
| Same vendor + amount + date within N days, different number | Possible duplicate (warning) |

Number normalisation: case, whitespace, leading zeros, separators (`/`, `-`). Authorised users resolve exceptions with a reason, audited.

### E. Purchase order matching (Phase 2)
Match PO number, supplier, items, quantities, rates and totals; flag discrepancies. Requires PO data via Excel import or ERP sync.

### Result shape
Rule ID, message, severity (Passed / Warning / Failed), affected field, expected value, actual value, resolution status, resolved by, resolution reason.

---

## Module 6: Review and Correction

### Layout
- **Left:** original document viewer with zoom and page navigation. Selecting a field highlights its bounding box on the page.
- **Right:** supplier, buyer, invoice details, line items, taxes, totals; confidence indicator per field; validation messages linked to fields.

### Features
- Edit fields; add/remove line items; split a multi-invoice document.
- Correct vendor mapping; create vendor from extraction.
- Recalculate totals and re-run validation on save.
- Save draft; submit for approval.
- View field-level change history (who, when, old → new).
- Keyboard-first navigation for high-volume users.

### Rules
- Only Accountants and Company Admins can edit.
- Every change is audited at field level. User corrections are also stored as training/eval signal.
- Approved invoices are read-only (see Revision workflow).

### Revision workflow for approved invoices
1. An authorised user requests a revision with a reason.
2. If the invoice was **not yet exported or posted**: it returns to Needs Review, a new revision number is created, and it goes through approval again. Previous revision is kept.
3. If it **was exported or posted**: the system creates a reversal record for the export/ERP side (ERP adapter `reverseInvoice` where supported, or a reversal row in the next export) and then follows step 2.
4. All revisions remain visible in history.

---

## Module 7: Approval Workflow

### Features
- Submit, approve, reject (reason mandatory), comment.
- Approval chains configured per company by amount band.
- Approvers assigned approval limits.
- Pending queue, reminders (email in MVP; WhatsApp in Phase 2).
- Full approval history.

### Example configuration (per company)

| Grand total | Required approval |
|---|---|
| Up to ₹10,000 | One Approver with limit ≥ ₹10,000 |
| ₹10,001–₹50,000 | One Approver with limit ≥ ₹50,000 |
| Above ₹50,000 | Two Approvers in sequence, final one with unlimited limit |

### Rules
- Invoices with Failed validations cannot be approved unless each failure is resolved or overridden by a user with override permission; overrides are audited.
- Only assigned or eligible approvers can act.
- Segregation of duties (Module 1) applies.
- Pilot MVP may ship with single-step approval and add multi-step sequences in Week 5 if time allows.

---

## Module 8: Integrations

### A. Excel / CSV (MVP)
- **Import:** vendors, (Phase 2) purchase orders. Column mapping, preview, row-level errors, downloadable error report.
- **Export:** invoice headers, line items, by supplier, by tax rate, by date range, approved only. Configurable templates. Each export creates an export batch recorded against the invoices.

### B. Tally (MVP — deferred, see Week 5)
- Export approved invoices as Tally-importable XML purchase vouchers.
- Map vendors to Tally ledgers and tax lines to Tally tax ledgers (per company mapping).
- Export batch recorded; re-export is idempotent (same batch ID → same voucher identifiers).
- Phase 2: direct push to Tally via its local HTTP/XML interface for on-prem or desktop-agent setups.

### C. Ampitics ERP (Bundled release)
Dedicated adapter. Vendor sync, invoice posting, ledger and tax mapping, posting response handling, reference storage. PO sync in Phase 2.

Workflow: approve → map → preview → post (with idempotency key = invoice ID + revision) → store ERP reference and status → retry with backoff on failure → surface failures in the integration log.

**Dependency:** the Ampitics ERP API contract (endpoints, auth, idempotency support, error codes) must be agreed by end of Week 2.

### D. Third-party ERP (interface in MVP, connectors in Phase 2)

```javascript
class ERPAdapter {
  async testConnection() {}
  async fetchVendors() {}
  async fetchPurchaseOrders() {}
  async fetchItems() {}
  async mapInvoice(invoice) {}
  async previewInvoice(invoice) {}
  async postInvoice(invoice, idempotencyKey) {}
  async reverseInvoice(referenceId, reason) {}
  async getPostingStatus(referenceId) {}
}
```

Excel and Tally exports implement the same mapping/preview/export path so the core has one integration flow.

### E. Email
- **MVP:** per-company inbound forwarding address. Customers set an auto-forward rule from their accounts mailbox. Records sender, subject, message ID; skips already-processed attachments (by message ID + attachment fingerprint); notifies on failures.
- Allow-list of sender domains per company (optional) to limit spam processing.
- **Phase 2:** connected mailboxes. Microsoft 365 via Graph API; Gmail via OAuth, which needs Google app verification and a security assessment for restricted scopes — start that process early if Gmail is required.

### F. WhatsApp (Phase 2)
Official WhatsApp Business Platform or an authorised BSP. Notifications: invoice received, processed, pending approval, reminders, failures, with secure links. Requires Meta business verification, pre-approved templates and recorded user opt-in. Start verification in Week 1 so it is ready for Phase 2.

### Credentials
All integration credentials encrypted at rest (envelope encryption, key outside the database); never logged; never returned by APIs after creation.

---

## Module 9: Dashboard and Reports

### MVP dashboard
Invoices received, pending review, pending approval, failed, duplicates caught, approved, exported/posted; average time from receipt to approval; field correction rate.

### MVP reports (filterable by date, company, vendor, status; exportable to Excel)
- Invoice register.
- GST summary (by rate and tax type).
- Pending approval report.
- Exception report (failed validations, duplicates, processing failures).

### Phase 2 reports
Vendor-wise, tax-wise, ERP sync report, user activity, **GSTR-2B reconciliation** (match purchase invoices against the supplier-filed GSTR-2B to identify input tax credit at risk), TDS report, MSME payment-term report.

---

# 5. Database Architecture

MySQL 8, shared schema with `tenant_id` for cloud; separate deployment and database for on-prem.

## 5.1 Tables

**Tenancy & auth:** `tenants`, `companies`, `tenant_settings`, `company_settings`, `users`, `user_company_access`, `roles`, `permissions`, `role_permissions`, `user_roles`, `refresh_tokens`

**Vendors:** `vendors`, `vendor_contacts`, `vendor_ledger_mappings`

**Documents:** `documents`, `document_processing_jobs`, `email_ingestion_logs`

**Invoices:** `invoices`, `invoice_revisions`, `invoice_items`, `invoice_extractions` (immutable versions incl. provider, model, prompt version, cost), `invoice_field_sources` (source, page, bounding box), `invoice_field_changes`, `validation_runs`, `validation_results`, `duplicate_resolutions`

**Approvals:** `approval_rules`, `approval_steps`, `approver_limits`, `approval_actions`

**Integrations:** `integrations`, `integration_field_mappings`, `export_batches`, `export_batch_items`, `integration_jobs`, `integration_logs`, `erp_posting_references`

**Communication:** `inbound_email_addresses`, `notifications`, `notification_templates`

**System:** `audit_logs` (append-only), `background_job_logs`, `application_settings`, `licenses` (on-prem)

## 5.2 Rules
1. Every tenant-owned row has `tenant_id`; company-scoped rows also have `company_id`.
2. All access through the scoped repository layer.
3. Composite indexes lead with `tenant_id` (and `company_id`).
4. `DECIMAL(18,2)` for amounts, `DECIMAL(18,4)` for rates and quantities. Never floats.
5. UUIDv7 primary keys (time-ordered, index-friendly).
6. `created_at`, `updated_at`, `created_by`, `updated_by` on business tables.
7. `audit_logs` is append-only: the application DB user has no `UPDATE`/`DELETE` on it.
8. Original documents in file storage; metadata and fingerprint in MySQL.
9. Integration credentials encrypted.
10. Migrations versioned and run automatically on deploy; tested for upgrade from the previous release.
11. Backups automated; restore tested monthly and before each pilot.
12. **Retention:** invoices, documents and audit logs kept for at least the statutory GST record period (72 months from the relevant annual return due date under the CGST Act — confirm with a CA). Tenant data deletion on contract end follows the customer agreement and is itself audited.

---

# 6. API Architecture

Versioned REST under `/api/v1`. Long-running operations return a job ID.

### Auth
`POST /auth/login`, `POST /auth/logout`, `POST /auth/refresh`, `GET /auth/me`, `POST /auth/forgot-password`, `POST /auth/reset-password`

### Companies & users
`GET|POST /companies`, `PATCH /companies/:id`, `GET|POST /users`, `PATCH /users/:id`, `POST /users/invite`

### Vendors
`GET|POST /vendors`, `GET|PATCH /vendors/:id`, `POST /vendors/import`, `GET /vendors/export`

### Invoices
| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/invoices` | List (filters, pagination) |
| POST | `/invoices/upload` | Upload one or many |
| GET | `/invoices/:id` | Details incl. current revision |
| PATCH | `/invoices/:id` | Edit fields (Needs Review only) |
| POST | `/invoices/:id/reprocess` | Queue re-extraction |
| POST | `/invoices/:id/validate` | Re-run validation |
| GET | `/invoices/:id/extractions` | Extraction versions |
| GET | `/invoices/:id/history` | Field changes, actions, revisions |
| POST | `/invoices/:id/submit` | Submit for approval |
| POST | `/invoices/:id/approve` | Approve |
| POST | `/invoices/:id/reject` | Reject (reason required) |
| POST | `/invoices/:id/revise` | Start revision of an approved invoice |
| POST | `/invoices/:id/duplicates/:dupId/resolve` | Resolve duplicate flag |
| GET | `/approvals/pending` | Approver queue |
| GET | `/jobs/:id` | Job status |

### Exports & integrations
`POST /exports` (Excel or Tally, returns batch), `GET /exports/:id`, `GET|POST /integrations`, `POST /integrations/:id/test`, `POST /integrations/:id/sync`, `GET /integrations/:id/logs`, `POST /integrations/:id/preview`, `POST /integrations/:id/post`

### Internal AI service (service-to-service auth, not exposed through Nginx)
`POST /internal/v1/extract-invoice`, `POST /internal/v1/classify-document`, `GET /internal/v1/health`

### Cross-cutting
- Rate limiting per user and per API key.
- Idempotency-Key header honoured on upload, export and post.
- Inbound webhooks (email service, WhatsApp) verified by signature.

---

# 7. Folder Structure

```text
invoice-ai/
├── apps/
│   ├── frontend/            # React + Vite
│   │   └── src/{app,components,layouts,pages,hooks,services,store,utils}
│   ├── backend/             # Express modular monolith
│   │   └── src/
│   │       ├── config/ middleware/ database/ jobs/ queues/ utils/
│   │       ├── modules/{auth,tenants,companies,users,vendors,documents,
│   │       │            invoices,validations,approvals,exports,
│   │       │            integrations,notifications,dashboard,audit}/
│   │       └── server.js
│   └── ai-service/          # FastAPI
│       └── app/{api,core,qr,ocr,extraction,schemas,providers,services}/main.py
├── integrations/
│   ├── excel/  tally/  ampitics-erp/  erp-adapter-interface/
│   └── email/  whatsapp/
├── database/{migrations,seeds}
├── eval/                    # invoice dataset (gitignored docs), ground truth, scoring scripts
├── infrastructure/{docker,cloud,on-premise,nginx}
├── docs/{architecture,api,integrations,deployment}
├── tests/{unit,integration,e2e,security}
├── docker-compose.yml
├── .env.example
└── README.md
```

---

# 8. Quality Targets and Testing

## 8.1 Pilot success targets

| Metric | Target |
|---|---|
| Header field accuracy (after extraction, before review) | ≥ 95% |
| Line-item field accuracy | ≥ 90% |
| Grand total and GST amounts exact | ≥ 98% |
| Median human review time per invoice | ≤ 2 minutes |
| Invoices fully processed without engineer help | ≥ 95% |
| Duplicates caught in pilot data | 100% of exact; report possible |
| Cross-tenant data incidents | 0 |
| Processing time, upload → Needs Review (p95) | ≤ 2 minutes |

Baseline current processing time is recorded in pilot Days 1–3 so improvement can be measured.

## 8.2 AI evaluation (starts Week 1)
- Collect **50–100 real invoices** from the pilot prospect (under NDA) plus public samples: digital PDFs, scans, photos, CGST/SGST and IGST, discounts, multi-page, multi-line, credit notes, poor scans, e-invoices with QR.
- Hand-label ground truth.
- Scoring script reports field accuracy, line-item accuracy, confidence calibration, cost and latency per provider/model/prompt version.
- Run on every extraction change in CI (on a small subset) and fully before each release.

## 8.3 Backend
Auth, RBAC, segregation of duties, **cross-tenant access (from Week 1)**, state machine transitions, validation rules (table-driven tests incl. GSTIN checksum and place of supply), duplicate detection incl. FY boundary, approval rules, idempotent export/post, audit completeness.

## 8.4 Integration
Excel import/export, Tally XML imports cleanly into a real Tally instance, Ampitics ERP posting/timeout/retry/duplicate request, inbound email parsing and dedup.

## 8.5 Security (continuous, with a focused pass in Week 7)
Unauthorised and cross-tenant access, upload validation and malware, credential storage, JWT handling, rate limiting, webhook signatures, SQL injection, sensitive data in logs, dependency scanning in CI.

---

# 9. Development Plan

## Week 0 / Week 1 — Lead-time items (start immediately, run in parallel)
- Sign pilot customer intent and NDA; collect sample invoices.
- Agree Ampitics ERP API contract (deadline: end of Week 2).
- Obtain a Tally instance and confirm the target voucher format with the pilot customer's accountant.
- Choose OCR and LLM providers; confirm data-processing terms.
- Start Meta business verification for WhatsApp (needed in Phase 2).
- Confirm GST rule details with a CA: tolerances, retention period, document types in scope.

## Week 1 — Foundation
- Monorepo, Docker Compose (frontend, backend, worker, ai-service, MySQL, Redis, Nginx), CI.
- Auth, tenants, companies, users, RBAC.
- Scoped repository layer + cross-tenant test suite.
- Audit log infrastructure.
- Eval dataset labelled; scoring script skeleton.

**Deliverable:** running foundation with login, tenants/companies and isolation tests in CI.

## Week 2 — Vendors, Intake, Jobs
- Vendor CRUD and Excel import.
- Upload (single, bulk) with content-type check, malware scan, fingerprint.
- Storage interface (S3 / local).
- Invoice state machine; BullMQ jobs; worker → AI service call (stub extraction).
- Invoice list and detail pages.

**Deliverable:** documents can be uploaded, queued and tracked.

## Week 3 — Extraction
- E-invoice QR decoding.
- Native text + OCR with bounding boxes.
- LLM structured extraction (header + line items) against schema.
- Check-based confidence.
- Extraction versions, cost tracking, retry of failed jobs.
- First full eval run; record baseline accuracy.

**Deliverable:** real invoices extracted with measured accuracy.

## Week 4 — Validation and Review
- Validation engine: basic, GSTIN checksum, place of supply, tax, arithmetic, duplicates with FY key.
- Review screen: document viewer with field highlighting, editable fields and line items, validation panel, re-validate, field history.
- Vendor matching and create-from-extraction.

**Deliverable:** accountant can review and correct any invoice end to end.

## Week 5 — Approval and Exports
- Approval rules, limits, submit/approve/reject, segregation of duties.
- Revision workflow (pre-export case; post-export reversal in Phase 2 if time is short).
- Excel export with templates and export batches.
- ~~Tally XML export with ledger mapping~~ — **deferred (decision 2026-12-08):** no Tally instance or Tally expertise on the team yet. Excel is the only accounting output until a pilot accountant can confirm the voucher format and test imports. The export flow stays format-neutral so Tally can be added as a second format.
- Second eval run; prompt/extraction fixes from Week 3–4 findings.

**Deliverable:** complete standalone workflow: upload → approved → Excel (Tally later, see above).

## Week 6 — Email, Dashboard, Ampitics ERP
- Inbound forwarding address and email ingestion.
- MVP dashboard and four MVP reports.
- ERP adapter interface; Ampitics ERP adapter with preview, idempotent post, retry and logs (if the API contract was delivered on time; otherwise moves to Phase 2 and pilot uses Tally/Excel).
- Email notifications for pending approvals and failures.

**Deliverable:** pilot feature set complete.

## Week 7 — Hardening
- Security test pass; fix findings.
- Load test: e.g. 500 invoices in one bulk upload.
- Cloud deployment with HTTPS, monitoring, alerting, backups.
- Restore test from backup.
- Deployment and user documentation; pilot onboarding checklist.

**Deliverable:** pilot-ready release candidate.

## Week 8 — Pilot start
- Configure pilot tenant, companies, users, approval rules, Tally/Excel mapping.
- Import vendors.
- Process historical invoices and compare with existing records.
- Train users; begin live parallel processing (continues per Section 10).

**Deliverable:** pilot customer processing live invoices.

## Phase 2 (after pilot, prioritised by pilot feedback)
1. GSTR-2B reconciliation.
2. PO import and matching.
3. Connected mailboxes (Microsoft 365, then Gmail).
4. WhatsApp notifications.
5. On-premise Docker package with licence keys, upgrade and rollback scripts.
6. First third-party ERP connector (driven by a paying customer).
7. Automatic multi-invoice splitting; QR signature verification.
8. TDS handling and remaining reports.
9. Self-serve registration and subscription billing.

---

# 10. Pilot Plan (30 days)

**Target customer:** Indian manufacturer, 50–150 employees, regular supplier invoices, Tally or Excel accounting, small accounts team, manual entry today.

| Days | Phase | Activities |
|---|---|---|
| 1–3 | Discovery | Map current process, invoice sources and formats; record baseline time per invoice; confirm Tally/Excel output format |
| 4–7 | Configuration | Tenant, companies, users, approval rules, vendor import, ledger mapping, forwarding address |
| 8–14 | Controlled test | Process historical invoices; compare with posted records; fix extraction and mapping issues; test duplicates |
| 15–23 | Live parallel run | New invoices through Invoice AI alongside the current process; daily review of failures and corrections |
| 24–27 | Evaluation | Measure against Section 8.1 targets and baseline |
| 28–30 | Conversion | Present results, close open issues, agree deployment model, commercial terms and support |

**Success:** Section 8.1 targets met (or a clear plan to meet them), users work independently, approved invoices import cleanly into Tally/ERP, no security or isolation incidents, customer confirms measurable value.

---

# 11. Deployment

## Cloud (pilot)
Frontend, backend + worker, AI service, MySQL, Redis, S3-compatible storage, Nginx, HTTPS, centralised logs, metrics, error tracking, alerting, automated backups.

## On-premise (Phase 2, same release)
Docker Compose package: frontend, backend + worker, AI service (local OCR/LLM option), MySQL, Redis, local storage, Nginx. Includes environment-based config, automatic migrations, backup/restore scripts, health checks, log rotation, licence key, documented upgrade and rollback. Hardware sizing guide (especially if running a local LLM).

---

# 12. Operations and Commercial Readiness

- **Monitoring:** job queue depth, extraction failure rate, LLM cost per tenant, API error rate; alerts to the team.
- **Support:** in-app "report a problem" on an invoice that attaches its ID and extraction version.
- **Billing (Phase 2):** usage metering per tenant (invoices processed) from day one so pricing can be set from real data.
- **Licensing:** signed licence file for on-prem with tenant, expiry and limits.

## Commercial packages
- **A — Standalone:** extraction, validation, review, approval, Excel and Tally export, email intake, dashboard and reports.
- **B — With Ampitics ERP:** A + direct Ampitics ERP posting and vendor sync (PO matching when available).
- **C — With existing ERP:** A + custom adapter, mapping, posting, logs.

Excel and Tally export remain available in every package.

---

# 13. MVP Scope

| Feature | Pilot MVP | Phase 2 |
|---|---|---|
| Auth, RBAC, tenants, companies | ✔ | |
| Tenant isolation tests | ✔ | |
| Vendor management + Excel import | ✔ | |
| Upload (single, bulk, API) | ✔ | |
| Email intake via forwarding address | ✔ | |
| Connected mailbox (OAuth) | | ✔ |
| E-invoice QR, OCR, LLM extraction | ✔ | |
| Check-based confidence | ✔ | |
| Validation incl. GST rules and duplicates | ✔ | |
| Review and correction | ✔ | |
| Approval (configurable bands) | ✔ | |
| Revision workflow (before export) | ✔ | |
| Revision with reversal (after export/post) | | ✔ |
| Audit history | ✔ | |
| Excel export | ✔ | |
| Tally export | ✔ | |
| MVP dashboard + 4 reports | ✔ | |
| Ampitics ERP adapter | ✔ if API ready by Week 2 | ✔ otherwise |
| ERP adapter interface | ✔ | |
| Third-party ERP connectors | | ✔ |
| PO matching | | ✔ |
| GSTR-2B reconciliation | | ✔ |
| WhatsApp notifications | | ✔ |
| On-prem package | | ✔ |
| WhatsApp intake, anomaly detection, payments, AI agents | | Future |

---

# 14. Development Principles

1. Invoice AI is an independent product; Ampitics ERP is one adapter.
2. Prefer verified data (e-invoice QR, vendor master) over AI extraction.
3. AI extracts and suggests; deterministic rules validate; humans approve.
4. Excel and Tally are first-class outputs, not fallbacks.
5. Tenant isolation is enforced structurally and tested continuously.
6. Every financial action is auditable and every integration failure is recoverable.
7. Measure accuracy against real invoices from Week 1.
8. Ship one complete workflow before adding breadth.
9. Let the pilot customer's feedback set Phase 2 priorities.

---

# 15. Definition of Done (Pilot MVP)

- Ampitics can create a tenant with one or more companies; users log in with correct permissions.
- Vendors can be created and imported.
- Invoices arrive by upload, bulk upload, API and email forwarding.
- E-invoice QR data is used when present; other invoices are extracted by OCR + LLM with header and line items.
- Field confidence and source highlighting are shown in review.
- Validation flags GSTIN, place-of-supply, tax, arithmetic and duplicate issues.
- Accountants correct data; approvers approve or reject under configured rules with segregation of duties.
- Every important action is in the audit log.
- Approved invoices export to Excel and import cleanly into Tally.
- Ampitics ERP receives approved invoices through its adapter (if in scope per Week 2 decision).
- The ERP adapter interface is documented.
- Cloud deployment runs with monitoring, backups and a tested restore.
- Cross-tenant and permission tests pass in CI.
- Section 8.1 accuracy targets are measured on the eval dataset and reported.
- The pilot customer completes the end-to-end workflow on live invoices.

**Objective:** a reliable, independently sellable Invoice AI that works with Excel and Tally from day one, integrates with Ampitics ERP, and is ready to add third-party ERPs and on-prem deployments driven by paying customers.
