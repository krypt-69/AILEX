import { validateImageLessonDraft } from "../src/imageLesson/validate.js";
import type { ManifestComponent } from "../src/imageLesson/types.js";

let pass = 0, fail = 0;
const failures: string[] = [];
function test(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (e) { fail++; failures.push(name); console.log(`✗ ${name}\n  ${(e as Error).message}`); }
}
function assert(c: boolean, m: string): void { if (!c) throw new Error(m); }
function eq<T>(a: T, b: T, m: string): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

const COMPS: ManifestComponent[] = [
  { id: "right_atrium", name: "Right Atrium" },
  { id: "right_ventricle", name: "Right Ventricle" },
  { id: "left_atrium", name: "Left Atrium" },
  { id: "left_ventricle", name: "Left Ventricle" },
];

function validLesson() {
  return {
    title: "Heart Blood Flow",
    description: "How blood moves through the four chambers of the heart.",
    objectives: ["Understand chamber order", "Know what each chamber does"],
    sections: [
      {
        text: "Blood returns from your body into the right atrium, which holds it briefly before passing it on.",
        focus_component: "right_atrium",
        trigger_phrase: "right atrium",
      },
      {
        text: "The right ventricle pumps this blood to the lungs, where it picks up fresh oxygen.",
        focus_component: "right_ventricle",
        trigger_phrase: "right ventricle",
      },
      {
        text: "Oxygenated blood returns to the left atrium, ready to be sent back out to your body.",
        focus_component: "left_atrium",
        trigger_phrase: "left atrium",
      },
      {
        text: "The left ventricle has thick muscle because it must pump blood everywhere, not just the lungs.",
        focus_component: "left_ventricle",
        trigger_phrase: "left ventricle",
      },
    ],
  };
}

console.log("=== image-lesson validator tests ===\n");

test("valid lesson passes with no errors", () => {
  eq(validateImageLessonDraft(validLesson(), COMPS), [], "no errors");
});

test("label-only section rejected (\"Here is the right atrium\")", () => {
  const bad = validLesson();
  bad.sections[0].text = "Here is the right atrium.";
  bad.sections[0].trigger_phrase = "right atrium";
  const errs = validateImageLessonDraft(bad, COMPS);
  assert(errs.some(e => e.includes("too short") || e.includes("label-style")), `expected quality error, got: ${errs.join("; ")}`);
});

test("section with no verb and no connector rejected", () => {
  const bad = validLesson();
  bad.sections[0].text = "The right atrium. It is one of the four chambers of the heart.";
  bad.sections[0].trigger_phrase = "right atrium";
  // This one has "is" but not a functional verb. "is" isn't in the whitelist.
  const errs = validateImageLessonDraft(bad, COMPS);
  // Should fail either via verb-check or via length. Either is acceptable.
  assert(errs.length > 0, `expected validation error, got none`);
});

test("trigger_phrase not in text → rejected", () => {
  const bad = validLesson();
  bad.sections[0].trigger_phrase = "right ventricle";  // not in text
  const errs = validateImageLessonDraft(bad, COMPS);
  assert(errs.some(e => e.includes("not a substring")), `expected substring error, got: ${errs.join("; ")}`);
});

test("unknown component id → rejected", () => {
  const bad = validLesson();
  bad.sections[0].focus_component = "left_kidney";
  const errs = validateImageLessonDraft(bad, COMPS);
  assert(errs.some(e => e.includes("not in components")), `expected unknown component error`);
});

test("too few sections (<3) → rejected", () => {
  const bad = validLesson();
  bad.sections = bad.sections.slice(0, 2);
  const errs = validateImageLessonDraft(bad, COMPS);
  assert(errs.some(e => e.includes("3-5 required")), `expected section count error`);
});

test("too many sections (>5) → rejected", () => {
  const bad = validLesson();
  bad.sections = [...bad.sections, ...bad.sections, ...bad.sections];
  const errs = validateImageLessonDraft(bad, COMPS);
  assert(errs.some(e => e.includes("3-5 required")), `expected section count error`);
});

test("missing title → rejected", () => {
  const bad: any = validLesson();
  delete bad.title;
  const errs = validateImageLessonDraft(bad, COMPS);
  assert(errs.some(e => e.includes("title")), `expected title error`);
});

test("trigger phrase case-insensitive match in text", () => {
  const ok = validLesson();
  ok.sections[0].text = "Blood returns to the Right Atrium from the body, before passing onward.";
  ok.sections[0].trigger_phrase = "right atrium";  // lowercase
  const errs = validateImageLessonDraft(ok, COMPS);
  eq(errs, [], "case-insensitive match should pass");
});

test("valid lesson with 3 sections (minimum) passes", () => {
  const ok = validLesson();
  ok.sections = ok.sections.slice(0, 3);
  const errs = validateImageLessonDraft(ok, COMPS);
  eq(errs, [], "3 sections is minimum, should pass");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) { failures.forEach(f => console.log(`  - ${f}`)); process.exit(1); }
console.log("ALL PASS");
