// Aditya: Week 5 schema — approval workflow (plan module 7), revisions of approved invoices (module 6) and
// Excel export batches (module 8A). Approval history lives in audit_logs (every submit/approve/reject/revise
// is a status change with its reason), so no separate approval_actions table is needed yet.

export async function up(knex) {
  await knex.raw(
    "ALTER TABLE invoices MODIFY status ENUM('received','queued','processing','needs_review','processing_failed','pending_approval','approved') NOT NULL DEFAULT 'received'",
  );
  await knex.schema.alterTable('invoices', (t) => {
    t.integer('revision').unsigned().notNullable().defaultTo(1);
    t.string('submitted_by', 36).nullable();
    t.timestamp('submitted_at').nullable();
    t.string('approved_by', 36).nullable();
    t.timestamp('approved_at').nullable();
    // Shown on the review screen after a rejection; cleared on the next submit.
    t.string('rejection_reason', 500).nullable();
    t.string('export_batch_id', 36).nullable();
    t.timestamp('exported_at').nullable();
    t.index(['tenant_id', 'company_id', 'status', 'export_batch_id'], 'invoices_export_idx');
  });

  // Approval limit per user and company: null means no limit.
  await knex.schema.alterTable('user_company_access', (t) => {
    t.decimal('approval_limit', 18, 2).nullable();
  });
  // Segregation of duties is on by default; small teams can let editors approve (audited when changed).
  await knex.schema.alterTable('companies', (t) => {
    t.boolean('allow_self_approval').notNullable().defaultTo(false);
  });

  // The working copy as it was when a revision was started, so earlier approved values stay visible.
  await knex.schema.createTable('invoice_revisions', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('invoice_id', 36).notNullable().references('invoices.id');
    t.integer('revision').unsigned().notNullable();
    t.json('snapshot').notNullable();
    t.string('reason', 500).notNullable();
    t.string('created_by', 36).notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['invoice_id', 'revision']);
  });

  await knex.schema.createTable('export_batches', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.string('format', 20).notNullable();
    t.json('filters').nullable();
    t.integer('invoice_count').unsigned().notNullable();
    t.string('created_by', 36).notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['tenant_id', 'company_id', 'created_at']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('export_batches');
  await knex.schema.dropTableIfExists('invoice_revisions');
  await knex.schema.alterTable('companies', (t) => t.dropColumn('allow_self_approval'));
  await knex.schema.alterTable('user_company_access', (t) => t.dropColumn('approval_limit'));
  // The old status list has no approval states, so those invoices go back to review before it is restored.
  await knex('invoices').whereIn('status', ['pending_approval', 'approved']).update({ status: 'needs_review' });
  await knex.schema.alterTable('invoices', (t) => {
    t.dropIndex(['tenant_id', 'company_id', 'status', 'export_batch_id'], 'invoices_export_idx');
    for (const c of ['revision', 'submitted_by', 'submitted_at', 'approved_by', 'approved_at', 'rejection_reason', 'export_batch_id', 'exported_at']) t.dropColumn(c);
  });
  await knex.raw(
    "ALTER TABLE invoices MODIFY status ENUM('received','queued','processing','needs_review','processing_failed') NOT NULL DEFAULT 'received'",
  );
}
