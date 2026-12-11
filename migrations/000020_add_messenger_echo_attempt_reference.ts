import type { MigrationBuilder } from 'node-pg-migrate';

function enforceEchoCorrelation(useAttemptReference: boolean): string {
  const referenceProof = useAttemptReference
    ? `and (
           (attempt.state = 'provider_accepted' and event.external_message_id = attempt.provider_message_id)
           or (
             attempt.state in ('dispatch_started', 'delivery_unknown')
             and event.messenger_echo_attempt_ref = attempt.attempt_ref
             and event.occurred_at >= attempt.dispatch_started_at
           )
         )`
    : 'and event.external_message_id = attempt.provider_message_id';
  return `
    create or replace function enforce_outbound_echo_correlation()
    returns trigger
    language plpgsql
    as $$
    begin
      if new.state = 'open' and not exists (
        select 1
        from outbound_attempts as attempt
        join outbound_intents as intent
          on intent.id = attempt.intent_id
        where attempt.id = new.attempt_id
          and attempt.state = 'dispatch_started'
          and intent.conversation_id = new.conversation_id
      ) then
        raise exception using errcode = '23514',
          message = 'Outbound echo hold requires an in-flight dispatch';
      end if;
      if new.state = 'correlated' and not exists (
        select 1
        from webhook_events as event
        join outbound_attempts as attempt on attempt.id = new.attempt_id
        join outbound_intents as intent
          on intent.id = attempt.intent_id
          and intent.conversation_id = new.conversation_id
        where event.id = new.source_webhook_event_id
          and event.admission_outcome = 'pending'
          and event.event_kind = 'business_message_echo'
          and event.channel = attempt.channel
          and event.channel_account_id = attempt.channel_account_id
          ${referenceProof}
      ) then
        raise exception using errcode = '23514',
          message = 'Outbound echo hold lacks exact provider correlation';
      end if;
      return new;
    end;
    $$;
  `;
}

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    alter table webhook_events
      add column messenger_echo_attempt_ref text
      check (messenger_echo_attempt_ref is null or (
        channel = 'messenger' and event_kind = 'business_message_echo'
        and admission_outcome = 'pending' and contact_id is not null
        and messenger_echo_attempt_ref ~ '^ATTEMPT_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      ));

    create index webhook_events_pending_messenger_echo_idx
      on webhook_events (channel_account_id, contact_id, occurred_at, id)
      where channel = 'messenger' and event_kind = 'business_message_echo'
        and admission_outcome = 'pending';

    create function clear_messenger_echo_reference()
    returns trigger language plpgsql as $$
    begin
      if new.message_text is null or new.contact_id is null then
        new.messenger_echo_attempt_ref := null;
      end if;
      return new;
    end;
    $$;
    create trigger clear_messenger_echo_reference
      before update of message_text, contact_id on webhook_events
      for each row execute function clear_messenger_echo_reference();
  `);
  pgm.sql(enforceEchoCorrelation(true));
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(enforceEchoCorrelation(false));
  pgm.sql(`
    drop index webhook_events_pending_messenger_echo_idx;
    drop trigger clear_messenger_echo_reference on webhook_events;
    drop function clear_messenger_echo_reference();
    alter table webhook_events drop column messenger_echo_attempt_ref;
  `);
}
