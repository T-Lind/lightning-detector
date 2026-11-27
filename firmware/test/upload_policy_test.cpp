#include "upload_policy.h"
#include <assert.h>

int main() {
  using namespace upload_policy;
  assert(dueAt(0, 123, true, false) == 0);       // A successful routine upload doesn't delay a strike.
  assert(dueAt(1000, 123, true, false) == 0);    // A routine failure doesn't delay the first strike attempt.
  assert(dueAt(140, 123, true, true) == 140);    // A failed strike attempt protects the battery during outages.
  assert(dueAt(140, 123, false, false) == 140);
  assert(dueAt(15, 123, false, false) == 123);
  const uint32_t delays[]{15, 30, 60, 120, 240, 480, 900, 900};
  for (uint8_t i = 0; i < 8; ++i) assert(retryDelay(15, 900, i + 1) == delays[i]);

  uint16_t indices[4]{};
  bool selected[7]{};
  const auto lightning = [](uint16_t i) { return i == 2 || i == 4 || i == 6; };
  auto n = selectBatch(7, 4, indices, selected, lightning);
  assert(n == 4 && indices[0] == 6 && indices[1] == 4 && indices[2] == 2 && indices[3] == 0);
  assert(selected[0] && !selected[1] && selected[2] && !selected[3] && selected[4] && !selected[5] && selected[6]);
  bool capped[7]{};
  n = selectBatch(7, 2, indices, capped, lightning);
  assert(n == 2 && indices[0] == 6 && indices[1] == 4 && !capped[2]);
  bool quiet[7]{};
  n = selectBatch(2, 4, indices, quiet, [](uint16_t) { return false; });
  assert(n == 2 && indices[0] == 0 && indices[1] == 1);
}
