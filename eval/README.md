# Extraction eval

Scores the AI service against hand-labelled invoices (plan section 8.2). Invoice files are confidential:
keep them under `eval/data/` (gitignored) or any folder outside the repo. Results go to `eval/results/` (gitignored).

## Folder layout

One label per invoice, same name, `.json` extension:

```
eval/data/
  sgs-0412.pdf
  sgs-0412.json
  scan-17.jpg
  scan-17.json
```

If two files share a name with different extensions (`scan-17.png`, `scan-17.jpeg`), name the labels
`scan-17.png.json` and `scan-17.jpeg.json` instead.

## Label format

The same field names as the extraction schema (`apps/ai-service/app/schema.py`). Label only the fields you
checked; fields left out are not scored. Use `null` for "not on the document". Dates `YYYY-MM-DD`,
amounts as plain numbers, `gst_rate` as a percentage.

```json
{
  "supplier_name": "Shree Ganesh Steels Pvt Ltd",
  "supplier_gstin": "27AAPFU0939F1ZV",
  "buyer_gstin": "24AAACK1234M1Z5",
  "invoice_number": "SGS/26-27/0412",
  "invoice_date": "2026-12-05",
  "taxable_amount": 188200,
  "cgst": null,
  "igst": 33876,
  "grand_total": 222076,
  "line_items": [
    { "description": "MS Plate 10mm", "hsn_sac": "7208", "quantity": 2.5, "rate": 52000, "taxable_value": 130000 }
  ]
}
```

## Run

With the dev stack up (`docker compose up -d`), from the repo root in PowerShell:

```powershell
$env:AI_SERVICE_TOKEN = (Select-String '^AI_SERVICE_TOKEN=' .env).Line.Split('=', 2)[1]
python eval/score.py eval/data --limit 5
```

Drop `--limit` for the full run. Each result is cached in `eval/results/cache/` by file hash: add `--reuse`
to rescore after editing labels without calling the model again (drop it after changing the prompt or
model). `--all` also extracts files that have no label yet and reports how many fields were filled. Text matching ignores case and extra spaces; amounts match within 0.01.
"By evidence" shows accuracy for values from the e-invoice QR, values found on the page, and values the
model returned but that could not be found on the page — the basis for confidence calibration.
