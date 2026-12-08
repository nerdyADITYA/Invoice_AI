// Aditya: Week 3 schema — immutable extraction versions (plan module 4, "Rules"): each AI run is stored
// with its input fingerprint, engine, model, prompt version, output, tokens, cost and duration.
// Invoices get the headline values from the latest run so the list can show them.

export async function up(knex) {
  await knex.schema.createTable('extractions', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('invoice_id', 36).notNullable().references('invoices.id');
    t.integer('version').unsigned().notNullable();
    t.string('input_sha256', 64).notNullable();
    t.string('text_methods', 50).notNullable();
    t.string('llm_provider', 50).notNullable();
    t.string('model', 100).notNullable();
    t.string('prompt_version', 20).notNullable();
    // { header, lineItems, confidence, qrFound, pageCount, pagesRead } — never updated after insert.
    t.json('output').notNullable();
    t.integer('input_tokens').unsigned().notNullable().defaultTo(0);
    t.integer('output_tokens').unsigned().notNullable().defaultTo(0);
    t.decimal('cost_inr', 12, 4).notNullable().defaultTo(0);
    t.integer('duration_ms').unsigned().notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['invoice_id', 'version']);
    t.index(['tenant_id', 'company_id', 'created_at']);
  });

  await knex.schema.alterTable('invoices', (t) => {
    t.string('extraction_id', 36).nullable().references('extractions.id');
    t.string('invoice_number', 100).nullable();
    t.date('invoice_date').nullable();
    t.string('supplier_name', 200).nullable();
    t.string('supplier_gstin', 15).nullable();
    t.decimal('grand_total', 15, 2).nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('invoices', (t) => {
    t.dropForeign('extraction_id');
    t.dropColumns('extraction_id', 'invoice_number', 'invoice_date', 'supplier_name', 'supplier_gstin', 'grand_total');
  });
  await knex.schema.dropTableIfExists('extractions');
}
