// The part of Folyoo's /v1 API these nodes use: routes, query and body fields, and the readers of its answers.
// A test in Folyoo's main repository checks each of them against the API's own contract, every field a reader touches
// included, so a renamed field fails there and not in a customer's workflow.
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import type { IDataObject, IExecuteFunctions, IHookFunctions, IHttpRequestMethods, INode, JsonObject } from 'n8n-workflow';

export const CREDENTIAL_NAME = 'folyooApi';
export const DEFAULT_BASE_URL = 'https://voice.folyoo.com';
export const CALL_COMPLETED = 'call.completed';

export const ROUTES = {
  company: { method: 'GET', path: '/v1/company' },
  listCalls: { method: 'GET', path: '/v1/calls' },
  getCall: { method: 'GET', path: '/v1/calls/:callId' },
  listRequests: { method: 'GET', path: '/v1/requests' },
  getRequest: { method: 'GET', path: '/v1/requests/:requestId' },
  listSubscriptions: { method: 'GET', path: '/v1/webhook-subscriptions' },
  createSubscription: { method: 'POST', path: '/v1/webhook-subscriptions' },
  removeSubscription: { method: 'DELETE', path: '/v1/webhook-subscriptions/:subscriptionId' },
} as const satisfies Record<string, { method: IHttpRequestMethods; path: string }>;
export type Route = (typeof ROUTES)[keyof typeof ROUTES];

/** The API's largest page. */
export const PAGE_SIZE_MAX = 100;

export const REQUEST_KINDS = ['message', 'appointment_request', 'appointment_booked'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export interface CallListQuery {
  since?: string;
  limit?: number;
  cursor?: string;
}
export interface RequestListQuery extends CallListQuery {
  kind?: RequestKind;
}
export interface CreateSubscriptionBody {
  url: string;
  label?: string;
}

export interface Page {
  items: IDataObject[];
  nextCursor: string | null;
}
/** A subscription whose receiver kept refusing; Folyoo holds its events until it is reconnected. */
export const BROKEN = 'broken';

export interface SubscriptionList {
  items: Array<{ id: string; status: string }>;
}
export interface CreatedSubscription {
  subscription: { id: string };
  secret: string;
}
export interface EventHead {
  type: string;
}

/** An answer without the fields these nodes read: the API changed under an old package. */
export class UnexpectedAnswer extends Error {
  constructor() {
    super('Folyoo answered in an unexpected shape. Please update the n8n-nodes-folyoo package.');
  }
}

const isObject = (value: unknown): value is IDataObject => typeof value === 'object' && value !== null && !Array.isArray(value);

function objectsOf(value: unknown): IDataObject[] {
  if (!Array.isArray(value) || !value.every(isObject)) throw new UnexpectedAnswer();
  return value;
}

function stringOf(value: unknown): string {
  if (typeof value !== 'string' || value === '') throw new UnexpectedAnswer();
  return value;
}

/** One call or one request, passed on whole: these nodes read none of its fields. */
export function readObject(answer: unknown): IDataObject {
  if (!isObject(answer)) throw new UnexpectedAnswer();
  return answer;
}

export function readPage(answer: unknown): Page {
  if (!isObject(answer)) throw new UnexpectedAnswer();
  const { nextCursor } = answer;
  if (nextCursor !== null && typeof nextCursor !== 'string') throw new UnexpectedAnswer();
  return { items: objectsOf(answer.items), nextCursor };
}

export function readSubscriptionList(answer: unknown): SubscriptionList {
  if (!isObject(answer)) throw new UnexpectedAnswer();
  return { items: objectsOf(answer.items).map((item) => ({ id: stringOf(item.id), status: stringOf(item.status) })) };
}

export function readCreatedSubscription(answer: unknown): CreatedSubscription {
  if (!isObject(answer) || !isObject(answer.subscription)) throw new UnexpectedAnswer();
  return { subscription: { id: stringOf(answer.subscription.id) }, secret: stringOf(answer.secret) };
}

/** Null when the body is not an event at all. */
export function readEventHead(body: unknown): EventHead | null {
  return isObject(body) && typeof body.type === 'string' ? { type: body.type } : null;
}

export function pathOf(route: Route, params: Record<string, string> = {}): string {
  return route.path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const value = params[name];
    if (!value) throw new Error(`missing path parameter ${name}`);
    return encodeURIComponent(value);
  });
}

type RequestOptions = { params?: Record<string, string>; qs?: CallListQuery | RequestListQuery; body?: CreateSubscriptionBody };

async function folyooRequest(context: IExecuteFunctions | IHookFunctions, route: Route, options: RequestOptions): Promise<unknown> {
  const credentials = await context.getCredentials(CREDENTIAL_NAME);
  const configured = typeof credentials.baseUrl === 'string' && credentials.baseUrl.trim() !== '' ? credentials.baseUrl.trim() : DEFAULT_BASE_URL;
  return context.helpers.httpRequestWithAuthentication.call(context, CREDENTIAL_NAME, {
    method: route.method,
    url: `${configured.replace(/\/+$/, '')}${pathOf(route, options.params)}`,
    ...(options.qs ? { qs: { ...options.qs } } : {}),
    ...(options.body ? { body: { ...options.body } } : {}),
    json: true,
  });
}

/** One request, its answer read by `read`; every failure leaves as the error n8n shows. */
export async function folyooCall<T>(
  context: IExecuteFunctions | IHookFunctions,
  route: Route,
  read: (answer: unknown) => T,
  options: RequestOptions = {},
): Promise<T> {
  try {
    return read(await folyooRequest(context, route, options));
  } catch (error) {
    throw nodeErrorOf(context.getNode(), error);
  }
}

/** Folyoo's own message in the answer n8n kept with the error, or undefined. */
function reasonOf(error: NodeApiError): string | undefined {
  const { data } = error.context;
  if (!isObject(data) || !isObject(data.error)) return undefined;
  return typeof data.error.message === 'string' && data.error.message !== '' ? data.error.message : undefined;
}

/** The error n8n shows: Folyoo's own message from the answer (German), or the unexpected-answer notice. */
export function nodeErrorOf(node: INode, error: unknown): NodeApiError | NodeOperationError {
  if (error instanceof NodeApiError) {
    // n8n's headline is one general sentence per status; the reason is what a person can act on.
    const reason = reasonOf(error);
    if (reason) {
      error.message = reason;
      error.description = undefined;
    }
    return error;
  }
  if (error instanceof NodeOperationError) return error;
  if (error instanceof UnexpectedAnswer) return new NodeOperationError(node, error.message);
  return new NodeApiError(node, error as JsonObject);
}

/** The HTTP status of a failed request, as n8n's request helpers report it. */
export function httpStatusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { httpCode, response } = error as { httpCode?: unknown; response?: { status?: unknown } };
  const status = typeof httpCode === 'string' ? Number(httpCode) : response?.status;
  return typeof status === 'number' && Number.isInteger(status) ? status : undefined;
}
