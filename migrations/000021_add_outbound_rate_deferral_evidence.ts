import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    alter table outbound_intents
      add column rate_limit_deferral_count integer not null default 0,
      add column first_rate_limit_deferred_at timestamptz,
      add constraint outbound_intents_rate_limit_deferral_evidence check (
        (rate_limit_deferral_count = 0 and first_rate_limit_deferred_at is null)
        or (rate_limit_deferral_count > 0 and first_rate_limit_deferred_at is not null)
      );
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    alter table outbound_intents
      drop constraint outbound_intents_rate_limit_deferral_evidence,
      drop column first_rate_limit_deferred_at,
      drop column rate_limit_deferral_count;
  `);
}
