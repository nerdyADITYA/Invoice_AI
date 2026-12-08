// Aditya: Week 2 schema — vendor master, stored original documents, and invoices with a
// backend-controlled status. Extraction tables arrive in Week 3. See plan sections 4 and 5.

const timestamps = (knex, t) => {
  t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  t.timestamp('updated_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP'));
};

export async function up(knex) {
  await knex.schema.createTable('vendors', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('name', 200).notNullable();
    t.string('code', 50).nullable();
    t.string('gstin', 15).nullable();
    t.string('pan', 10).nullable();
    t.string('state_code', 2).nullable();
    t.string('address', 500).nullable();
    t.string('contact_person', 200).nullable();
    t.string('email', 254).nullable();
    t.string('phone', 30).nullable();
    t.string('purchase_ledger', 200).nullable();
    t.string('payment_terms', 100).nullable();
    t.enu('status', ['active', 'inactive']).notNullable().defaultTo('active');
    t.string('created_by', 36).nullable();
    timestamps(knex, t);
    t.unique(['company_id', 'gstin']);
    t.unique(['company_id', 'code']);
    t.index(['tenant_id', 'company_id', 'name']);
  });

  // Originals are immutable: rows are never updated and files are written once.
  await knex.schema.createTable('documents', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('storage_key', 300).notNullable();
    t.string('original_name', 255).notNullable();
    t.string('mime_type', 50).notNullable();
    t.integer('size_bytes').unsigned().notNullable();
    t.string('sha256', 64).notNullable();
    t.enu('source', ['upload', 'api', 'email']).notNullable();
    t.string('uploaded_by', 36).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    // Exact re-uploads of the same file to the same company are blocked.
    t.unique(['company_id', 'sha256']);
    t.index(['tenant_id', 'company_id']);
  });

  await knex.schema.createTable('invoices', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('document_id', 36).notNullable().references('documents.id');
    t.string('vendor_id', 36).nullable().references('vendors.id');
    t.enu('status', ['received', 'queued', 'processing', 'needs_review', 'processing_failed']).notNullable().defaultTo('received');
    t.string('last_error', 500).nullable();
    t.string('created_by', 36).nullable();
    timestamps(knex, t);
    t.index(['tenant_id', 'company_id', 'status']);
    t.index(['tenant_id', 'company_id', 'created_at']);
  });
}

export async function down(knex) {
  for (const table of ['invoices', 'documents', 'vendors']) await knex.schema.dropTableIfExists(table);
}
