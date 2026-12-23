// The built package as n8n loads it: every file the `n8n` section names exists, holds the class its file name
// names (n8n instantiates `require(file).<first part of the file name>` in a separate context), and has its icon.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createContext, Script } from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  name: string;
  keywords: string[];
  dependencies?: Record<string, string>;
  peerDependencies: Record<string, string>;
  n8n: { n8nNodesApiVersion: number; credentials: string[]; nodes: string[] };
};

interface Described {
  name?: string;
  icon?: string;
  description?: { name: string; icon: string; credentials?: Array<{ name: string }> };
}

/** The way n8n's loader does it: the class named by the file, instantiated in a context that only has `require`. */
function loadAsN8n(file: string): Described {
  const path = join(root, file).replaceAll('\\', '/');
  const [className] = basename(file).split('.');
  const context = createContext({ require: createRequire(path) });
  return new Script(`new (require('${path}').${className})()`).runInContext(context) as Described;
}

function iconNextTo(file: string, icon: string | undefined): void {
  assert.ok(icon?.startsWith('file:'), `${file} has a file icon`);
  assert.ok(icon && existsSync(join(root, dirname(file), icon.slice('file:'.length))), `${file} has its icon beside it`);
}

describe('the built package', () => {
  it('is a community node package without runtime dependencies', () => {
    assert.equal(manifest.name, 'n8n-nodes-folyoo');
    assert.ok(manifest.keywords.includes('n8n-community-node-package'));
    assert.equal(manifest.dependencies, undefined);
    assert.ok('n8n-workflow' in manifest.peerDependencies);
    assert.equal(manifest.n8n.n8nNodesApiVersion, 1);
  });

  it('holds no other file n8n would take for a node when dist is mounted as a private extension', () => {
    const found = readdirSync(join(root, 'dist'), { recursive: true, encoding: 'utf8' })
      .map((file) => `dist/${file.replaceAll('\\', '/')}`)
      .filter((file) => /\.(node|credentials)\.js$/.test(file));
    assert.deepEqual(found.sort(), [...manifest.n8n.credentials, ...manifest.n8n.nodes].sort());
  });

  it('loads every credential and node the way n8n does, each with its icon', () => {
    const credentialNames = manifest.n8n.credentials.map((file) => {
      const credential = loadAsN8n(file);
      iconNextTo(file, credential.icon);
      return credential.name;
    });
    assert.deepEqual(credentialNames, ['folyooApi']);

    const nodes = manifest.n8n.nodes.map((file) => {
      const { description } = loadAsN8n(file);
      assert.ok(description, `${file} describes a node`);
      iconNextTo(file, description.icon);
      assert.deepEqual(description.credentials?.map((credential) => credential.name), credentialNames);
      return description.name;
    });
    assert.deepEqual(nodes, ['folyoo', 'folyooTrigger']);
  });
});
