// Smoke-test only the local npm installation. Do not connect to EventKit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const installed = process.argv[2];
const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const source = readFileSync('vendor/event/Sources/event/main.swift', 'utf8');
const expected = source.match(/^\s*version:\s*"([^"]+)"/m)?.[1];
assert.ok(expected, 'Missing Swift CLI version');

// Exercise the same production validator and path resolution as a normal tool.
const { executeEventCliPlain } = await import(
  pathToFileURL(join(installed, 'dist/utils/eventCli.js')).href
);
assert.equal(await executeEventCliPlain(['--version']), expected);

const client = new Client({ name: 'package-check', version: '1' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(installed, 'dist/index.js'), '--require-write-confirmation'],
});
try {
  await client.connect(transport);
  const reported = client.getServerVersion();
  assert.equal(reported?.name, name);
  assert.equal(reported?.version, version);
  console.log(`Verified ${name}@${version} with event ${expected}`);
} finally {
  await client.close();
}
