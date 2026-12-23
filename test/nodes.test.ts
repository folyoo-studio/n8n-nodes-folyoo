// The trigger's subscribe, check and unsubscribe, its signed webhook, and the action node's reads, driven through a
// fake n8n context that records every request.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { Folyoo } from '../dist/nodes/Folyoo/Folyoo.node.js';
import { FolyooTrigger } from '../dist/nodes/FolyooTrigger/FolyooTrigger.node.js';

import type { IDataObject, IExecuteFunctions, IHookFunctions, IHttpRequestOptions, INode, IWebhookFunctions, JsonObject } from 'n8n-workflow';

// The CommonJS build, as n8n and the built nodes load it: its ESM build does not run under Node, and one copy of the
// error classes keeps `instanceof` true.
const { NodeApiError } = createRequire(import.meta.url)('n8n-workflow') as typeof import('n8n-workflow');

const NODE: INode = { id: 'n1', name: 'Folyoo Trigger', type: 'n8n-nodes-folyoo.folyooTrigger', typeVersion: 1, position: [0, 0], parameters: {} };
const PRODUCTION_URL = 'https://n8n.example.com/webhook/0d9c/webhook';
const TEST_URL = 'https://n8n.example.com/webhook-test/0d9c/webhook';
const SECRET = `whsec_${Buffer.alloc(32, 0x07).toString('base64')}`;
const NOW = new Date('2026-12-19T10:15:00.000Z');

type Answer = unknown | ((options: IHttpRequestOptions) => unknown);

function fakeContext(answers: Answer[], extra: { url?: string; parameters?: IDataObject; staticData?: IDataObject } = {}) {
  const requests: IHttpRequestOptions[] = [];
  const staticData: IDataObject = extra.staticData ?? {};
  const context = {
    getNode: () => NODE,
    getCredentials: async () => ({ apiKey: 'fyk_test', baseUrl: 'https://voice.folyoo.com/' }),
    getNodeWebhookUrl: () => extra.url ?? PRODUCTION_URL,
    getWorkflow: () => ({ id: 'w1', name: 'Neue Anrufe ins CRM', active: true }),
    getWorkflowStaticData: () => staticData,
    getInputData: () => [{ json: {} }],
    getNodeParameter: (name: string, _index: number, fallback?: unknown) => extra.parameters?.[name] ?? fallback,
    getTimezone: () => 'Europe/Berlin',
    continueOnFail: () => false,
    helpers: {
      async httpRequestWithAuthentication(credential: string, options: IHttpRequestOptions): Promise<unknown> {
        assert.equal(credential, 'folyooApi');
        requests.push(options);
        const answer = answers.shift();
        const value = typeof answer === 'function' ? (answer as (options: IHttpRequestOptions) => unknown)(options) : answer;
        if (value instanceof Error) throw value;
        return value;
      },
    },
  };
  return { context, requests, staticData };
}

const hooks = new FolyooTrigger().webhookMethods.default;
const asHook = (context: object): IHookFunctions => context as unknown as IHookFunctions;
const refusal = (status: number): Error => new NodeApiError(NODE, { message: 'refused' }, { httpCode: String(status) });

const OTHER_SECRET = `whsec_${Buffer.alloc(32, 0x09).toString('base64')}`;
const createdAnswer = (id: string, secret = SECRET) => ({
  subscription: { id, status: 'pending', label: 'n8n', host: 'n8n.example.com', urlEnd: 'hook', createdAt: NOW.toISOString() },
  secret,
});
const listedAnswer = (...items: Array<[string, string]>) => ({ items: items.map(([id, status]) => ({ id, status, label: 'n8n', host: 'n8n.example.com', urlEnd: 'hook', createdAt: NOW.toISOString() })) });

describe('the trigger subscribes and unsubscribes', () => {
  it('subscribes its URL with the workflow name', async () => {
    const { context, requests } = fakeContext([createdAnswer('cm4target')]);
    assert.equal(await hooks.create.call(asHook(context)), true);
    assert.deepEqual(requests, [
      { method: 'POST', url: 'https://voice.folyoo.com/v1/webhook-subscriptions', body: { url: PRODUCTION_URL, label: 'n8n: Neue Anrufe ins CRM' }, json: true },
    ]);
  });

  it('passes a refusal on as an n8n error and keeps nothing', async () => {
    const staticData: IDataObject = {};
    const failed = fakeContext([refusal(403)], { staticData });
    await assert.rejects(hooks.create.call(asHook(failed.context)), NodeApiError);
    assert.equal(await hooks.checkExists.call(asHook(fakeContext([], { staticData }).context)), false);
  });

  it("shows Folyoo's own reason instead of n8n's general sentence for the status", async () => {
    const body = { error: { code: 'target-limit', message: 'Mehr Empfänger sind nicht möglich.' } };
    const error = new NodeApiError(NODE, { message: 'Request failed with status code 409', response: { status: 409, data: body } } as unknown as JsonObject);
    error.context.data = body;
    await assert.rejects(hooks.create.call(asHook(fakeContext([error]).context)), { message: 'Mehr Empfänger sind nicht möglich.', httpCode: '409' });
  });

  it('says what is missing when n8n has no public https address, and asks Folyoo for nothing', async () => {
    const { context, requests } = fakeContext([], { url: 'http://localhost:5678/webhook-test/0d9c/webhook' });
    await assert.rejects(hooks.create.call(asHook(context)), /https/);
    assert.deepEqual(requests, []);
  });

  it('finds its subscription only while Folyoo lists it', async () => {
    const staticData: IDataObject = {};
    await hooks.create.call(asHook(fakeContext([createdAnswer('cm4target')], { staticData }).context));

    const listed = fakeContext([listedAnswer(['cm4target', 'active'])], { staticData });
    assert.equal(await hooks.checkExists.call(asHook(listed.context)), true);
    assert.equal(listed.requests[0]?.url, 'https://voice.folyoo.com/v1/webhook-subscriptions');

    const gone = fakeContext([listedAnswer(['cm4other', 'active'])], { staticData });
    assert.equal(await hooks.checkExists.call(asHook(gone.context)), false);
    const after = fakeContext([], { staticData });
    assert.equal(await hooks.checkExists.call(asHook(after.context)), false);
    assert.deepEqual(after.requests, []);
  });

  it('replaces a broken subscription: removes it and reports none, so n8n makes a new one', async () => {
    const staticData: IDataObject = {};
    await hooks.create.call(asHook(fakeContext([createdAnswer('cm4broken')], { staticData }).context));
    const check = fakeContext([listedAnswer(['cm4broken', 'broken']), undefined], { staticData });
    assert.equal(await hooks.checkExists.call(asHook(check.context)), false);
    assert.deepEqual(
      check.requests.map((request) => `${request.method} ${request.url}`),
      ['GET https://voice.folyoo.com/v1/webhook-subscriptions', 'DELETE https://voice.folyoo.com/v1/webhook-subscriptions/cm4broken'],
    );
    const after = fakeContext([], { staticData });
    assert.equal(await hooks.delete.call(asHook(after.context)), true);
    assert.deepEqual(after.requests, []);
  });

  it("keeps the test URL's subscription apart from the production one", async () => {
    const staticData: IDataObject = {};
    await hooks.create.call(asHook(fakeContext([createdAnswer('cm4prod')], { staticData }).context));
    const test = fakeContext([createdAnswer('cm4test', OTHER_SECRET), undefined], { url: TEST_URL, staticData });
    assert.equal(await hooks.checkExists.call(asHook(test.context)), false);
    await hooks.create.call(asHook(test.context));
    assert.equal(await hooks.delete.call(asHook(test.context)), true);
    assert.deepEqual(test.requests.map((request) => `${request.method} ${request.url}`).at(-1), 'DELETE https://voice.folyoo.com/v1/webhook-subscriptions/cm4test');

    const production = fakeContext([listedAnswer(['cm4prod', 'pending'])], { staticData });
    assert.equal(await hooks.checkExists.call(asHook(production.context)), true);
  });

  it('unsubscribes, takes 404 as already gone, and keeps the subscription when Folyoo could not remove it', async () => {
    const subscribed = async (id: string): Promise<IDataObject> => {
      const staticData: IDataObject = {};
      await hooks.create.call(asHook(fakeContext([createdAnswer(id)], { staticData }).context));
      return staticData;
    };

    const removed = fakeContext([undefined], { staticData: await subscribed('cm4/target') });
    assert.equal(await hooks.delete.call(asHook(removed.context)), true);
    assert.deepEqual(removed.requests, [{ method: 'DELETE', url: 'https://voice.folyoo.com/v1/webhook-subscriptions/cm4%2Ftarget', json: true }]);
    assert.equal(await hooks.delete.call(asHook(fakeContext([], { staticData: removed.staticData }).context)), true);

    const gone = fakeContext([refusal(404)], { staticData: await subscribed('cm4target') });
    assert.equal(await hooks.delete.call(asHook(gone.context)), true);
    assert.equal(await hooks.checkExists.call(asHook(fakeContext([], { staticData: gone.staticData }).context)), false);

    const down = fakeContext([refusal(503)], { staticData: await subscribed('cm4target') });
    assert.equal(await hooks.delete.call(asHook(down.context)), false);
    assert.equal(await hooks.checkExists.call(asHook(fakeContext([listedAnswer(['cm4target', 'active'])], { staticData: down.staticData }).context)), true);
  });
});

describe('the trigger webhook', () => {
  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: NOW.getTime() }));
  afterEach(() => mock.timers.reset());

  const event = { id: 'evt_cm4call', type: 'call.completed', version: 1, occurredAt: NOW.toISOString(), data: { call: { id: 'cm4call' }, requests: [] } };

  /** Signed the way the Standard Webhooks spec describes, apart from the node's own check. */
  function signed(body: string, secret = SECRET, at = NOW): Record<string, string> {
    const timestamp = String(Math.floor(at.getTime() / 1000));
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    const signature = createHmac('sha256', key).update(`evt_cm4call.${timestamp}.${body}`).digest('base64');
    return { 'webhook-id': 'evt_cm4call', 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}` };
  }

  /** The node's static data after it subscribed its production URL (SECRET) and its test URL (OTHER_SECRET). */
  async function subscribedBoth(): Promise<IDataObject> {
    const staticData: IDataObject = {};
    await hooks.create.call(asHook(fakeContext([createdAnswer('cm4prod')], { staticData }).context));
    await hooks.create.call(asHook(fakeContext([createdAnswer('cm4test', OTHER_SECRET)], { url: TEST_URL, staticData }).context));
    return staticData;
  }

  function delivery(headers: Record<string, string>, parsed: IDataObject, rawBody: Buffer | undefined, staticData: IDataObject, url: string | null = PRODUCTION_URL) {
    const response = { statusCode: 200, sent: undefined as unknown };
    const res = {
      status(code: number) {
        response.statusCode = code;
        return res;
      },
      json(value: unknown) {
        response.sent = value;
        return res;
      },
    };
    const context = {
      getWorkflowStaticData: () => staticData,
      getNodeWebhookUrl: () => url ?? undefined,
      getBodyData: () => parsed,
      getHeaderData: () => headers,
      getRequestObject: () => ({ rawBody }),
      getResponseObject: () => res,
      helpers: { returnJsonArray: (json: IDataObject) => [{ json }] },
    };
    return { context: context as unknown as IWebhookFunctions, response };
  }

  const trigger = new FolyooTrigger();

  it("starts the workflow for a delivery signed with its URL's own secret, and only that one", async () => {
    const staticData = await subscribedBoth();
    const body = JSON.stringify(event);
    const production = delivery(signed(body), event, Buffer.from(body), staticData);
    assert.deepEqual(await trigger.webhook.call(production.context), { workflowData: [[{ json: event }]] });
    assert.equal(production.response.statusCode, 200);
    const test = delivery(signed(body, OTHER_SECRET), event, Buffer.from(body), staticData, TEST_URL);
    assert.deepEqual(await trigger.webhook.call(test.context), { workflowData: [[{ json: event }]] });

    const crossed = delivery(signed(body, OTHER_SECRET), event, Buffer.from(body), staticData);
    assert.deepEqual(await trigger.webhook.call(crossed.context), { noWebhookResponse: true });
    assert.equal(crossed.response.statusCode, 401);
  });

  it("accepts any of the node's own secrets when n8n names no URL it subscribed", async () => {
    const staticData = await subscribedBoth();
    const body = JSON.stringify(event);
    for (const secret of [SECRET, OTHER_SECRET]) {
      const { context } = delivery(signed(body, secret), event, Buffer.from(body), staticData, null);
      assert.deepEqual(await trigger.webhook.call(context), { workflowData: [[{ json: event }]] });
    }
  });

  it('checks the parsed body serialised again when n8n kept no raw bytes', async () => {
    const { context } = delivery(signed(JSON.stringify(event)), event, undefined, await subscribedBoth());
    assert.deepEqual(await trigger.webhook.call(context), { workflowData: [[{ json: event }]] });
  });

  it('answers 401 and starts nothing for a forged, stale or unexpected delivery', async () => {
    const staticData = await subscribedBoth();
    const body = JSON.stringify(event);
    const forged = JSON.stringify({ ...event, id: 'evt_forged' });
    const strangerSecret = `whsec_${Buffer.alloc(32, 0x0b).toString('base64')}`;
    const cases = [
      delivery(signed(body), JSON.parse(forged) as IDataObject, Buffer.from(forged), staticData),
      delivery(signed(body, strangerSecret), event, Buffer.from(body), staticData),
      delivery(signed(body, SECRET, new Date(NOW.getTime() - 6 * 60_000)), event, Buffer.from(body), staticData),
      delivery({}, event, Buffer.from(body), staticData),
      delivery(signed(body), event, Buffer.from(body), {}),
    ];
    for (const { context, response } of cases) {
      assert.deepEqual(await trigger.webhook.call(context), { noWebhookResponse: true });
      assert.equal(response.statusCode, 401);
    }
  });

  it('acknowledges an event of another type without starting the workflow', async () => {
    const other = { ...event, type: 'call.started' };
    const body = JSON.stringify(other);
    const { context } = delivery(signed(body), other, Buffer.from(body), await subscribedBoth());
    assert.deepEqual(await trigger.webhook.call(context), { webhookResponse: { ignored: true } });
  });
});

describe('the Folyoo node', () => {
  const node = new Folyoo();
  const asExecute = (context: object): IExecuteFunctions => context as unknown as IExecuteFunctions;
  const call = (id: number): IDataObject => ({ id: `cm4call${id}` });

  it('reads one call by its id', async () => {
    const { context, requests } = fakeContext([call(1)], { parameters: { resource: 'call', operation: 'get', callId: 'cm4call1' } });
    assert.deepEqual(await node.execute.call(asExecute(context)), [[{ json: call(1), pairedItem: { item: 0 } }]]);
    assert.deepEqual(requests, [{ method: 'GET', url: 'https://voice.folyoo.com/v1/calls/cm4call1', json: true }]);
  });

  it('pages through requests up to the limit, with kind and since', async () => {
    const page = (from: number, count: number, nextCursor: string | null) => ({ items: Array.from({ length: count }, (_, i) => call(from + i)), nextCursor });
    const { context, requests } = fakeContext([page(0, 100, 'c1'), page(100, 100, 'c2')], {
      parameters: { resource: 'request', operation: 'getAll', returnAll: false, limit: 150, since: '2026-12-19T10:15:00Z', kind: 'appointment_booked' },
    });
    const [items] = await node.execute.call(asExecute(context));
    assert.equal(items?.length, 150);
    assert.deepEqual(
      requests.map((request) => request.qs),
      [
        { since: '2026-12-19T10:15:00.000Z', kind: 'appointment_booked', limit: 100 },
        { since: '2026-12-19T10:15:00.000Z', kind: 'appointment_booked', limit: 50, cursor: 'c1' },
      ],
    );
    assert.equal(requests[0]?.url, 'https://voice.folyoo.com/v1/requests');
  });

  it('reads every page when asked for all', async () => {
    const { context, requests } = fakeContext(
      [
        { items: [call(1)], nextCursor: 'c1' },
        { items: [call(2)], nextCursor: null },
      ],
      { parameters: { resource: 'call', operation: 'getAll', returnAll: true } },
    );
    const [items] = await node.execute.call(asExecute(context));
    assert.deepEqual(items?.map((item) => item.json), [call(1), call(2)]);
    assert.deepEqual(requests.map((request) => request.qs), [{ limit: 100 }, { limit: 100, cursor: 'c1' }]);
  });

  it("reads a picked time in the workflow's time zone, and takes the dates an expression yields", async () => {
    const luxonLike = { toJSON: () => '2026-12-19T11:15:00.000+01:00' };
    const cases: Array<[unknown, string]> = [
      ['2026-12-19T11:15:00', '2026-12-19T10:15:00.000Z'],
      ['2026-07-01T00:30:00', '2026-06-30T22:30:00.000Z'],
      ['2026-12-19', '2026-12-18T23:00:00.000Z'],
      ['2026-12-19T11:15', '2026-12-19T10:15:00.000Z'],
      ['2026-12-19T11:15:00+01:00', '2026-12-19T10:15:00.000Z'],
      ['2026-12-19T04:45:00.250-0530', '2026-12-19T10:15:00.250Z'],
      ['2028-02-29T00:00:00Z', '2028-02-29T00:00:00.000Z'],
      [luxonLike, '2026-12-19T10:15:00.000Z'],
      [NOW, '2026-12-19T10:15:00.000Z'],
    ];
    for (const [since, expected] of cases) {
      const { context, requests } = fakeContext([{ items: [], nextCursor: null }], { parameters: { resource: 'call', operation: 'getAll', returnAll: true, since: since as string } });
      await node.execute.call(asExecute(context));
      assert.deepEqual(requests[0]?.qs, { since: expected, limit: 100 });
    }
  });

  it('refuses a kind it does not know instead of reading every request', async () => {
    const { context, requests } = fakeContext([], { parameters: { resource: 'request', operation: 'getAll', returnAll: true, kind: 'termin' } });
    await assert.rejects(node.execute.call(asExecute(context)), /Kind must be/);
    assert.deepEqual(requests, []);
  });

  it('refuses a time that is not ISO 8601 or does not exist, and names the form it expects', async () => {
    const cases: unknown[] = [
      '05.12.2026',
      '2026-02-31',
      '7',
      'call 5',
      'gestern',
      '2027-02-29T10:00:00',
      '2026-13-01',
      '2026-12-19T24:00:00',
      '2026-12-19T10:60',
      '2026-12-19T10:15:00+25:00',
      '2026-12-19 10:15',
      7,
      true,
      {},
      new Date(Number.NaN),
    ];
    for (const since of cases) {
      const { context, requests } = fakeContext([], { parameters: { resource: 'call', operation: 'getAll', returnAll: true, since: since as string } });
      await assert.rejects(node.execute.call(asExecute(context)), /Since must be a date like 2026-12-19 or .*2026-12-19T10:15/, String(since));
      assert.deepEqual(requests, []);
    }
  });

  it('refuses an answer it does not know', async () => {
    const oddAnswer = fakeContext([{ items: 'none' }], { parameters: { resource: 'call', operation: 'getAll', returnAll: true } });
    await assert.rejects(node.execute.call(asExecute(oddAnswer.context)), /unexpected shape/);
  });
});
