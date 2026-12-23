import { config } from '@n8n/node-cli/eslint';
import { globalIgnores } from 'eslint/config';

// The tests run on Node and are not published; the rules are about what runs inside n8n.
export default [globalIgnores(['test']), ...config];
