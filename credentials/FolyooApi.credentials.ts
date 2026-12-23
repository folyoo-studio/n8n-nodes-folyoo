// A company's API key from the Folyoo portal, sent as a bearer token. The connection test reads the company's name.
import type { IAuthenticateGeneric, Icon, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

import { CREDENTIAL_NAME, DEFAULT_BASE_URL, ROUTES } from '../lib/folyoo-api.js';

export class FolyooApi implements ICredentialType {
  name = CREDENTIAL_NAME;

  displayName = 'Folyoo API';

  icon: Icon = 'file:folyoo.svg';

  documentationUrl = 'https://github.com/folyoo-studio/n8n-nodes-folyoo#credential-folyoo-api';

  properties: INodeProperties[] = [
    {
      displayName: 'API Key',
      name: 'apiKey',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      required: true,
      placeholder: 'fyk_...',
      hint: 'From the Folyoo portal: Integrationen, "Für Technik-Profis". For the Folyoo Trigger, tick "Darf Webhooks anlegen" there.',
    },
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: DEFAULT_BASE_URL,
      required: true,
      description: 'Leave as it is unless Folyoo gives you another address',
    },
  ];

  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
  };

  test: ICredentialTestRequest = {
    request: { baseURL: '={{$credentials.baseUrl}}', url: ROUTES.company.path, method: ROUTES.company.method },
  };
}
