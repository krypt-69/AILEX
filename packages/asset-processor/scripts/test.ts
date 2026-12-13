import { sanitizeSvg } from "../src/sanitize.js";
import { extractCandidates } from "../src/extract.js";

let pass = 0, fail = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (e) { fail++; failures.push(name); console.log(`✗ ${name}\n  ${(e as Error).message}`); }
}
function assert(cond: boolean, msg: string): void { if (!cond) throw new Error(msg); }
function eq<T>(a: T, b: T, msg: string): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
function close(a: number, b: number, msg: string, tol = 0.5): void {
  if (Math.abs(a - b) > tol) throw new Error(`${msg}: expected ~${b}, got ${a}`);
}

console.log("=== asset-processor tests ===\n");

const SIMPLE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <path id="a" d="M 10 10 L 30 10 L 30 30 Z" fill="red"/>
  <path id="b" d="M 50 50 L 70 50 L 70 70 Z" fill="blue"/>
</svg>`;

const TRANSFORMED = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <g transform="translate(50, 0)">
    <path id="inner" d="M 0 0 L 20 0 L 20 20 Z" fill="red"/>
  </g>
</svg>`;

const NESTED = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <g transform="scale(2)"><g transform="scale(3)"><path id="p" d="M 1 1 L 4 1 L 4 4 Z" fill="red"/></g></g>
</svg>`;

const WITH_CLIP = `<svg xmlns="http://www.w3.org/2000/svg">
  <defs><clipPath id="c"><circle cx="50" cy="50" r="30"/></clipPath></defs>
  <path d="M 0 0 L 100 0 L 100 100 Z" clip-path="url(#c)" fill="red"/>
</svg>`;

const WITH_USE = `<svg xmlns="http://www.w3.org/2000/svg"><use href="#x"/></svg>`;

test("sanitize accepts plain SVG", () => {
  const r = sanitizeSvg(SIMPLE);
  assert(r.ok, "should pass");
});

test("sanitize rejects <clipPath>", () => {
  const r = sanitizeSvg(WITH_CLIP);
  assert(!r.ok, "should reject");
  assert(r.reason!.includes("clippath") || r.reason!.includes("clipPath"), "reason mentions clipPath");
});

test("sanitize rejects <use>", () => {
  const r = sanitizeSvg(WITH_USE);
  assert(!r.ok, "should reject");
  assert(r.reason!.includes("use"), "reason mentions use");
});

test("extracts 2 paths from simple SVG", () => {
  const s = sanitizeSvg(SIMPLE);
  const r = extractCandidates(s.sanitized!);
  assert(r.ok, "extract ok");
  eq(r.candidates.length, 2, "candidate count");
  eq(r.candidates[0].id, "a", "first id");
  eq(r.candidates[1].id, "b", "second id");
});

test("bbox computed from path coordinates", () => {
  const s = sanitizeSvg(SIMPLE);
  const r = extractCandidates(s.sanitized!);
  close(r.candidates[0].bbox[0], 10, "minX");
  close(r.candidates[0].bbox[1], 10, "minY");
  close(r.candidates[0].bbox[2], 30, "maxX");
  close(r.candidates[0].bbox[3], 30, "maxY");
});

test("translate transform applied to path", () => {
  const s = sanitizeSvg(TRANSFORMED);
  const r = extractCandidates(s.sanitized!);
  close(r.candidates[0].bbox[0], 50, "minX after translate(50,0)");
  close(r.candidates[0].bbox[2], 70, "maxX after translate(50,0)");
});

test("nested transforms compose (2×3 = 6× scale)", () => {
  const s = sanitizeSvg(NESTED);
  const r = extractCandidates(s.sanitized!);
  // original 1..4 → scaled 6..24
  close(r.candidates[0].bbox[0], 6, "minX after nested scale");
  close(r.candidates[0].bbox[2], 24, "maxX after nested scale");
});

test("viewBox parsed", () => {
  const s = sanitizeSvg(SIMPLE);
  const r = extractCandidates(s.sanitized!);
  eq(r.viewBox, [0, 0, 100, 100], "viewBox");
});

test("text count detected", () => {
  const s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <text x="10" y="10">A</text><text x="20" y="20">B</text>
    <path id="p" d="M 10 10 L 30 10 L 30 30 Z" fill="red"/>
  </svg>`;
  const san = sanitizeSvg(s);
  const r = extractCandidates(san.sanitized!);
  eq(r.textCount, 2, "text count");
});

test("tiny decorative elements filtered", () => {
  const s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <path id="tiny" d="M 10 10 L 11 10 L 11 11 Z" fill="red"/>
    <path id="big" d="M 20 20 L 60 20 L 60 60 Z" fill="red"/>
  </svg>`;
  const san = sanitizeSvg(s);
  const r = extractCandidates(san.sanitized!);
  eq(r.candidates.length, 1, "only big kept");
  eq(r.candidates[0].id, "big", "big id");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) { failures.forEach(f => console.log(`  - ${f}`)); process.exit(1); }
console.log("ALL PASS");
