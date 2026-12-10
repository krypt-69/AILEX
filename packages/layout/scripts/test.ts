import { resolveLayouts } from "../src/layouts.js";

let pass = 0, fail = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (e) { fail++; failures.push(name); console.log(`✗ ${name}\n  ${(e as Error).message}`); }
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function assertClose(a: number, b: number, msg: string, tol = 1): void {
  if (Math.abs(a - b) > tol) throw new Error(`${msg}: expected ~${b}, got ${a}`);
}

console.log("=== Ailex Layout Tests ===\n");

test("row: three items centered horizontally on same y", () => {
  const objs = resolveLayouts([
    { id: "a", type: "rectangle", geometry: { width: 100, height: 80 }, layout: { kind: "row", group: "g1", order: 0 } },
    { id: "b", type: "rectangle", geometry: { width: 100, height: 80 }, layout: { kind: "row", group: "g1", order: 1 } },
    { id: "c", type: "rectangle", geometry: { width: 100, height: 80 }, layout: { kind: "row", group: "g1", order: 2 } },
  ]);
  assertClose(objs[0].position.y, 300, "item a y");
  assertClose(objs[1].position.y, 300, "item b y");
  assertClose(objs[2].position.y, 300, "item c y");
  assert(objs[0].position.x < objs[1].position.x, "a.x < b.x");
  assert(objs[1].position.x < objs[2].position.x, "b.x < c.x");
  const midX = (objs[0].position.x + objs[2].position.x) / 2;
  assertClose(midX, 450, "group centered at 450");
});

test("column: three items centered vertically on same x", () => {
  const objs = resolveLayouts([
    { id: "a", type: "rectangle", geometry: { width: 100, height: 80 }, layout: { kind: "column", group: "g1", order: 0 } },
    { id: "b", type: "rectangle", geometry: { width: 100, height: 80 }, layout: { kind: "column", group: "g1", order: 1 } },
    { id: "c", type: "rectangle", geometry: { width: 100, height: 80 }, layout: { kind: "column", group: "g1", order: 2 } },
  ]);
  for (const o of objs) assertClose(o.position.x, 450, `${o.id}.x`);
  assert(objs[0].position.y < objs[1].position.y, "a.y < b.y");
});

test("grid 2x2: items placed in correct quadrants", () => {
  const objs = resolveLayouts([
    { id: "a", type: "icon", geometry: { name: "key" }, layout: { kind: "grid", group: "g", order: 0, columns: 2 } },
    { id: "b", type: "icon", geometry: { name: "lock" }, layout: { kind: "grid", group: "g", order: 1, columns: 2 } },
    { id: "c", type: "icon", geometry: { name: "shield" }, layout: { kind: "grid", group: "g", order: 2, columns: 2 } },
    { id: "d", type: "icon", geometry: { name: "atom" }, layout: { kind: "grid", group: "g", order: 3, columns: 2 } },
  ]);
  assert(objs[0].position.x < objs[1].position.x, "a.x < b.x");
  assert(objs[2].position.x < objs[3].position.x, "c.x < d.x");
  assert(objs[0].position.y < objs[2].position.y, "a.y < c.y");
});

test("circle: items placed roughly equidistant from center", () => {
  const objs = resolveLayouts([
    { id: "a", type: "emoji", geometry: { char: "🌧" }, layout: { kind: "circle", group: "g", order: 0 } },
    { id: "b", type: "emoji", geometry: { char: "☀" }, layout: { kind: "circle", group: "g", order: 1 } },
    { id: "c", type: "emoji", geometry: { char: "🌱" }, layout: { kind: "circle", group: "g", order: 2 } },
  ]);
  for (const o of objs) {
    const dx = o.position.x - 450;
    const dy = o.position.y - 300;
    const r = Math.sqrt(dx * dx + dy * dy);
    assert(r > 100, `${o.id} radius > 100, got ${r.toFixed(1)}`);
    assert(r < 400, `${o.id} radius < 400, got ${r.toFixed(1)}`);
  }
});

test("explicit position overrides layout", () => {
  const objs = resolveLayouts([
    { id: "a", type: "rectangle", geometry: { width: 100, height: 80 }, position: { x: 200, y: 200 }, layout: { kind: "row", group: "g", order: 0 } },
    { id: "b", type: "rectangle", geometry: { width: 100, height: 80 }, layout: { kind: "row", group: "g", order: 1 } },
  ]);
  assertClose(objs[0].position.x, 200, "a uses explicit position");
  assertClose(objs[0].position.y, 200, "a uses explicit y");
});

test("loose objects get default center position", () => {
  const objs = resolveLayouts([
    { id: "a", type: "label", geometry: { text: "no layout" } },
  ]);
  assertClose(objs[0].position.x, 450, "loose x");
  assertClose(objs[0].position.y, 300, "loose y");
});

test("object with own position but no layout: preserved", () => {
  const objs = resolveLayouts([
    { id: "a", type: "icon", geometry: { name: "key" }, position: { x: 100, y: 100 } },
  ]);
  assertClose(objs[0].position.x, 100, "kept x");
  assertClose(objs[0].position.y, 100, "kept y");
});

test("custom center respected", () => {
  const objs = resolveLayouts([
    { id: "a", type: "icon", geometry: { name: "key" }, layout: { kind: "row", group: "g", order: 0, center: { x: 200, y: 200 } } },
    { id: "b", type: "icon", geometry: { name: "lock" }, layout: { kind: "row", group: "g", order: 1, center: { x: 200, y: 200 } } },
  ]);
  const midX = (objs[0].position.x + objs[1].position.x) / 2;
  assertClose(midX, 200, "custom center");
});

test("multiple groups resolved independently", () => {
  const objs = resolveLayouts([
    { id: "a1", type: "icon", geometry: { name: "key" }, layout: { kind: "row", group: "top", order: 0, center: { x: 450, y: 150 } } },
    { id: "a2", type: "icon", geometry: { name: "lock" }, layout: { kind: "row", group: "top", order: 1, center: { x: 450, y: 150 } } },
    { id: "b1", type: "emoji", geometry: { char: "🔥" }, layout: { kind: "row", group: "bottom", order: 0, center: { x: 450, y: 450 } } },
    { id: "b2", type: "emoji", geometry: { char: "💧" }, layout: { kind: "row", group: "bottom", order: 1, center: { x: 450, y: 450 } } },
  ]);
  assertClose(objs[0].position.y, 150, "a1 y");
  assertClose(objs[2].position.y, 450, "b1 y");
});

test("determinism: same input → same output", () => {
  const input = [
    { id: "a", type: "icon", geometry: { name: "key" }, layout: { kind: "grid" as const, group: "g", order: 0, columns: 2 } },
    { id: "b", type: "icon", geometry: { name: "lock" }, layout: { kind: "grid" as const, group: "g", order: 1, columns: 2 } },
  ];
  const a = JSON.stringify(resolveLayouts(input));
  const b = JSON.stringify(resolveLayouts(input));
  assert(a === b, "identical output");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) { for (const f of failures) console.log(`  - ${f}`); process.exit(1); }
console.log("\nALL PASS");
