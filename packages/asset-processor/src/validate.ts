export interface ChamberPrediction {
  left_ventricle: number | null;
  right_ventricle: number | null;
  left_atrium: number | null;
  right_atrium: number | null;
}

export interface GroundTruth {
  structures: {
    left_ventricle:  { badge_numbers: number[] };
    right_ventricle: { badge_numbers: number[] };
    left_atrium:     { badge_numbers: number[] };
    right_atrium:    { badge_numbers: number[] };
  };
}

export interface PerStructure {
  structure: string;
  predicted: number | null;
  expected: number[];
  correct: boolean;
  note: string;
}

export interface ComparisonReport {
  per_structure: PerStructure[];
  correct_count: number;
  total: number;
  pass: boolean;
}

const STRUCTS = ["left_ventricle", "right_ventricle", "left_atrium", "right_atrium"] as const;

export function compare(
  prediction: ChamberPrediction,
  truth: GroundTruth,
): ComparisonReport {
  const per: PerStructure[] = [];
  let correct = 0;

  for (const s of STRUCTS) {
    const pred = prediction[s];
    const expected = truth.structures[s].badge_numbers;

    if (expected.length === 0 && pred === null) {
      per.push({ structure: s, predicted: null, expected, correct: true,
                 note: "skipped (no truth label, model returned null)" });
      correct++;
      continue;
    }
    if (expected.length === 0) {
      per.push({ structure: s, predicted: pred, expected, correct: false,
                 note: "model guessed a badge but no truth provided" });
      continue;
    }
    if (pred === null) {
      per.push({ structure: s, predicted: null, expected, correct: false,
                 note: "model returned null" });
      continue;
    }
    const ok = expected.includes(pred);
    per.push({
      structure: s, predicted: pred, expected, correct: ok,
      note: ok ? "match" : `model said ${pred}, truth is ${expected.join("/")}`,
    });
    if (ok) correct++;
  }

  return {
    per_structure: per,
    correct_count: correct,
    total: 4,
    pass: correct >= 4,
  };
}
