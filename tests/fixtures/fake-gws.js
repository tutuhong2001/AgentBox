#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'auth' && args[1] === 'status') {
  const authorized = process.env.AGENTBOX_FAKE_GWS_AUTHORIZED === '1';
  process.stdout.write(JSON.stringify({
    auth_method: authorized ? 'oauth' : 'none',
    storage: authorized ? 'encrypted' : 'none',
    encrypted_credentials_exists: authorized,
    plain_credentials_exists: false,
  }));
} else if (args[0] === 'auth' && args[1] === 'login') {
  process.stderr.write('Presenting auth url to user: https://accounts.google.com/o/oauth2/auth?fake=1\n');
  const waitMs = Number(process.env.AGENTBOX_FAKE_GWS_LOGIN_WAIT_MS || 1500);
  setTimeout(() => process.exit(0), waitMs);
} else {
  process.stdout.write(JSON.stringify({ ok: true, args }));
}
