import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';

import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';

import { noopSafeLogger, type SafeLogger } from './logging.js';
import { normalizeMetaWebhook } from './meta/normalize-webhook.js';
import { verifyMetaSignature } from './meta/verify-signature.js';
import { verifyMetaSubscription } from './meta/verify-subscription.js';
import type { WebhookReceiptSink } from './receipts/webhook-receipt.js';

const META_WEBHOOK_BODY_LIMIT_BYTES = 256 * 1024;
const MAXIMUM_CONCURRENT_RECEIPTS = 8;
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export interface BuildAppOptions {
  readonly logger?: SafeLogger;
  readonly metaAppSecret: string;
  readonly metaVerifyToken: string;
  readonly now?: () => Date;
  readonly receiptSink: WebhookReceiptSink;
}

function readSignatureHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const now = options.now ?? (() => new Date());
  const safeLogger = options.logger ?? noopSafeLogger;
  const signedRequests = new WeakSet<FastifyRequest>();
  let activeReceipts = 0;
  const app = Fastify({
    bodyLimit: META_WEBHOOK_BODY_LIMIT_BYTES,
    exposeHeadRoutes: false,
    logger: false,
  });

  app.removeContentTypeParser('application/json');
  app.addContentTypeParser(
    'application/json',
    { bodyLimit: META_WEBHOOK_BODY_LIMIT_BYTES, parseAs: 'buffer' },
    (_request, body, done) => {
      done(null, body);
    },
  );

  app.setNotFoundHandler(async (_request, reply) => {
    return reply
      .header('x-fcd-route-scope', 'application')
      .code(404)
      .type('text/plain')
      .send('Not Found');
  });

  function verifySubscription(request: FastifyRequest) {
    const query = request.query as Readonly<Record<string, unknown>>;
    return verifyMetaSubscription(query, options.metaVerifyToken);
  }

  async function getWebhook(request: FastifyRequest, reply: FastifyReply) {
    const result = verifySubscription(request);
    if (!result.ok) {
      safeLogger.warn('meta_verification_rejected', {
        reason: 'invalid_verification',
        requestId: request.id,
        statusCode: result.statusCode,
      });
      return reply.code(result.statusCode).type('text/plain').send('Forbidden');
    }

    safeLogger.info('meta_verification_accepted', {
      requestId: request.id,
      statusCode: 200,
    });
    return reply.code(200).type('text/plain').send(result.challenge);
  }

  async function postWebhook(request: FastifyRequest, reply: FastifyReply) {
    if (!Buffer.isBuffer(request.body)) {
      safeLogger.warn('meta_webhook_rejected', {
        reason: 'invalid_body',
        requestId: request.id,
        statusCode: 400,
      });
      return reply.code(400).type('text/plain').send('Invalid body');
    }

    if (!signedRequests.has(request)) {
      safeLogger.warn('meta_webhook_rejected', {
        reason: 'invalid_signature',
        requestId: request.id,
        statusCode: 401,
      });
      return reply.code(401).type('text/plain').send('Invalid signature');
    }

    if (activeReceipts >= MAXIMUM_CONCURRENT_RECEIPTS) {
      return reply
        .header('retry-after', 1)
        .code(503)
        .type('text/plain')
        .send('Receipt unavailable');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(strictUtf8Decoder.decode(request.body)) as unknown;
    } catch {
      safeLogger.warn('meta_webhook_rejected', {
        reason: 'invalid_json',
        requestId: request.id,
        statusCode: 400,
      });
      return reply.code(400).type('text/plain').send('Invalid JSON');
    }

    const events = normalizeMetaWebhook(payload);

    activeReceipts += 1;
    try {
      await options.receiptSink({
        events,
        payloadSha256: createHash('sha256').update(request.body).digest('hex'),
        receivedAt: now(),
      });
    } catch {
      safeLogger.error('meta_webhook_rejected', {
        reason: 'receipt_unavailable',
        requestId: request.id,
        statusCode: 503,
      });
      return await reply.code(503).type('text/plain').send('Receipt unavailable');
    } finally {
      activeReceipts -= 1;
    }

    safeLogger.info('meta_webhook_accepted', {
      eventCount: events.length,
      requestId: request.id,
      statusCode: 200,
    });
    return reply.code(200).type('text/plain').send('EVENT_RECEIVED');
  }

  app.register(rateLimit, {
    global: false,
    cache: 4,
    addHeaders: {
      'x-ratelimit-limit': false,
      'x-ratelimit-remaining': false,
      'x-ratelimit-reset': false,
    },
    addHeadersOnExceeding: {
      'x-ratelimit-limit': false,
      'x-ratelimit-remaining': false,
      'x-ratelimit-reset': false,
    },
    errorResponseBuilder: (request) =>
      signedRequests.has(request)
        ? { statusCode: 503, message: 'Receipt unavailable' }
        : { statusCode: 429, message: 'Too many requests' },
  });
  app.after(() => {
    // Tunnel connections can share a peer address. Independent fixed keys keep
    // verified Meta requests available when invalid requests exhaust their budget.
    app.get(
      '/webhooks/meta',
      {
        config: {
          rateLimit: {
            max: 30,
            timeWindow: 10_000,
            keyGenerator: (request) => (verifySubscription(request).ok ? 'verified' : 'rejected'),
          },
        },
      },
      getWebhook,
    );
    app.post(
      '/webhooks/meta',
      {
        config: {
          rateLimit: {
            hook: 'preHandler',
            max: 100,
            timeWindow: 1000,
            keyGenerator: (request) => {
              if (
                !Buffer.isBuffer(request.body) ||
                !verifyMetaSignature({
                  appSecret: options.metaAppSecret,
                  rawBody: request.body,
                  signatureHeader: readSignatureHeader(request.headers['x-hub-signature-256']),
                })
              )
                return 'rejected';
              signedRequests.add(request);
              return 'signed';
            },
          },
        },
      },
      postWebhook,
    );
  });

  return app;
}
