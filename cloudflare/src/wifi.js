const enc = new TextEncoder();
const ttl = 24 * 3600;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function wifiEnabled(env) {
  return env.READ_TOKEN?.length >= 32 && env.READ_TOKEN !== env.DEVICE_SECRET && env.DEVICE_SECRET?.length === 64;
}

export function validWifiId(id) { return typeof id === 'string' && id.length === 36 && uuid.test(id); }

export async function sealWifi(secret, deviceId, id, ssid, password) {
  const name = typeof ssid === 'string' ? enc.encode(ssid) : new Uint8Array();
  if (!name.length || name.length > 32 || /[\u0000-\u001f\u007f]/.test(ssid) ||
      new TextDecoder('utf-8', { ignoreBOM: true }).decode(name) !== ssid ||
      typeof password !== 'string' || password.length < 8 || password.length > 63 || /[^ -~]/.test(password)) return null;
  const plain = new Uint8Array(1 + name.length + password.length);
  plain[0] = name.length;
  plain.set(name, 1);
  plain.set(enc.encode(password), 1 + name.length);
  const key = await crypto.subtle.importKey('raw',
    await crypto.subtle.digest('SHA-256', enc.encode(`lightning-wifi-v1:${secret}`)), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${deviceId}:${id}`) }, key, plain);
  return hex(iv) + hex(new Uint8Array(sealed));
}

export async function queueWifi(env, body, now) {
  const id = crypto.randomUUID();
  const sealed = await sealWifi(env.DEVICE_SECRET, env.DEVICE_ID, id, body?.ssid, body?.password);
  if (!sealed) return { error: 'Use a 1–32 byte network name and an 8–63 character WPA2 Personal password.', status: 400 };
  const { meta } = await env.DB.prepare(`INSERT INTO wifi_change (device_id,id,sealed,state,expires_at)
    VALUES (?,?,?,'pending',?) ON CONFLICT(device_id) DO UPDATE SET
    id=excluded.id,sealed=excluded.sealed,state='pending',expires_at=excluded.expires_at,verified_at=NULL
    WHERE wifi_change.state<>'pending' OR wifi_change.expires_at<=?`)
    .bind(env.DEVICE_ID, id, sealed, now + ttl, now).run();
  if (!meta.changes) return { error: 'A Wi-Fi change is already waiting for the device.', status: 409 };
  return { id, state: 'pending', expires_at: now + ttl, can_cancel: true };
}

export async function wifiStatus(env, now) {
  const row = await env.DB.prepare('SELECT id,state,expires_at,verified_at FROM wifi_change WHERE device_id=?').bind(env.DEVICE_ID).first();
  if (!row) return null;
  const { id, expires_at, verified_at } = row;
  const state = row.state === 'pending' && expires_at <= now ? 'expired' : row.state;
  return { id, state, expires_at, can_cancel: state === 'pending' && verified_at === null };
}

export async function cancelWifi(env, id, now) {
  // Mutually exclusive with the device probe. Canceling can't roll back a
  // configuration the device has already been cleared to save, or a newer one.
  const { meta } = await env.DB.prepare(`DELETE FROM wifi_change
    WHERE device_id=? AND id=? AND state='pending' AND verified_at IS NULL AND expires_at>?`)
    .bind(env.DEVICE_ID, id, now).run();
  return !!meta.changes;
}

export async function checkWifi(env, id, now) {
  const { meta } = await env.DB.prepare(`UPDATE wifi_change SET verified_at=?
    WHERE device_id=? AND id=? AND state='pending' AND expires_at>?`).bind(now, env.DEVICE_ID, id, now).run();
  return !!meta.changes;
}

export async function wifiForDevice(env, result, now) {
  // Only the device that authenticated the signed batch may close its command.
  // A trial verified before expiry may be reported afterwards. A replaced command can't be changed.
  if (result) await env.DB.prepare(`UPDATE wifi_change SET state=?,sealed=NULL
    WHERE device_id=? AND id=? AND state IN ('pending','expired') AND (?='failed' OR verified_at IS NOT NULL)`)
    .bind(result.state, env.DEVICE_ID, result.id, result.state).run();
  return await env.DB.prepare(`SELECT id,sealed FROM wifi_change
    WHERE device_id=? AND state='pending' AND expires_at>?`).bind(env.DEVICE_ID, now).first();
}

export async function expireWifi(env, now) {
  await env.DB.prepare(`UPDATE wifi_change SET state='expired',sealed=NULL
    WHERE state='pending' AND expires_at<=?`).bind(now).run();
}
