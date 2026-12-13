import type {
  LessonPackage, ResolvedWord, ResolvedSegment, ResolvedEvent, SectionDef,
  ImageSceneDef,
} from "@ailex/timeline-engine";
import { normalize } from "@ailex/timeline-normalizer";
import type {
  RawLessonInput, RawSection, RawEvent, DurationSpec, RawNvlScene, RawImageScene,
} from "./types.js";
import { resolveTrigger, type TriggerContext } from "./triggers.js";
import { resolveLayouts } from "@ailex/layout";

function validateRawEvent(ev: RawEvent): void {
  const needs_duration = ev.kind === "duration" || ev.kind === "transition";
  if (needs_duration && !ev.duration) {
    throw new Error(`event ${ev.id}: kind=${ev.kind} requires a duration spec`);
  }
  if (!needs_duration && ev.duration) {
    throw new Error(`event ${ev.id}: kind=${ev.kind} must not have duration`);
  }
}

function isImageScene(scene: any): scene is RawImageScene {
  return scene && scene.kind === "image_overlay";
}

function buildInitialState(section: RawSection): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};

  if (isImageScene(section.scene)) {
    for (const c of section.scene.components) {
      out[c.id] = { opacity: 0, outline: 0, label_opacity: 0, pointer_progress: 0 };
    }
    return out;
  }

  for (const obj of (section.scene as RawNvlScene).objects) {
    if (obj.id in out) {
      throw new Error(`section ${section.id}: duplicate object id '${obj.id}'`);
    }
    out[obj.id] = {
      visible: false,
      ...(obj.properties ?? {}),
      ...(obj.position ? { x: obj.position.x, y: obj.position.y } : {}),
    };
  }
  return out;
}

function resolveDuration(
  spec: DurationSpec,
  words: ReturnType<typeof normalize>["words"],
  segments: ReturnType<typeof normalize>["segments"],
  context: TriggerContext,
  fallback_s: number | undefined,
): number {
  if ("seconds" in spec) {
    if (spec.seconds < 0) {
      throw new Error(`duration seconds must be >= 0, got ${spec.seconds}`);
    }
    return spec.seconds;
  }
  const from = resolveTrigger(spec.from, words, segments, context, fallback_s);
  const to = resolveTrigger(spec.to, words, segments, context, fallback_s !== undefined ? fallback_s + 1.0 : undefined);
  const d = to - from;
  if (d < 0) {
    throw new Error(
      `duration span produced negative value (${d}s): from=${from}, to=${to}`,
    );
  }
  return d;
}

export function packLesson(input: RawLessonInput): LessonPackage {
  const all_words: ResolvedWord[] = [];
  const all_segments: ResolvedSegment[] = [];
  const all_events: ResolvedEvent[] = [];
  const sections: SectionDef[] = [];
  const chunks: Array<{
    chunk_index: number; start_s: number; duration_s: number; path: string;
  }> = [];

  let cumulative_offset = 0;

  for (const section of input.sections) {
    if (section.audio_duration_s <= 0) {
      throw new Error(`section ${section.id}: audio_duration_s must be > 0`);
    }

    const norm = normalize(section.stt_words, section.stt_segments, section.text);

    const is_image = isImageScene(section.scene);
    const laid_out_objects: any[] = is_image
      ? []
      : resolveLayouts((section.scene as RawNvlScene).objects);
    const resolved_section: RawSection = is_image
      ? section
      : {
          ...section,
          scene: { ...(section.scene as RawNvlScene), objects: laid_out_objects },
        };
    const initial_state = buildInitialState(resolved_section);

    const context: TriggerContext = {
      script: section.text,
      audio_duration_s: section.audio_duration_s,
    };

    const events_total = section.events.length;
    for (let ev_idx = 0; ev_idx < events_total; ev_idx++) {
      const rawEvent = section.events[ev_idx];
      validateRawEvent(rawEvent);
      if (!(rawEvent.target in initial_state)) {
        throw new Error(
          `event ${rawEvent.id}: target '${rawEvent.target}' not in section ${section.id}'s scene`,
        );
      }
      const idx_frac = events_total > 1 ? ev_idx / (events_total - 1) : 0.5;
      const fallback_s = section.audio_duration_s * (0.05 + idx_frac * 0.85);
      // Region events (region_*) MUST resolve exactly. No proportional fallback —
      // per design: "Never invent a visual event timestamp."
      const is_region = rawEvent.action.startsWith("region_");
      const strict_fallback = is_region ? undefined : fallback_s;
      const at_s_local = resolveTrigger(rawEvent.trigger, norm.words, norm.segments, context, strict_fallback);
      const duration_s_local = rawEvent.duration
        ? resolveDuration(rawEvent.duration, norm.words, norm.segments, context, strict_fallback)
        : null;

      all_events.push({
        id: rawEvent.id,
        kind: rawEvent.kind,
        action: rawEvent.action,
        target: rawEvent.target,
        at_s: round3(at_s_local + cumulative_offset),
        duration_s: duration_s_local === null ? null : round3(duration_s_local),
        payload: rawEvent.payload,
      });
    }

    for (const w of norm.words) {
      all_words.push({
        word: w.word,
        normalized: {
          start: round3(w.normalized.start + cumulative_offset),
          end: round3(w.normalized.end + cumulative_offset),
        },
        segment_index: w.segment_index,
      });
    }
    for (const s of norm.segments) {
      all_segments.push({
        start: round3(s.start + cumulative_offset),
        end: round3(s.end + cumulative_offset),
        text: s.text,
      });
    }

    const section_def: SectionDef = {
      id: section.id,
      start_s: round3(cumulative_offset),
      end_s: round3(cumulative_offset + section.audio_duration_s),
      initial_state,
      objects: laid_out_objects as any,
    };

    if (is_image) {
      const scene = section.scene as RawImageScene;
      section_def.scene = {
        kind: "image_overlay",
        asset_id: scene.asset_id,
        image_url: scene.image_url,
        viewBox: scene.viewBox,
        components: scene.components.map(c => ({
          id: c.id,
          name: c.name,
          bbox: c.bbox,
          geometries: c.geometries,
        })),
      };
    }

    sections.push(section_def);

    chunks.push({
      chunk_index: chunks.length,
      start_s: round3(cumulative_offset),
      duration_s: round3(section.audio_duration_s),
      path: section.audio_chunk_path,
    });

    cumulative_offset += section.audio_duration_s;
  }

  const total = round3(cumulative_offset);
  return {
    audio: { duration_s: total, chunks },
    words: all_words,
    segments: all_segments,
    events: sortEvents(all_events),
    sections,
    total_duration_s: total,
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function sortEvents(events: ResolvedEvent[]): ResolvedEvent[] {
  return [...events].sort((a, b) => a.at_s - b.at_s || a.id.localeCompare(b.id));
}

export function validatePackage(pkg: LessonPackage): string[] {
  const errors: string[] = [];

  if (pkg.sections.length === 0) {
    errors.push("sections: at least one section required");
    return errors;
  }

  if (pkg.sections[0].start_s !== 0) {
    errors.push(`sections[0].start_s must be 0, got ${pkg.sections[0].start_s}`);
  }
  for (let i = 1; i < pkg.sections.length; i++) {
    const prev = pkg.sections[i - 1];
    const cur = pkg.sections[i];
    if (Math.abs(cur.start_s - prev.end_s) > 0.001) {
      errors.push(
        `section ${cur.id} starts at ${cur.start_s}, previous ${prev.id} ends at ${prev.end_s}`,
      );
    }
  }
  const last = pkg.sections[pkg.sections.length - 1];
  if (Math.abs(last.end_s - pkg.total_duration_s) > 0.001) {
    errors.push(
      `total_duration_s ${pkg.total_duration_s} != last section end ${last.end_s}`,
    );
  }

  const chunk_sum = pkg.audio.chunks.reduce((acc, c) => acc + c.duration_s, 0);
  const rounded_sum = Math.round(chunk_sum * 1000) / 1000;
  const rounded_total = Math.round(pkg.audio.duration_s * 1000) / 1000;
  if (Math.abs(rounded_sum - rounded_total) > 0.01) {
    errors.push(`audio chunk durations sum to ${rounded_sum}, expected ${rounded_total}`);
  }

  for (const ev of pkg.events) {
    if (ev.at_s < 0 || ev.at_s > pkg.total_duration_s) {
      errors.push(`event ${ev.id}: at_s ${ev.at_s} out of [0, ${pkg.total_duration_s}]`);
      continue;
    }
    const section = pkg.sections.find(
      (s) => ev.at_s >= s.start_s && ev.at_s < s.end_s,
    ) ?? last;
    if (!(ev.target in section.initial_state)) {
      errors.push(
        `event ${ev.id}: target '${ev.target}' not in section ${section.id}'s initial_state`,
      );
    }
    if ((ev.kind === "duration" || ev.kind === "transition") && ev.duration_s === null) {
      errors.push(`event ${ev.id}: kind ${ev.kind} requires duration_s`);
    }
    if ((ev.kind === "state" || ev.kind === "instant") && ev.duration_s !== null) {
      errors.push(`event ${ev.id}: kind ${ev.kind} must not have duration_s`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Region event chaining validation
  // For each (target, property) pair, events must form a chain:
  //   first.from == initial_state
  //   each subsequent.from == previous.to
  //   no overlapping in-flight windows
  // ─────────────────────────────────────────────────────────────
  const by_chain = new Map<string, ResolvedEvent[]>();
  for (const ev of pkg.events) {
    if (!ev.action.startsWith("region_")) continue;
    const prop = (ev.payload as any)?.property as string | undefined;
    if (!prop) {
      errors.push(`event ${ev.id}: region_* action requires payload.property (e.g. "opacity")`);
      continue;
    }
    const key = `${ev.target}::${prop}`;
    if (!by_chain.has(key)) by_chain.set(key, []);
    by_chain.get(key)!.push(ev);
  }

  for (const [key, events] of by_chain) {
    events.sort((a, b) => a.at_s - b.at_s);
    const [target, prop] = key.split("::");

    // First event's from must match initial state
    const first = events[0];
    const first_section = pkg.sections.find(
      (s) => first.at_s >= s.start_s && first.at_s < s.end_s,
    ) ?? last;
    const init_val = first_section.initial_state[target]?.[prop];
    const init_num = typeof init_val === "number" ? init_val : 0;
    const first_from = (first.payload as any)?.from?.[prop];
    if (typeof first_from === "number" && Math.abs(first_from - init_num) > 0.001) {
      errors.push(
        `event ${first.id}: from.${prop}=${first_from} but initial_state.${target}.${prop}=${init_num}`,
      );
    }

    // Chaining + overlap
    for (let i = 1; i < events.length; i++) {
      const prev = events[i - 1];
      const cur = events[i];
      const prev_end = prev.at_s + (prev.duration_s ?? 0);
      if (cur.at_s < prev_end - 0.001) {
        errors.push(
          `event ${cur.id}: overlaps previous ${prev.id} on ${key} (cur.at_s=${cur.at_s} < prev.end=${prev_end})`,
        );
      }
      const prev_to = (prev.payload as any)?.to?.[prop];
      const cur_from = (cur.payload as any)?.from?.[prop];
      if (typeof prev_to === "number" && typeof cur_from === "number"
          && Math.abs(prev_to - cur_from) > 0.001) {
        errors.push(
          `event ${cur.id}: from.${prop}=${cur_from} != previous ${prev.id}.to=${prev_to} on ${key}`,
        );
      }
    }
  }

  for (let i = 0; i < pkg.words.length - 1; i++) {
    const w = pkg.words[i];
    const nw = pkg.words[i + 1];
    if (w.normalized.end > nw.normalized.start + 0.02) {
      errors.push(
        `word[${i}] '${w.word}' end ${w.normalized.end} overlaps next start ${nw.normalized.start}`,
      );
    }
  }

  return errors;
}
