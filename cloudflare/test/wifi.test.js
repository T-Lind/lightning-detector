import test from 'node:test';
import assert from 'node:assert/strict';
import { sealWifi, wifiEnabled } from '../src/wifi.js';

const secret = 'a'.repeat(64), device = 'test-station', id = 'ce2d72d8-4088-4567-b861-5d851ecacaa3';
const enc = new TextEncoder();

test('Wi-Fi command round trips in the device wire format and is bound to the station and command', async () => {
  const ssid = '  Atelier été  ', password = '  test password  ';
  const cipher = await sealWifi(secret, device, id, ssid, password);
  assert.match(cipher, /^[0-9a-f]+$/);
  assert.notEqual(await sealWifi(secret, device, id, ssid, password), cipher);
  const bytes = Buffer.from(cipher, 'hex');
  const key = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256',
    enc.encode('lightning-wifi-v1:' + secret)), 'AES-GCM', false, ['decrypt']);
  const decrypt = (name, command, data = bytes.subarray(12)) => crypto.subtle.decrypt({ name: 'AES-GCM',
    iv: bytes.subarray(0, 12), additionalData: enc.encode(`${name}:${command}`) }, key, data);
  const clear = Buffer.from(await decrypt(device, id));
  assert.equal(clear[0], Buffer.byteLength(ssid));
  assert.equal(clear.subarray(1, 1 + clear[0]).toString(), ssid);
  assert.equal(clear.subarray(1 + clear[0]).toString(), password);
  await assert.rejects(decrypt('other-device', id));
  await assert.rejects(decrypt(device, id.replace('ce2d', 'fe2d')));
  const tampered = Buffer.from(bytes.subarray(12)); tampered[0] ^= 1;
  await assert.rejects(decrypt(device, id, tampered));
});

test('Wi-Fi validation enforces SSID byte length, excludes controls and accepts the longest supported fields', async () => {
  for (const [ssid, password] of [['', 'abcdefgh'], ['a\n', 'abcdefgh'], ['\ud800', 'abcdefgh'],
    ['é'.repeat(17), 'abcdefgh'], ['name', 'short'], ['name', 'abcdefgh\n'], ['name', 'a'.repeat(64)], ['name', 1234]]) {
    assert.equal(await sealWifi(secret, device, id, ssid, password), null);
  }
  const sealed = await sealWifi(secret, device, id, 'é'.repeat(16), 'a'.repeat(63));
  assert.equal(sealed.length, 2 * (12 + 1 + 32 + 63 + 16));
});

test('remote Wi-Fi only needs the dashboard token and the distinct device signing secret', () => {
  for (const token of [undefined, 'short', secret]) {
    assert.equal(wifiEnabled({ DEVICE_SECRET: secret, READ_TOKEN: token }), false);
  }
  const env = { DEVICE_SECRET: secret, READ_TOKEN: 'b'.repeat(64) };
  assert.equal(wifiEnabled(env), true);
  assert.equal(wifiEnabled({ ...env, DEVICE_SECRET: 'short' }), false);
});
