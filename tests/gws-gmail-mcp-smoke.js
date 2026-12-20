import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { buildGwsArgs, extractGwsAuthUrl, isGwsAuthorized } from '../scripts/gws-gmail-mcp.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const adapter = resolve(root, 'scripts', 'gws-gmail-mcp.js');
const fakeGws = resolve(root, 'tests', 'fixtures', 'fake-gws.js');

const searchArgs = buildGwsArgs('gmail_search_threads', {
  query: 'is:unread newer_than:7d',
  maxResults: 5,
});
assert.deepEqual(searchArgs.slice(0, 4), ['gmail', 'users', 'threads', 'list']);
assert.deepEqual(JSON.parse(searchArgs[5]), {
  userId: 'me',
  q: 'is:unread newer_than:7d',
  maxResults: 5,
  includeSpamTrash: false,
});
assert.throws(() => buildGwsArgs('gmail_search_threads', { query: '', maxResults: 5 }), /query/);
assert.throws(() => buildGwsArgs('gmail_search_threads', { query: 'x', maxResults: 100 }), /maxResults/);
assert.deepEqual(buildGwsArgs('gmail_auth_login'), ['auth', 'login', '-s', 'gmail', '--readonly']);
assert.equal(
  extractGwsAuthUrl('\u001b[32mPresenting auth url to user:\u001b[0m https://accounts.google.com/o/oauth2/auth?client_id=abc&scope=gmail.readonly'),
  'https://accounts.google.com/o/oauth2/auth?client_id=abc&scope=gmail.readonly',
);
assert.equal(extractGwsAuthUrl('no link here'), null);
assert.equal(isGwsAuthorized({ auth_method: 'none', encrypted_credentials_exists: false }), false);
assert.equal(isGwsAuthorized({ auth_method: 'oauth' }), true);
assert.equal(isGwsAuthorized({ auth_method: 'none', encrypted_credentials_exists: true }), true);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [adapter],
  cwd: root,
  env: { ...process.env, AGENTBOX_GWS_RUN_JS: fakeGws, AGENTBOX_FAKE_GWS_LOGIN_WAIT_MS: '2000' },
  stderr: 'pipe',
});
const client = new Client({ name: 'agentbox-gmail-adapter-test', version: '0.1.0' });
try {
  await client.connect(transport);
  const listed = await client.listTools();
  assert.deepEqual(listed.tools.map(tool => tool.name), [
    'gmail_auth_status',
    'gmail_auth_login',
    'gmail_search_threads',
    'gmail_get_thread',
    'gmail_get_message',
    'gmail_list_labels',
  ]);
  const result = await client.callTool({
    name: 'gmail_get_message',
    arguments: { messageId: 'message-123', format: 'metadata' },
  });
  assert.equal(result.isError, undefined);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.args.slice(0, 4), ['gmail', 'users', 'messages', 'get']);
  assert.deepEqual(JSON.parse(payload.args[5]), {
    userId: 'me',
    id: 'message-123',
    format: 'metadata',
  });
  const login = await client.callTool({ name: 'gmail_auth_login', arguments: {} });
  assert.equal(login.isError, undefined);
  const loginPayload = JSON.parse(login.content[0].text);
  assert.equal(loginPayload.ok, true);
  assert.equal(loginPayload.authorized, false);
  assert.equal(loginPayload.state, 'pending');
  assert.equal(loginPayload.already_running, false);
  assert.equal(loginPayload.url, 'https://accounts.google.com/o/oauth2/auth?fake=1');
  const duplicate = await client.callTool({ name: 'gmail_auth_login', arguments: {} });
  assert.equal(duplicate.isError, undefined);
  const duplicatePayload = JSON.parse(duplicate.content[0].text);
  assert.equal(duplicatePayload.already_running, true);
  assert.equal(duplicatePayload.url, loginPayload.url);
} finally {
  await client.close();
}

const authorizedClient = new Client({ name: 'agentbox-gmail-auth-test', version: '0.1.0' });
try {
  await authorizedClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [adapter],
    cwd: root,
    env: { ...process.env, AGENTBOX_GWS_RUN_JS: fakeGws, AGENTBOX_FAKE_GWS_AUTHORIZED: '1' },
    stderr: 'pipe',
  }));
  const result = await authorizedClient.callTool({ name: 'gmail_auth_login', arguments: {} });
  assert.equal(result.isError, undefined);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.authorized, true);
  assert.equal(payload.state, 'authorized');
} finally {
  await authorizedClient.close();
}

console.log('GWS Gmail MCP 只读适配器测试通过。');
