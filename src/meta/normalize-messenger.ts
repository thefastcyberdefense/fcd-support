import { createHash } from 'node:crypto';

import { z } from 'zod';

import { isMessengerEchoReference } from './messenger-echo-reference.js';
import type { NormalizedMediaAttachment, NormalizedMetaEvent } from './normalized-event.js';

const attachmentSchema = z
  .object({
    payload: z
      .object({
        sticker_id: z.unknown().optional(),
        url: z.string().min(1).optional(),
      })
      .loose()
      .optional(),
    type: z.string().min(1),
  })
  .loose();

const messagingEventSchema = z
  .object({
    delivery: z.unknown().optional(),
    message: z
      .object({
        attachments: z.array(attachmentSchema).max(19).optional(),
        is_echo: z.boolean().optional(),
        metadata: z.unknown().optional(),
        mid: z.string(),
        text: z.string().optional(),
      })
      .loose()
      .optional(),
    recipient: z.object({ id: z.string() }).loose(),
    sender: z.object({ id: z.string() }).loose(),
    timestamp: z.number(),
  })
  .loose();

const deliverySchema = z
  .object({
    mids: z.array(z.string().min(1)).min(1).max(100),
    watermark: z.number(),
  })
  .loose();

const envelopeSchema = z
  .object({
    object: z.literal('page'),
    entry: z.array(z.unknown()),
  })
  .loose();

const entrySchema = z
  .object({
    id: z.string(),
    messaging: z.array(z.unknown()),
    time: z.number(),
  })
  .loose();

function normalizeMessengerAttachments(
  items: readonly z.infer<typeof attachmentSchema>[] | undefined,
): readonly NormalizedMediaAttachment[] | undefined {
  if (items === undefined || items.length === 0) return undefined;
  return items.map((item): NormalizedMediaAttachment => {
    const isSticker = item.payload?.sticker_id !== undefined;
    const kind: NormalizedMediaAttachment['kind'] = isSticker
      ? 'unsupported'
      : item.type === 'image'
        ? 'image'
        : item.type === 'audio'
          ? 'audio'
          : item.type === 'file'
            ? 'document'
            : 'unsupported';
    return {
      kind,
      rawType: isSticker ? 'sticker' : item.type,
      ...(item.payload?.url === undefined ? {} : { mediaUrl: item.payload.url }),
    };
  });
}

function parseMessengerTimestamp(timestamp: number): Date | undefined {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    return undefined;
  }

  const occurredAt = new Date(timestamp);
  return Number.isNaN(occurredAt.getTime()) ? undefined : occurredAt;
}

function deliveryIdempotencyKey(
  pageId: string,
  peerId: string,
  mid: string,
  timestamp: number,
): string {
  const canonical = JSON.stringify({ kind: 'delivery', mid, pageId, peerId, timestamp });
  const digest = createHash('sha256').update(canonical).digest('hex');
  return `messenger:delivery:${pageId}:${peerId}:${String(timestamp)}:${digest}`;
}

export function normalizeMessengerWebhook(payload: unknown): readonly NormalizedMetaEvent[] {
  const parsed = envelopeSchema.safeParse(payload);

  if (!parsed.success) {
    return [
      { kind: 'unsupported', channel: 'messenger', reasonCode: 'invalid_messenger_envelope' },
    ];
  }

  const events: NormalizedMetaEvent[] = [];

  for (const entryInput of parsed.data.entry) {
    const parsedEntry = entrySchema.safeParse(entryInput);
    if (!parsedEntry.success) {
      events.push({
        kind: 'unsupported',
        channel: 'messenger',
        reasonCode: 'invalid_messenger_entry',
      });
      continue;
    }

    const entry = parsedEntry.data;
    for (const messagingEventInput of entry.messaging) {
      const parsedMessagingEvent = messagingEventSchema.safeParse(messagingEventInput);
      if (!parsedMessagingEvent.success) {
        events.push({
          kind: 'unsupported',
          channel: 'messenger',
          reasonCode: 'invalid_messaging_event',
        });
        continue;
      }

      const messagingEvent = parsedMessagingEvent.data;
      if (messagingEvent.delivery !== undefined) {
        const delivery = deliverySchema.safeParse(messagingEvent.delivery);
        if (!delivery.success) {
          events.push({
            kind: 'unsupported',
            channel: 'messenger',
            reasonCode: 'invalid_delivery_item',
          });
          continue;
        }
        const occurredAt = parseMessengerTimestamp(delivery.data.watermark);
        if (occurredAt === undefined) {
          events.push({
            kind: 'unsupported',
            channel: 'messenger',
            reasonCode: 'invalid_delivery_timestamp',
          });
          continue;
        }
        for (const mid of delivery.data.mids) {
          events.push({
            kind: 'message_status',
            channel: 'messenger',
            channelAccountId: entry.id,
            contactId: messagingEvent.sender.id,
            externalMessageId: mid,
            idempotencyKey: deliveryIdempotencyKey(
              entry.id,
              messagingEvent.sender.id,
              mid,
              delivery.data.watermark,
            ),
            occurredAt,
            status: 'delivered',
          });
        }
        continue;
      }
      const message = messagingEvent.message;
      const attachments = normalizeMessengerAttachments(message?.attachments);
      if (message === undefined || (message.text === undefined && attachments === undefined)) {
        events.push({
          kind: 'unsupported',
          channel: 'messenger',
          reasonCode: 'unsupported_messaging_event',
        });
        continue;
      }

      const occurredAt = parseMessengerTimestamp(messagingEvent.timestamp);
      if (occurredAt === undefined) {
        events.push({
          kind: 'unsupported',
          channel: 'messenger',
          reasonCode: 'invalid_messaging_timestamp',
        });
        continue;
      }

      const isEcho = message.is_echo === true;
      const contactId = isEcho ? messagingEvent.recipient.id : messagingEvent.sender.id;
      const text = message.text ?? '';

      if (isEcho) {
        events.push({
          kind: 'business_message_echo',
          channel: 'messenger',
          channelAccountId: entry.id,
          contactId,
          externalMessageId: message.mid,
          idempotencyKey: `messenger:message:${entry.id}:${message.mid}`,
          occurredAt,
          text,
          ...(messagingEvent.sender.id === entry.id && isMessengerEchoReference(message.metadata)
            ? { messengerEchoAttemptRef: message.metadata }
            : {}),
        });
      } else {
        events.push({
          kind: 'customer_message',
          channel: 'messenger',
          channelAccountId: entry.id,
          contactId,
          externalMessageId: message.mid,
          idempotencyKey: `messenger:message:${entry.id}:${message.mid}`,
          occurredAt,
          text,
          ...(attachments === undefined ? {} : { attachments }),
        });
      }
    }
  }

  return events;
}
