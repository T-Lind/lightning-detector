#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <mbedtls/gcm.h>
#include <mbedtls/platform_util.h>
#include <mbedtls/sha256.h>

namespace wifi_profile {
constexpr size_t ID_LEN = 36;
struct Profile { char ssid[33], password[64]; };
struct Command { char id[ID_LEN + 1]; Profile profile; };

inline uint8_t nibble(char c) {
  return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : 255;
}

inline bool decode(Command &out, const char* id, const char* sealed, const char* deviceId, const char* secret) {
  constexpr size_t ivLen = 12, tagLen = 16, maxPlain = 1 + 32 + 63;
  uint8_t bytes[ivLen + maxPlain + tagLen];
  if (!id || strlen(id) != ID_LEN || !sealed) return false;
  for (size_t i = 0; i < ID_LEN; ++i) {
    bool dash = i == 8 || i == 13 || i == 18 || i == 23;
    if (dash ? id[i] != '-' : nibble(id[i]) > 15) return false;
  }
  size_t len = strlen(sealed);
  if (len % 2 || len / 2 < ivLen + 1 + 1 + 8 + tagLen || len / 2 > sizeof(bytes)) return false;
  for (size_t i = 0; i < len / 2; ++i) {
    uint8_t hi = nibble(sealed[2 * i]), lo = nibble(sealed[2 * i + 1]);
    if (hi > 15 || lo > 15) return false;
    bytes[i] = (hi << 4) | lo;
  }

  char keyInput[96], aad[128];
  int keyLen = snprintf(keyInput, sizeof(keyInput), "lightning-wifi-v1:%s", secret);
  int aadLen = snprintf(aad, sizeof(aad), "%s:%s", deviceId, id);
  uint8_t key[32], plain[maxPlain];
  size_t plainLen = len / 2 - ivLen - tagLen;
  mbedtls_gcm_context gcm;
  mbedtls_gcm_init(&gcm);
  bool ok = keyLen > 0 && static_cast<size_t>(keyLen) < sizeof(keyInput) &&
    aadLen > 0 && static_cast<size_t>(aadLen) < sizeof(aad) &&
    mbedtls_sha256_ret(reinterpret_cast<const uint8_t*>(keyInput), keyLen, key, 0) == 0 &&
    mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 256) == 0 &&
    mbedtls_gcm_auth_decrypt(&gcm, plainLen, bytes, ivLen, reinterpret_cast<const uint8_t*>(aad), aadLen,
                            bytes + ivLen + plainLen, tagLen, bytes + ivLen, plain) == 0;
  mbedtls_gcm_free(&gcm);
  mbedtls_platform_zeroize(key, sizeof(key));
  mbedtls_platform_zeroize(keyInput, sizeof(keyInput));
  if (ok) {
    size_t ssidLen = plain[0];
    ok = ssidLen > 0 && ssidLen <= 32 && plainLen >= 1 + ssidLen + 8 && plainLen <= 1 + ssidLen + 63 &&
      !memchr(plain + 1, 0, plainLen - 1);
    if (ok) {
      out = {};
      memcpy(out.id, id, ID_LEN);
      memcpy(out.profile.ssid, plain + 1, ssidLen);
      memcpy(out.profile.password, plain + 1 + ssidLen, plainLen - 1 - ssidLen);
    }
  }
  mbedtls_platform_zeroize(plain, sizeof(plain));
  return ok;
}
}
