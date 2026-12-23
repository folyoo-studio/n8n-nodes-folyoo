// Starts a workflow after every finished call: activating subscribes the node's URL to `call.completed` on /v1,
// deactivating removes the subscription. Only a delivery signed with one of the node's own secrets starts the workflow.
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import type { IDataObject, IHookFunctions, INodeType, INodeTypeDescription, IWebhookFunctions, IWebhookResponseData } from 'n8n-workflow';

import {
  BROKEN,
  CALL_COMPLETED,
  CREDENTIAL_NAME,
  folyooCall,
  httpStatusOf,
  readCreatedSubscription,
  readEventHead,
  readSubscriptionList,
  ROUTES,
} from '../../lib/folyoo-api.js';
import { signedHeadersOf, webhookSignatureValid } from '../../lib/webhook-signature.js';

const LABEL_MAX = 80;

interface Subscription extends IDataObject {
  id: string;
  secret: string;
}

/** The node's subscriptions by the URL they deliver to: n8n's test URL and its production URL each have their own. */
function subscriptionsOf(context: IHookFunctions | IWebhookFunctions): Record<string, Subscription> {
  const data = context.getWorkflowStaticData('node');
  data.subscriptions ??= {};
  return data.subscriptions as Record<string, Subscription>;
}

/** Removes it at Folyoo; already gone (404: removed in the portal, with its key, or after a 410) counts as removed. */
async function unsubscribe(context: IHookFunctions, id: string): Promise<boolean> {
  try {
    await folyooCall(context, ROUTES.removeSubscription, () => undefined, { params: { subscriptionId: id } });
    return true;
  } catch (error) {
    return httpStatusOf(error) === 404;
  }
}

export class FolyooTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Folyoo Trigger',
    name: 'folyooTrigger',
    icon: 'file:folyoo.svg',
    group: ['trigger'],
    version: 1,
    subtitle: 'When a call has ended',
    description: 'Starts when a call to your Folyoo phone assistant has ended',
    defaults: { name: 'Folyoo Trigger' },
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: CREDENTIAL_NAME, required: true }],
    webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
    properties: [
      {
        displayName:
          'Starts after every finished call, with everything the caller left. When you create the API key in the Folyoo portal, tick "Darf Webhooks anlegen". Your n8n needs a public https address. Folyoo sends your company an email the first time this key connects this n8n.',
        name: 'notice',
        type: 'notice',
        default: '',
      },
    ],
  };

  webhookMethods = {
    default: {
      async checkExists(this: IHookFunctions): Promise<boolean> {
        const url = this.getNodeWebhookUrl('default');
        const subscriptions = subscriptionsOf(this);
        const own = url ? subscriptions[url] : undefined;
        if (!url || !own) return false;
        const { items } = await folyooCall(this, ROUTES.listSubscriptions, readSubscriptionList);
        const listed = items.find((item) => item.id === own.id);
        if (listed && listed.status !== BROKEN) return true;
        // A broken one is replaced: a new subscription starts receiving at once.
        if (listed && !(await unsubscribe(this, own.id))) return false;
        delete subscriptions[url];
        return false;
      },

      async create(this: IHookFunctions): Promise<boolean> {
        const url = this.getNodeWebhookUrl('default');
        if (!url) return false;
        if (!url.startsWith('https://')) {
          throw new NodeOperationError(this.getNode(), 'Folyoo can only send calls to an n8n with a public https address.', {
            description: `This n8n gives its address as ${new URL(url).origin}. Set N8N_WEBHOOK_URL (WEBHOOK_URL before n8n 2.30.0) to its public https address.`,
          });
        }
        const label = `n8n: ${this.getWorkflow().name ?? 'Workflow'}`.slice(0, LABEL_MAX);
        const created = await folyooCall(this, ROUTES.createSubscription, readCreatedSubscription, { body: { url, label } });
        subscriptionsOf(this)[url] = { id: created.subscription.id, secret: created.secret };
        return true;
      },

      async delete(this: IHookFunctions): Promise<boolean> {
        const url = this.getNodeWebhookUrl('default');
        const subscriptions = subscriptionsOf(this);
        const own = url ? subscriptions[url] : undefined;
        if (!url || !own) return true;
        if (!(await unsubscribe(this, own.id))) return false;
        delete subscriptions[url];
        return true;
      },
    },
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const subscriptions = subscriptionsOf(this);
    const url = this.getNodeWebhookUrl('default');
    const own = url ? subscriptions[url] : undefined;
    // Without an entry for the URL n8n names here, each of the node's own secrets may have signed it.
    const secrets = own ? [own.secret] : Object.values(subscriptions).map((subscription) => subscription.secret);
    const body = this.getBodyData();
    // n8n keeps the received bytes in rawBody. Without them the parsed body is serialised again: that matches the
    // bytes Folyoo signed (JSON.stringify of the same object) or fails the check, so it never lets a forgery through.
    const rawBody: unknown = this.getRequestObject().rawBody;
    const signed = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = signedHeadersOf(this.getHeaderData());
    const now = new Date();
    if (!secrets.some((secret) => webhookSignatureValid(secret, headers, signed, now))) {
      this.getResponseObject().status(401).json({ error: 'invalid-signature' });
      return { noWebhookResponse: true };
    }
    if (readEventHead(body)?.type !== CALL_COMPLETED) return { webhookResponse: { ignored: true } };
    return { workflowData: [this.helpers.returnJsonArray(body)] };
  }
}
