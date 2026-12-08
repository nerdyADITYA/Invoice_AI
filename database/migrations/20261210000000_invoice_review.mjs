// Aditya: Week 4 schema — the editable working copy of each invoice (header columns + invoice_items),
// field-level change history, latest validation results, and keys for duplicate detection
// (plan modules 5 and 6; amounts DECIMAL(18,2), rates and quantities DECIMAL(18,4)).

const amount = (t, name) => t.decimal(name, 18, 2).nullable();

export async function up(knex) {
  await knex.schema.alterTable('invoices', (t) => {
    t.enu('document_type', ['invoice', 'credit_note', 'debit_note']).nullable();
    t.string('irn', 64).nullable();
    t.string('ack_number', 30).nullable();
    t.date('ack_date').nullable();
    t.boolean('reverse_charge').nullable();
    t.string('original_invoice_number', 100).nullable();
    t.string('supplier_address', 500).nullable();
    t.string('supplier_state', 100).nullable();
    t.string('buyer_name', 200).nullable();
    t.string('buyer_gstin', 15).nullable();
    t.string('buyer_address', 500).nullable();
    t.string('place_of_supply', 100).nullable();
    t.date('due_date').nullable();
    t.string('po_number', 100).nullable();
    t.string('payment_terms', 100).nullable();
    t.string('currency', 3).nullable();
    for (const name of ['subtotal', 'discount', 'taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges', 'tcs', 'round_off']) amount(t, name);
    t.string('amount_in_words', 300).nullable();
    // Duplicate-detection key parts, kept in step with invoice_number / invoice_date on every save.
    t.string('invoice_number_norm', 100).nullable();
    t.string('financial_year', 7).nullable();
    // Optimistic locking for edits: the client sends the version it loaded.
    t.integer('row_version').unsigned().notNullable().defaultTo(0);
    t.json('validation').nullable();
    t.timestamp('validated_at').nullable();
    t.string('updated_by', 36).nullable();
    t.index(['tenant_id', 'company_id', 'supplier_gstin', 'invoice_number_norm', 'financial_year'], 'invoices_dup_gstin_idx');
    t.index(['tenant_id', 'company_id', 'vendor_id', 'invoice_number_norm', 'financial_year'], 'invoices_dup_vendor_idx');
    t.index(['tenant_id', 'company_id', 'irn'], 'invoices_irn_idx');
  });
  await knex.schema.alterTable('invoices', (t) => {
    t.decimal('grand_total', 18, 2).nullable().alter();
  });

  await knex.schema.createTable('invoice_items', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('invoice_id', 36).notNullable().references('invoices.id');
    t.integer('position').unsigned().notNullable();
    t.string('description', 500).nullable();
    t.string('hsn_sac', 20).nullable();
    t.decimal('quantity', 18, 4).nullable();
    t.string('unit', 20).nullable();
    t.decimal('rate', 18, 4).nullable();
    for (const name of ['discount', 'taxable_value']) amount(t, name);
    t.decimal('gst_rate', 7, 4).nullable();
    for (const name of ['cgst', 'sgst', 'igst', 'cess', 'total']) amount(t, name);
    t.index(['tenant_id', 'invoice_id', 'position']);
  });

  // Who changed what (old → new). Also the correction signal for extraction evals.
  await knex.schema.createTable('invoice_field_changes', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('invoice_id', 36).notNullable().references('invoices.id');
    // "grand_total", or "line 3 · rate" for line items.
    t.string('field', 100).notNullable();
    t.text('old_value').nullable();
    t.text('new_value').nullable();
    t.string('changed_by', 36).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['tenant_id', 'invoice_id', 'created_at']);
  });

  // The invoice history screen reads audit entries per invoice.
  await knex.schema.alterTable('audit_logs', (t) => {
    t.index(['tenant_id', 'entity_type', 'entity_id', 'created_at'], 'audit_logs_entity_idx');
  });
}

export async function down(knex) {
  await knex.schema.alterTable('audit_logs', (t) => t.dropIndex([], 'audit_logs_entity_idx'));
  await knex.schema.dropTableIfExists('invoice_field_changes');
  await knex.schema.dropTableIfExists('invoice_items');
  await knex.schema.alterTable('invoices', (t) => {
    t.dropIndex([], 'invoices_dup_gstin_idx');
    t.dropIndex([], 'invoices_dup_vendor_idx');
    t.dropIndex([], 'invoices_irn_idx');
    t.dropColumns(
      'document_type', 'irn', 'ack_number', 'ack_date', 'reverse_charge', 'original_invoice_number', 'supplier_address', 'supplier_state',
      'buyer_name', 'buyer_gstin', 'buyer_address', 'place_of_supply', 'due_date', 'po_number', 'payment_terms', 'currency', 'subtotal',
      'discount', 'taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges', 'tcs', 'round_off', 'amount_in_words',
      'invoice_number_norm', 'financial_year', 'row_version', 'validation', 'validated_at', 'updated_by',
    );
  });
}
