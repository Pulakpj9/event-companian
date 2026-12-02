import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import {
  decodeRazorpayWebhook, deliveryIdPattern, razorpayEventEnvelope, razorpayPaymentPayload,
  supportedPaymentEvents, webhookBodyLimit,
} from './razorpay.js';
import type { PaymentObservation, readRazorpayInboxConfig } from './razorpay.js';
import type { acceptPaymentObservation } from './store.js';

export interface ProviderInboxRoutes {
  config: NonNullable<ReturnType<typeof readRazorpayInboxConfig>>;
  accept(event: PaymentObservation): ReturnType<typeof acceptPaymentObservation>;
}

const message = (description: string) => Type.Object({ message: Type.String() }, { description });
const tooLarge = Type.Object({
  statusCode: Type.Integer(), code: Type.String(), error: Type.String(), message: Type.String(),
}, { description: 'Fastify rejected the request because the raw body exceeded the 128 KiB webhook limit.' });
const responses = {
  204: { ...Type.Null(), 'x-response-description': 'The observation was stored, an exact retry was accepted, or an authenticated delivery was ignored.' },
  400: message('The JSON event or its envelope was invalid, or a supported delivery lacked required payment fields or a valid event ID.'),
  401: message('The signature was missing or malformed, did not match the raw body under any configured secret, or the account_id did not match the configured webhook account.'),
  409: message('The X-Razorpay-Event-Id was already stored with a different body digest.'),
  415: message('The content type has no parser or the Content-Encoding is not identity.'),
  503: message('The provider inbox write failed; the delivery may be retried.'),
};

// Applied only in Swagger so the runtime checks the signature before decoding JSON.
const paymentEventName = Type.Enum(supportedPaymentEvents);
const webhookEvent = Type.Union([
  Type.Object({
    ...razorpayEventEnvelope.properties,
    ...razorpayPaymentPayload.properties,
    event: paymentEventName,
  }, { description: 'Supported payment event. The event name must match the payment status. created_at is Unix epoch seconds and amount is in minor units.' }),
  Type.Object({
    ...razorpayEventEnvelope.properties,
    event: Type.String({ not: { enum: supportedPaymentEvents } }),
  }, { description: 'Other Razorpay events need only the authenticated account envelope and are ignored.' }),
], { description: 'UTF-8 JSON up to 128 KiB. The account ID must match the configured account. Additional provider fields are permitted and ignored.' });

const webhookHeaders = Type.Object({
  'x-razorpay-signature': Type.String({
    pattern: '^[a-fA-F0-9]{64}$',
    description: 'HMAC-SHA256 of the exact raw request body bytes, hex-encoded, keyed with the webhook secret. Required on every delivery, including events the inbox ignores.',
  }),
  'x-razorpay-event-id': Type.Optional(Type.String({
    pattern: deliveryIdPattern.source,
    description: 'Provider delivery identifier used for deduplication and conflict detection. Required only for supported payment.* events; ignored deliveries are acknowledged without it.',
  })),
  'content-encoding': Type.Optional(Type.Literal('identity', {
    description: 'Only the identity encoding (or an absent header) is accepted; any other content encoding is rejected with 415 before the signature is checked.',
  })),
});

export async function registerProviderInbox(app: FastifyInstance, options: ProviderInboxRoutes) {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
  app.post('/api/v1/payment-webhooks/razorpay', {
    bodyLimit: webhookBodyLimit,
    schema: {
      description: 'Receives up to 128 KiB of UTF-8 JSON from Razorpay. The HMAC authenticates the exact raw bytes before JSON decoding. Supported payment events require a delivery ID and a payment payload. Other authenticated events are acknowledged and ignored.',
      response: responses,
    },
    config: {
      swaggerTransform: ({ schema, url }) => ({
        url,
        schema: {
          ...schema,
          consumes: ['application/json'],
          headers: webhookHeaders,
          body: webhookEvent,
          response: { ...responses, 413: tooLarge },
        },
      }),
    },
    onRequest: async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const encoding = request.headers['content-encoding'];
      if (encoding && encoding !== 'identity') return reply.code(415).send({ message: 'Unsupported content encoding.' });
    },
  }, async (request, reply) => {
    if (!Buffer.isBuffer(request.body)) return reply.code(400).send({ message: 'Expected a JSON event.' });
    const event = decodeRazorpayWebhook(
      options.config, request.body, request.headers['x-razorpay-signature'], request.headers['x-razorpay-event-id'],
    );
    if (event.status === 'unauthorized') return reply.code(401).send({ message: 'Webhook authentication failed.' });
    if (event.status === 'ignored') return reply.code(204).send();
    if (event.status !== 'accepted') return reply.code(400).send({ message: 'Invalid webhook event.' });
    try {
      const result = await options.accept(event.observation);
      if (result === 'conflict') return reply.code(409).send({ message: 'Webhook delivery ID conflict.' });
      return reply.code(204).send();
    } catch {
      request.log.error('Razorpay inbox write failed.');
      return reply.code(503).send({ message: 'Webhook intake unavailable.' });
    }
  });
}
