import type {
  LessonPackage, ResolvedWord, ResolvedSegment, ResolvedEvent, SectionDef,
} from "@ailex/timeline-engine";
import { normalize } from "@ailex/timeline-normalizer";
import type {
  RawLessonInput, RawSection, RawEvent, DurationSpec,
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

function buildInitialState(
  section: RawSection,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const obj of section.scene.objects) {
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
): number {
  if ("seconds" in spec) {
    if (spec.seconds < 0) {
      throw new Error(`duration seconds must be >= 0, got ${spec.seconds}`);
    }
    return spec.seconds;
  }
  const from = resolveTrigger(spec.from, words, segments, context);
  const to = resolveTrigger(spec.to, words, segments, context);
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

    // Resolve any semantic layouts before building the initial state.
    // Objects with layout hints get computed positions; objects without
    // them keep their explicit position (or default center).
    const laid_out_objects = resolveLayouts(section.scene.objects);
    const resolved_section = {
      ...section,
      scene: { ...section.scene, objects: laid_out_objects },
    };
    const initial_state = buildInitialState(resolved_section);

    const context: TriggerContext = {
      script: section.text,
      audio_duration_s: section.audio_duration_s,
    };

    for (const rawEvent of section.events) {
      validateRawEvent(rawEvent);
      if (!(rawEvent.target in initial_state)) {
        throw new Error(
          `event ${rawEvent.id}: target '${rawEvent.target}' not in section ${section.id}'s scene`,
        );
      }
      const at_s_local = resolveTrigger(rawEvent.trigger, norm.words, norm.segments, context);
      const duration_s_local = rawEvent.duration
        ? resolveDuration(rawEvent.duration, norm.words, norm.segments, context)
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

    sections.push({
      id: section.id,
      start_s: round3(cumulative_offset),
      end_s: round3(cumulative_offset + section.audio_duration_s),
      initial_state,
      objects: laid_out_objects as any,
    });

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

  // Chunk durations are each rounded to 3 decimals; their float sum may be
  // off by ~1e-3 from the cumulative total. Use 10ms tolerance (well below
  // any audible gap) and round both sides before comparing to avoid the
  // classic 0.0010000000000000009 floating-point artifact.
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
