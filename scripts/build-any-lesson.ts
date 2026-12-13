import { existsSync, readFileSync } from "node:fs";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");

import { generateImageLessonForTopic } from "@ailex/lesson-pipeline";

function loadEnv(p: string): void {
  if (!existsSync(p)) return;
  for (const l of readFileSync(p, "utf-8").split("\n")) {
    const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

async function main() {
  loadEnv("/opt/ailex/apps/api/.env");
  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) throw new Error("GROQ_API_KEY missing");

  const topic = process.argv[2];
  if (!topic || topic.length < 3) {
    console.error('usage: tsx build-any-lesson.ts "teach me about money"');
    process.exit(1);
  }

  console.log(`=== Build ANY-topic lesson: "${topic}" ===\n`);

  const result = await generateImageLessonForTopic(topic, {
    api_key: KEY,
    output_dir: "/opt/ailex/apps/web/public",
    voice: "autumn",
    on_progress: (ev) => {
      const prefix = `[${ev.stage.padEnd(12)}]`;
      console.log(`${prefix} ${ev.message}`);
    },
  });

  console.log();
  if (!result.ok) {
    console.error(`✗ FAILED at stage "${result.stage}": ${result.reason}`);
    console.error(`\nThe image pipeline could not build a lesson.`);
    console.error(`The web route at /api/generate would fall back to a text lesson.`);
    process.exit(2);
  }

  console.log(`✓ "${result.title}" ready — ${result.duration_s.toFixed(1)}s`);
  console.log(`→ http://localhost:3000/lesson/${result.slug}`);
}

main().catch(e => { console.error(e); process.exit(1); });
