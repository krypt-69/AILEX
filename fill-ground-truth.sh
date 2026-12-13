#!/bin/bash
set -e
POC="scripts/poc/heart"
GT="$POC/ground-truth"
HEARTS=("Heart_circulation_diagram" "Heart_numlabels" "Heart_vsd")

for heart in "${HEARTS[@]}"; do
  echo "════════════════════════════════════════════════════════════"
  echo "  $heart"
  echo "════════════════════════════════════════════════════════════"
  echo "  Opening annotated image..."
  xdg-open "$POC/annotated/${heart}-annotated.svg" 2>/dev/null &
  sleep 1
  echo
  echo "  Look at the ANNOTATED image. Find the 4 colored shapes."
  echo "  Type the BLACK badge number on each (just digits; comma if multiple)."
  echo "  Press Enter to keep the auto-guessed value."
  echo
  read -p "    LEFT ventricle  (biggest, BOTTOM-RIGHT):  " LV
  read -p "    RIGHT ventricle (big,    BOTTOM-LEFT):   " RV
  read -p "    LEFT atrium     (smaller, TOP-RIGHT):    " LA
  read -p "    RIGHT atrium    (smaller, TOP-LEFT):     " RA

  LV="$LV" RV="$RV" LA="$LA" RA="$RA" HEART="$heart" GT_DIR="$GT" node -e '
    const fs = require("fs");
    const path = process.env.GT_DIR + "/" + process.env.HEART + ".json";
    const j = JSON.parse(fs.readFileSync(path, "utf8"));
    const set = (k, v) => {
      if (v && v.trim()) {
        const nums = v.trim().split(/[,\s]+/).map(s => Number(s.trim())).filter(n => !isNaN(n));
        if (nums.length > 0) j.structures[k].badge_numbers = nums;
      }
    };
    set("left_ventricle", process.env.LV);
    set("right_ventricle", process.env.RV);
    set("left_atrium", process.env.LA);
    set("right_atrium", process.env.RA);
    j.verified_by = "human";
    j.notes = "human-verified";
    fs.writeFileSync(path, JSON.stringify(j, null, 2) + "\n");
    console.log("  → saved");
  '
  echo
done

echo "════════════════════════════════════════════════════════════"
echo "  All 3 written. Copying to clipboard:"
cat "$GT"/*.json | xclip -selection clipboard
xclip -selection clipboard -o
