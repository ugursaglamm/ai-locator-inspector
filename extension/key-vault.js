// Password-based encryption for the API keys (Web Crypto only, no dependencies).
// PBKDF2-SHA-256 (600,000 iterations) derives an AES-256-GCM key from the
// user's password; only the resulting ciphertext is ever stored.
(function (global) {
  'use strict';

  const PBKDF2_ITERATIONS = 600000;
  const subtle = global.crypto.subtle;

  function toB64(bytes) {
    let out = '';
    bytes.forEach(b => { out += String.fromCharCode(b); });
    return btoa(out);
  }

  function fromB64(text) {
    return Uint8Array.from(atob(text), c => c.charCodeAt(0));
  }

  async function deriveVaultKey(password, salt) {
    const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  // Returns a JSON-serialisable vault: { v, salt, iv, data } (all base64).
  async function encryptKeys(keys, password) {
    const salt = global.crypto.getRandomValues(new Uint8Array(16));
    const iv = global.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveVaultKey(password, salt);
    const data = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(keys)));
    return { v: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(new Uint8Array(data)) };
  }

  // Throws "Wrong password." if the password does not match (GCM authentication fails).
  async function decryptKeys(vault, password) {
    const key = await deriveVaultKey(password, fromB64(vault.salt));
    try {
      const plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(vault.iv) }, key, fromB64(vault.data));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch (e) {
      throw new Error('Wrong password.');
    }
  }

  const api = { PBKDF2_ITERATIONS, encryptKeys, decryptKeys };
  global.KeyVault = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
