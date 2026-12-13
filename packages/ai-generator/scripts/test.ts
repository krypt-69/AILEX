import { validatePlan } from "../src/schema.js";

let pass = 0, fail = 0;
function test(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (e) { fail++; console.log(`✗ ${name}\n  ${(e as Error).message}`); }
}
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

console.log("=== ai-generator schema tests ===\n");

function basePlan(trigger_word: string) {
  return {
    title: "Test lesson",
    description: "Test",
    objectives: ["x"],
    sections: [{
      narration: "A triangle has three sides.",
      objects: [
        { id: "t1", type: "triangle", geometry: { side: 200 }, position: { x: 400, y: 300 } },
      ],
      events: [
        { id: "e1", kind: "state", action: "show", target: "t1",
          trigger: { word: trigger_word, occurrence: 1, anchor: "start" },
          payload: { visible: true } },
      ],
    }],
  };
}

test("trigger word in narration passes", () => {
  const errors = validatePlan(basePlan("triangle"));
  assert(errors.length === 0, `expected no errors, got: ${errors.join("; ")}`);
});

test("trigger word NOT in narration fails with helpful message", () => {
  const errors = validatePlan(basePlan("only"));
  assert(errors.length > 0, "expected errors");
  assert(errors.some((e) => e.includes("not appear in narration")),
    `expected 'not appear in narration' message, got: ${errors.join("; ")}`);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log("\nALL PASS");
