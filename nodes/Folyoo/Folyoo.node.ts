// Reads a company's calls and requests over /v1, in the same shapes the `call.completed` event carries.
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import type { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties, INodeType, INodeTypeDescription } from 'n8n-workflow';

import { CREDENTIAL_NAME, folyooCall, nodeErrorOf, PAGE_SIZE_MAX, readObject, readPage, REQUEST_KINDS, ROUTES } from '../../lib/folyoo-api.js';
import { instantOf } from '../../lib/instant.js';

import type { CallListQuery, RequestKind, RequestListQuery, Route } from '../../lib/folyoo-api.js';

const KIND_NAMES: Record<RequestKind, string> = {
  message: 'Message',
  appointment_request: 'Appointment Request',
  appointment_booked: 'Booked Appointment',
};

const isRequestKind = (value: unknown): value is RequestKind => REQUEST_KINDS.some((kind) => kind === value);

async function listAll(context: IExecuteFunctions, route: Route, query: CallListQuery | RequestListQuery, max: number | null): Promise<IDataObject[]> {
  const items: IDataObject[] = [];
  let cursor: string | undefined;
  do {
    const limit = max === null ? PAGE_SIZE_MAX : Math.min(PAGE_SIZE_MAX, max - items.length);
    const page = await folyooCall(context, route, readPage, { qs: { ...query, limit, ...(cursor ? { cursor } : {}) } });
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && (max === null || items.length < max));
  return max === null ? items : items.slice(0, max);
}

function maxOf(context: IExecuteFunctions, index: number): number | null {
  if (context.getNodeParameter('returnAll', index) === true) return null;
  const limit = context.getNodeParameter('limit', index);
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
    throw new NodeOperationError(context.getNode(), 'Limit must be a whole number of at least 1.', { itemIndex: index });
  }
  return limit;
}

function sinceOf(context: IExecuteFunctions, index: number): string | undefined {
  const value: unknown = context.getNodeParameter('since', index, '');
  if (value === undefined || value === null || value === '') return undefined;
  // n8n hands a picked time over without a zone: the person meant the workflow's.
  const at = instantOf(value, context.getTimezone());
  if (!at) {
    throw new NodeOperationError(context.getNode(), 'Since must be a date like 2026-12-19 or a date and time like 2026-12-19T10:15, with or without a time zone (Z or +01:00).', {
      itemIndex: index,
    });
  }
  return at.toISOString();
}

function kindOf(context: IExecuteFunctions, index: number): RequestKind | undefined {
  const value: unknown = context.getNodeParameter('kind', index, '');
  if (value === undefined || value === null || value === '') return undefined;
  if (!isRequestKind(value)) throw new NodeOperationError(context.getNode(), `Kind must be one of: ${REQUEST_KINDS.join(', ')}.`, { itemIndex: index });
  return value;
}

/** The operations of one resource, so n8n's node list offers "Get a call" and "Get many requests" by name. */
function operationsOf(resource: 'call' | 'request'): INodeProperties {
  return {
    displayName: 'Operation',
    name: 'operation',
    type: 'options',
    noDataExpression: true,
    options: [
      { name: 'Get', value: 'get', action: `Get a ${resource}`, description: `Read one ${resource} by its ID` },
      { name: 'Get Many', value: 'getAll', action: `Get many ${resource}s`, description: `Read a list of ${resource}s, newest first` },
    ],
    default: 'getAll',
    displayOptions: { show: { resource: [resource] } },
  };
}

export class Folyoo implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Folyoo',
    name: 'folyoo',
    icon: 'file:folyoo.svg',
    group: ['input'],
    version: 1,
    subtitle: '={{$parameter["operation"] === "getAll" ? "Get many " + $parameter["resource"] + "s" : "Get " + $parameter["resource"]}}',
    description: 'Read the calls and requests of your Folyoo phone assistant',
    defaults: { name: 'Folyoo' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: CREDENTIAL_NAME, required: true }],
    usableAsTool: true,
    properties: [
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        options: [
          { name: 'Call', value: 'call', description: 'A finished call with its duration and outcome' },
          { name: 'Request', value: 'request', description: 'What a caller left: a message, an appointment request or a booked appointment' },
        ],
        default: 'request',
      },
      operationsOf('call'),
      operationsOf('request'),
      {
        displayName: 'Request ID',
        name: 'requestId',
        type: 'string',
        required: true,
        default: '',
        description: 'The ID of the request, for example from the Folyoo Trigger',
        displayOptions: { show: { resource: ['request'], operation: ['get'] } },
      },
      {
        displayName: 'Call ID',
        name: 'callId',
        type: 'string',
        required: true,
        default: '',
        description: 'The ID of the call, for example from the Folyoo Trigger',
        displayOptions: { show: { resource: ['call'], operation: ['get'] } },
      },
      {
        displayName: 'Return All',
        name: 'returnAll',
        type: 'boolean',
        default: false,
        description: 'Whether to return all results or only up to a given limit',
        displayOptions: { show: { operation: ['getAll'] } },
      },
      {
        displayName: 'Limit',
        name: 'limit',
        type: 'number',
        typeOptions: { minValue: 1 },
        default: 50,
        description: 'Max number of results to return',
        displayOptions: { show: { operation: ['getAll'], returnAll: [false] } },
      },
      {
        displayName: 'Since',
        name: 'since',
        type: 'dateTime',
        default: '',
        description: "Only results from this time on, in the workflow's time zone. Leave empty for all.",
        displayOptions: { show: { operation: ['getAll'] } },
      },
      {
        displayName: 'Kind',
        name: 'kind',
        type: 'options',
        options: [{ name: 'All Kinds', value: '' }, ...REQUEST_KINDS.map((kind) => ({ name: KIND_NAMES[kind], value: kind }))],
        default: '',
        description: 'Only messages, only appointment requests or only booked appointments',
        displayOptions: { show: { resource: ['request'], operation: ['getAll'] } },
      },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const out: INodeExecutionData[] = [];
    const count = this.getInputData().length;
    for (let index = 0; index < count; index++) {
      try {
        const resource = this.getNodeParameter('resource', index);
        const operation = this.getNodeParameter('operation', index);
        if (operation === 'get') {
          const one =
            resource === 'call'
              ? await folyooCall(this, ROUTES.getCall, readObject, { params: { callId: String(this.getNodeParameter('callId', index)) } })
              : await folyooCall(this, ROUTES.getRequest, readObject, { params: { requestId: String(this.getNodeParameter('requestId', index)) } });
          out.push({ json: one, pairedItem: { item: index } });
          continue;
        }
        const max = maxOf(this, index);
        const since = sinceOf(this, index);
        const kind = resource === 'request' ? kindOf(this, index) : undefined;
        const query: RequestListQuery = { ...(since ? { since } : {}), ...(kind ? { kind } : {}) };
        const items = await listAll(this, resource === 'call' ? ROUTES.listCalls : ROUTES.listRequests, query, max);
        out.push(...items.map((json) => ({ json, pairedItem: { item: index } })));
      } catch (error) {
        if (!this.continueOnFail()) throw nodeErrorOf(this.getNode(), error);
        out.push({ json: { error: error instanceof Error ? error.message : String(error) }, pairedItem: { item: index } });
      }
    }
    return [out];
  }
}
