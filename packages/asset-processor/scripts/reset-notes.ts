import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const GT = "/opt/ailex/scripts/poc/heart/ground-truth";
const HEARTS = ["Heart_circulation_diagram", "Heart_numlabels", "Heart_vsd"];

async function main() {
  for (const h of HEARTS) {
    const p = join(GT, `${h}.json`);
    const j = JSON.parse(await readFile(p, "utf-8"));
    j.notes = "AUTO-GUESSED by quadrant heuristic. User pressed Enter on all prompts — no human verification occurred.";
    j.verified_by = "auto";
    await writeFile(p, JSON.stringify(j, null, 2) + "\n");
    console.log(`  reset: ${h}`);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
