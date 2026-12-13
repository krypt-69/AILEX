# POC Color Test — position-based anatomical identification

Each heart: 4 regions tinted 4 distinct colors. Qwen asked which color is which chamber.
Expected: RED=left_ventricle (BR), BLUE=right_ventricle (BL), YELLOW=left_atrium (TR), GREEN=right_atrium (TL).

| Heart | LV | RV | LA | RA | Score | Pass |
|---|---|---|---|---|---|---|
| Heart_circulation_diagram | ✓ | ✓ | ✓ | ✓ | 4/4 | PASS |
| Heart_numlabels | ✗ | ✓ | ✓ | ✗ | 2/4 | FAIL |
| Heart_vsd | ✓ | ✓ | ✗ | ✗ | 2/4 | FAIL |

## Gate: 1/3 hearts fully correct → **FAIL**
