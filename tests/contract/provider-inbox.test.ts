import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/platform/http.js';
import { readRazorpayInboxConfig } from '../../src/modules/commerce/provider-inbox/razorpay.js';
import type { PaymentObservation } from '../../src/modules/commerce/provider-inbox/razorpay.js';

const url = '/api/v1/payment-webhooks/razorpay';
const accountId = 'acc_fixture';
const config = readRazorpayInboxConfig({
  RAZORPAY_WEBHOOK_ACCOUNT_ID: accountId, RAZORPAY_WEBHOOK_SECRET: 'test-current',
  RAZORPAY_WEBHOOK_PREVIOUS_SECRET: 'test-previous',
})!;

const fixture = {
  entity: 'event', event: 'payment.captured', account_id: accountId, created_at: 1700000000,
  payload: { payment: { entity: {
    id: 'pay_fixture', entity: 'payment', status: 'captured', order_id: 'order_fixture',
    amount: 5000, currency: 'INR', email: 'fixture@example.test',
  } } },
};
const sign = (body: string, secret = 'test-current') => createHmac('sha256', secret).update(body).digest('hex');
const headers = (signature: string) => ({
  'content-type': 'application/json', 'x-razorpay-signature': signature, 'x-razorpay-event-id': 'evt_fixture',
});
const send = (app: Awaited<ReturnType<typeof createApp>>, body: string) =>
  app.inject({ method: 'POST', url, payload: body, headers: headers(sign(body)) });

it('authenticates exact bytes, accepts rotation retries, and forwards only normalized fields', async () => {
  const accept = vi.fn<(event: PaymentObservation) => Promise<"stored">>(async () => 'stored' as const);
  const app = await createApp(async () => {}, false, undefined, undefined, { config, accept });
  try {
    const body = JSON.stringify(fixture, null, 2);
    expect((await app.inject({ method: 'POST', url, payload: body, headers: headers(sign(body, 'test-previous')) })).statusCode).toBe(204);
    expect(accept).toHaveBeenCalledExactlyOnceWith({
      accountId, eventId: 'evt_fixture', digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      eventType: 'payment.captured', paymentId: 'pay_fixture', orderId: 'order_fixture',
      amountMinor: 5000, currency: 'INR', occurredAt: new Date(1700000000000),
    });
    expect((await app.inject({ method: 'POST', url, payload: JSON.stringify(fixture), headers: headers(sign(body)) })).statusCode).toBe(401);
    const wrong = JSON.stringify({ ...fixture, account_id: 'acc_other' });
    expect((await app.inject({ method: 'POST', url, payload: wrong, headers: headers(sign(wrong)) })).statusCode).toBe(401);
    expect(accept).toHaveBeenCalledTimes(1);
  } finally { await app.close(); }
});

it('rejects malformed and oversized input, ignores unrelated events, and reports persistence failures', async () => {
  const accept = vi.fn<(event: PaymentObservation) => Promise<"stored">>(async () => { throw new Error('storage detail'); });
  const app = await createApp(async () => {}, false, undefined, undefined, { config, accept });
  try {
    expect((await send(app, '{')).statusCode).toBe(400);
    expect((await send(app, ' '.repeat(128 * 1024 + 1))).statusCode).toBe(413);
    expect((await send(app, JSON.stringify({ ...fixture, event: 'order.paid' }))).statusCode).toBe(204);
    expect(accept).not.toHaveBeenCalled();
    const response = await send(app, JSON.stringify(fixture));
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ message: 'Webhook intake unavailable.' });
  } finally { await app.close(); }
});

it('preserves the observed error bodies for signature, delivery ID, media type and body-limit failures', async () => {
  const accept = vi.fn<(event: PaymentObservation) => Promise<"conflict">>(async () => 'conflict' as const);
  const app = await createApp(async () => {}, false, undefined, undefined, { config, accept });
  try {
    const body = JSON.stringify(fixture);
    const signed = { 'content-type': 'application/json', 'x-razorpay-signature': sign(body), 'x-razorpay-event-id': 'evt_fixture' };

    const badSignature = await app.inject({ method: 'POST', url, payload: body, headers: { ...signed, 'x-razorpay-signature': '0'.repeat(64) } });
    expect(badSignature.statusCode).toBe(401);
    expect(badSignature.json()).toEqual({ message: 'Webhook authentication failed.' });

    const missingSignature = await app.inject({ method: 'POST', url, payload: body, headers: { 'content-type': 'application/json' } });
    expect(missingSignature.statusCode).toBe(401);
    expect(missingSignature.json()).toEqual({ message: 'Webhook authentication failed.' });

    const missingEventId = await app.inject({ method: 'POST', url, payload: body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': sign(body) } });
    expect(missingEventId.statusCode).toBe(400);
    expect(missingEventId.json()).toEqual({ message: 'Invalid webhook event.' });
    expect(accept).not.toHaveBeenCalled();

    const conflict = await send(app, body);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ message: 'Webhook delivery ID conflict.' });
    expect(accept).toHaveBeenCalledTimes(1);

    const oversized = await app.inject({ method: 'POST', url, payload: ' '.repeat(128 * 1024 + 1), headers: { 'content-type': 'application/json' } });
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json()).toEqual({
      statusCode: 413, code: 'FST_ERR_CTP_BODY_TOO_LARGE', error: 'Payload Too Large', message: 'Request body is too large',
    });

    const noContentType = await app.inject({ method: 'POST', url, payload: body });
    expect(noContentType.statusCode).toBe(415);
    expect(noContentType.json()).toEqual({ message: 'Unsupported Media Type' });

    const badEncoding = await app.inject({ method: 'POST', url, payload: body, headers: { ...signed, 'content-encoding': 'gzip' } });
    expect(badEncoding.statusCode).toBe(415);
    expect(badEncoding.json()).toEqual({ message: 'Unsupported content encoding.' });

    const textBody = await app.inject({ method: 'POST', url, payload: body, headers: { 'content-type': 'text/plain', 'x-razorpay-signature': sign(body) } });
    expect(textBody.statusCode).toBe(400);
    expect(textBody.json()).toEqual({ message: 'Expected a JSON event.' });
  } finally { await app.close(); }
});

it('acknowledges ignored deliveries without a delivery ID but still requires a valid signature', async () => {
  const accept = vi.fn<(event: PaymentObservation) => Promise<"stored">>(async () => 'stored' as const);
  const app = await createApp(async () => {}, false, undefined, undefined, { config, accept });
  try {
    const ignored = JSON.stringify({ entity: 'event', event: 'order.paid', account_id: accountId });
    const unsigned = await app.inject({ method: 'POST', url, payload: ignored, headers: { 'content-type': 'application/json' } });
    expect(unsigned.statusCode).toBe(401);
    const noEventId = await app.inject({ method: 'POST', url, payload: ignored, headers: { 'content-type': 'application/json', 'x-razorpay-signature': sign(ignored) } });
    expect(noEventId.statusCode).toBe(204);
    expect(noEventId.body).toBe('');
    expect(accept).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

it('documents the webhook contract in the generated OpenAPI document', async () => {
  const accept = vi.fn<(event: PaymentObservation) => Promise<"stored">>(async () => 'stored' as const);
  const app = await createApp(async () => {}, false, undefined, undefined, { config, accept }, undefined, undefined, { docsEnabled: true });
  try {
    const response = await app.inject('/docs/json');
    expect(response.statusCode).toBe(200);
    const operation = response.json().paths[url].post;
    expect(operation.description).toContain('128 KiB');
    expect(operation.requestBody.required).toBe(true);
    expect(operation.requestBody.content['application/json'].schema).toMatchObject({
      anyOf: [
        {
          type: 'object',
          required: expect.arrayContaining(['entity', 'event', 'account_id', 'created_at', 'payload']),
          properties: {
            entity: { enum: ['event'] },
            event: { enum: ['payment.authorized', 'payment.captured', 'payment.failed'] },
            payload: { properties: { payment: { properties: { entity: {
              required: ['id', 'entity', 'status', 'amount', 'currency'],
              properties: {
                id: { pattern: '^pay_[A-Za-z0-9]{1,64}$' },
                status: { enum: ['authorized', 'captured', 'failed'] },
                amount: { type: 'integer' },
                currency: { pattern: '^[A-Z]{3}$' },
              },
            } } } } },
          },
        },
        {
          type: 'object',
          required: ['account_id', 'entity', 'event'],
          properties: {
            event: { type: 'string', not: { enum: ['payment.authorized', 'payment.captured', 'payment.failed'] } },
          },
        },
      ],
    });
    const parameters = Object.fromEntries(operation.parameters.map((p: { name: string }) => [p.name, p]));
    expect(parameters['x-razorpay-signature']).toMatchObject({ in: 'header', required: true, schema: { pattern: '^[a-fA-F0-9]{64}$' } });
    expect(parameters['x-razorpay-event-id']).toMatchObject({ in: 'header', required: false, schema: { pattern: '^[A-Za-z0-9_-]{1,128}$' } });
    expect(parameters['content-encoding']).toMatchObject({ in: 'header', required: false, schema: { enum: ['identity'] } });
    for (const status of ['204', '400', '401', '409', '413', '415', '503']) {
      expect(operation.responses[status], status).toBeDefined();
    }
    expect(operation.responses['413'].content['application/json'].schema.required).toEqual(['statusCode', 'code', 'error', 'message']);
    expect(operation.responses['204'].content).toBeUndefined();
    expect(operation.responses['204'].description).toContain('exact retry');
  } finally { await app.close(); }
});

it('keeps provider ingress disabled by default', async () => {
  const app = await createApp(async () => {});
  try {
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(404);
    expect(readRazorpayInboxConfig({})).toBeUndefined();
    expect(() => readRazorpayInboxConfig({ RAZORPAY_WEBHOOK_ACCOUNT_ID: accountId })).toThrow();
  } finally { await app.close(); }
});
