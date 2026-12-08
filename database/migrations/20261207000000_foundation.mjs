// Aditya: Week 1 schema — tenants, companies (one GSTIN each), users, per-company roles,
// refresh tokens and the append-only audit log. See docs/project-plan.md sections 3 and 5.

const timestamps = (knex, t) => {
  t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  t.timestamp('updated_at').notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP'));
};

export async function up(knex) {
  await knex.schema.createTable('tenants', (t) => {
    t.string('id', 36).primary();
    t.string('name', 200).notNullable();
    t.enu('status', ['active', 'suspended']).notNullable().defaultTo('active');
    timestamps(knex, t);
  });

  await knex.schema.createTable('companies', (t) => {
    t.string('id', 36).primary();
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('name', 200).notNullable();
    t.string('gstin', 15).nullable();
    t.string('state_code', 2).nullable();
    t.enu('status', ['active', 'inactive']).notNullable().defaultTo('active');
    t.string('created_by', 36).nullable();
    timestamps(knex, t);
    t.unique(['tenant_id', 'gstin']);
    t.index(['tenant_id', 'status']);
  });

  await knex.schema.createTable('users', (t) => {
    t.string('id', 36).primary();
    // Null only for Ampitics super admins, who belong to no tenant.
    t.string('tenant_id', 36).nullable().references('tenants.id');
    t.string('email', 254).notNullable().unique();
    t.string('name', 200).notNullable();
    t.string('password_hash', 255).notNullable();
    t.boolean('is_super_admin').notNullable().defaultTo(false);
    t.boolean('is_active').notNullable().defaultTo(true);
    t.string('created_by', 36).nullable();
    timestamps(knex, t);
    t.index(['tenant_id']);
  });

  await knex.schema.createTable('user_company_access', (t) => {
    t.string('tenant_id', 36).notNullable().references('tenants.id');
    t.string('user_id', 36).notNullable().references('users.id');
    t.string('company_id', 36).notNullable().references('companies.id');
    t.enu('role', ['company_admin', 'accountant', 'approver', 'viewer']).notNullable();
    t.string('created_by', 36).nullable();
    timestamps(knex, t);
    t.primary(['user_id', 'company_id']);
    t.index(['tenant_id', 'company_id']);
  });

  await knex.schema.createTable('refresh_tokens', (t) => {
    t.string('id', 36).primary();
    t.string('user_id', 36).notNullable().references('users.id');
    t.string('token_hash', 64).notNullable().unique();
    t.datetime('expires_at').notNullable();
    t.datetime('revoked_at').nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['user_id']);
  });

  // No foreign keys: audit rows must outlive anything they refer to.
  await knex.schema.createTable('audit_logs', (t) => {
    t.bigIncrements('id');
    t.string('tenant_id', 36).nullable();
    t.string('company_id', 36).nullable();
    t.string('user_id', 36).nullable();
    t.string('action', 100).notNullable();
    t.string('entity_type', 50).nullable();
    t.string('entity_id', 36).nullable();
    t.json('details').nullable();
    t.string('ip', 45).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['tenant_id', 'created_at']);
  });
}

export async function down(knex) {
  for (const table of ['audit_logs', 'refresh_tokens', 'user_company_access', 'users', 'companies', 'tenants']) {
    await knex.schema.dropTableIfExists(table);
  }
}
