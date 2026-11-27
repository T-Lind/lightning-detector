#pragma once
#include <stdint.h>

namespace upload_policy {
inline int64_t dueAt(int64_t retryAt, int64_t routineAt, bool lightning, bool retryingLightning) {
  if (lightning) return retryingLightning ? retryAt : 0;
  return retryAt > routineAt ? retryAt : routineAt;
}

inline uint32_t retryDelay(uint32_t first, uint32_t cap, uint8_t failures) {
  while (failures > 1 && first < cap) {
    first = first > cap / 2 ? cap : first * 2;
    --failures;
  }
  return first;
}

// Send the freshest strikes first, then fill the request from oldest queued records.
// The queue itself stays in capture order, even across a failed or partial ACK.
template <typename IsLightning>
uint16_t selectBatch(uint16_t count, uint16_t limit, uint16_t* indices, bool* selected, IsLightning isLightning) {
  uint16_t n = 0;
  for (uint16_t i = count; i > 0 && n < limit; --i) {
    if (isLightning(i - 1)) { indices[n++] = i - 1; selected[i - 1] = true; }
  }
  for (uint16_t i = 0; i < count && n < limit; ++i) {
    if (!selected[i]) { indices[n++] = i; selected[i] = true; }
  }
  return n;
}
}
