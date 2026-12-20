const test = require('node:test');
const assert = require('node:assert/strict');
const KeyVault = require('../extension/key-vault.js');

const KEYS = { GEMINI_API_KEY: 'fake-gemini-key-123', CLAUDE_API_KEY: 'fake-claude-key-987' };

test('encrypt/decrypt round trip with the right password', async () => {
  const vault = await KeyVault.encryptKeys(KEYS, 'correct horse battery');
  assert.deepEqual(await KeyVault.decryptKeys(vault, 'correct horse battery'), KEYS);
});

test('the stored vault never contains the keys in clear text', async () => {
  const vault = await KeyVault.encryptKeys(KEYS, 'correct horse battery');
  const stored = JSON.stringify(vault);
  for (const secret of Object.values(KEYS)) assert.ok(!stored.includes(secret));
  assert.deepEqual(Object.keys(vault).sort(), ['data', 'iv', 'salt', 'v']);
});

test('a wrong password is rejected', async () => {
  const vault = await KeyVault.encryptKeys(KEYS, 'correct horse battery');
  await assert.rejects(KeyVault.decryptKeys(vault, 'wrong password'), /Wrong password/);
});

test('salt and IV are random for every encryption', async () => {
  const a = await KeyVault.encryptKeys(KEYS, 'same password');
  const b = await KeyVault.encryptKeys(KEYS, 'same password');
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.data, b.data);
});

test('tampered ciphertext is rejected', async () => {
  const vault = await KeyVault.encryptKeys(KEYS, 'pw-12345678');
  const bytes = Buffer.from(vault.data, 'base64');
  bytes[0] ^= 0xff;
  await assert.rejects(KeyVault.decryptKeys({ ...vault, data: bytes.toString('base64') }, 'pw-12345678'), /Wrong password/);
});

test('uses a strong PBKDF2 iteration count', () => {
  assert.ok(KeyVault.PBKDF2_ITERATIONS >= 600000);
});
