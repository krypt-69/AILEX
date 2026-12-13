# POC Turn 2 — Vision Mapping vs Ground Truth

Model chain: qwen/qwen3.8-27b → llama-4-scout → llama-4-maverick

| Heart | LV | RV | LA | RA | Correct | Pass |
|---|---|---|---|---|---|---|
| Heart_circulation_diagram | ✗ | ✗ | ✗ | ✗ | 0/4 | FAIL |
| Heart_numlabels | ✗ | ✗ | ✓ | ✗ | 1/4 | FAIL |
| Heart_vsd | — | — | — | — | — | VISION FAILED |

## Gate: 2 of 3 hearts fully correct → 0/3 pass → **FAIL**
