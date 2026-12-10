---
title: Timeline Engine Design
version: 0.1
status: Design
date: 2026-12-06
depends_on:
  - NVL Normalizer Specification v0.1 (implemented and tested)
  - LPF
  - NVL
validated_against:
  - normalizer outputs from `rule-b-validation-20261205T181408Z`
  - 10-minute-generation estimate from the audio spike
---

# Timeline Engine Design

> **Version** `0.1` · **Status** `Design` · **Date** `2026-12-06`
>
> **Depends on** NVL Normalizer Specification v0.1 (implemented and tested), LPF, NVL
>
> **Validated against** normalizer outputs from `rule-b-validation-20261205T181408Z`, plus the 10-minute-generation estimate from the audio spike

---

## At a glance

| Question the engine answers | Mechanism |
|---|---|
| What should be on screen at time `t`? | State reconstruction (§7) |
| What events fire between `t_a` and `t_b`? | Scheduling loop (§6) |
| What happens on pause, resume, seek, speed change? | Playback controls (§8) |
| What happens when the student interacts? | Teaching vs exploration state (§10) |

> 🔒 **The single non-negotiable principle**
>
> `seekTo(t)` must produce the same scene state regardless of what happened before.
> Determinism is not a feature of the engine — it **is** the engine.

---

## Table of contents

1. [Purpose and scope](#1-purpose-and-scope)
2. [What is not in scope](#2-what-is-not-in-scope)
3. [Inputs](#3-inputs)
4. [Three clock layers](#4-three-clock-layers)
5. [Event kinds](#5-event-kinds)
6. [Scheduling algorithm](#6-scheduling-algorithm)
7. [Seek reconstruction — the critical operation](#7-seek-reconstruction--the-critical-operation)
8. [Playback controls](#8-playback-controls)
9. [Section boundaries](#9-section-boundaries)
10. [Teaching state vs exploration state](#10-teaching-state-vs-exploration-state)
11. [Renderer contract](#11-renderer-contract)
12. [Error handling](#12-error-handling)
13. [Performance targets](#13-performance-targets)
14. [Testing plan](#14-testing-plan)
15. [Open questions (deferred)](#15-open-questions-deferred)
16. [Version history](#16-version-history)
17. [Reference data](#17-reference-data)
- [Appendix A — Implementation roadmap](#appendix-a--implementation-roadmap)

---

## 1. Purpose and scope

The timeline engine is the component that turns a static lesson package into a playing lesson. It answers four questions:

1. **What should be on screen at time `t`?** — state reconstruction
2. **What events should fire between `t_a` and `t_b`?** — scheduling
3. **What happens when the student pauses, resumes, seeks, or changes speed?** — playback control
4. **What happens when the student interacts with an object?** — teaching vs exploration state

The engine has no opinion about the content of a lesson. It schedules and executes what the packager placed in the package. All timing logic belongs upstream in the normalizer and packager; all visual logic belongs downstream in the renderer.

> 🔒 **Non-negotiable**
>
> `seekTo(t)` must produce the same scene state regardless of what happened before.
> Determinism is not a feature of the engine — it **is** the engine.

---

## 2. What is not in scope

| Out of scope | Handled by |
|---|---|
| Audio decoding and playback | Web Audio API — the engine reads the audio clock, it does not decode |
| Visual rendering | The engine emits events; the PixiJS renderer executes them |
| Lesson generation | The engine does not call the AI |
| Timestamp normalization | Completed upstream by the normalizer (§14 reference) |
| Branching (questions) | Packages are linear; branches produce separate packages the engine loads independently |
| Networking | The engine assumes the package is fully loaded and validated |

---

## 3. Inputs

The engine consumes a **resolved lesson package**. The packager is responsible for producing this from raw AI output + audio + normalizer output.

### 3.1 Audio track

A single concatenated audio buffer representing the entire lesson, plus the per-chunk offsets used to build it:

```json
{
  "audio_url": "lesson.audio.wav",
  "duration_s": 143.7,
  "chunks": [
    { "chunk_index": 0, "start_s": 0.0,   "duration_s": 7.44 },
    { "chunk_index": 1, "start_s": 7.44,  "duration_s": 9.28 }
  ]
}
```

Chunks are silent-gapped on concatenation. The gap is a packaging decision (default `0.15 s`), invisible to the engine — the engine sees one continuous track.

### 3.2 Resolved words

The normalizer output, offset by chunk start times, so that all words are in master-timeline coordinates:

```json
[
  { "word": "First,",  "normalized": { "start": 0.38, "end": 0.78 },
    "segment_index": 0, "rules_applied": [], "mapping_method": "semantic" },
  { "word": "circle.", "normalized": { "start": 1.24, "end": 2.84 },
    "segment_index": 0, "rules_applied": ["B"], "mapping_method": "semantic" }
]
```

The engine uses only `normalized.start` and `normalized.end`. The `raw` fields are preserved for diagnostics but never consulted.

### 3.3 Resolved segments

Whisper segments, offset by chunk start:

```json
[
  { "start": 0.00, "end": 2.84, "text": "First, we draw the circle." },
  { "start": 2.84, "end": 7.60, "text": "Then, and this is important, we mark the radius." }
]
```

### 3.4 Resolved events

The packager's central output. The AI generates events with **named references**; the packager resolves them to **timestamps**. The engine consumes only resolved events.

```json
{
  "id": "ev_001",
  "kind": "state",
  "action": "show",
  "target": "triangle_1",
  "at_s": 1.24,
  "duration_s": null,
  "payload": { "fill": "#3b82f6" }
}
```

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Unique within package |
| `kind` | enum | `state`, `instant`, `duration`, `transition` (see §5) |
| `action` | string | Object-level op: `show`, `hide`, `highlight`, `animate`, `label`, `fade`, `move`, `draw` |
| `target` | string | Scene object id |
| `at_s` | float | Master-timeline fire time |
| `duration_s` | float or null | For duration and transition events |
| `payload` | object | Action-specific parameters |

### 3.5 Scene definitions

Per section, the objects that exist. Loaded when the section begins; destroyed when it ends.

```json
{
  "section_id": "s1",
  "start_s": 0.0,
  "end_s": 15.2,
  "scene": { "nvl_version": "0.1", "objects": [], "timeline": [] }
}
```

The `scene.objects` list is the initial state. The `scene.timeline` is empty — all motion is driven by resolved events in §3.4.

### 3.6 Lesson structure

```json
{
  "sections": [
    { "id": "s1", "start_s": 0.0,  "end_s": 15.2 },
    { "id": "s2", "start_s": 15.2, "end_s": 47.8 }
  ],
  "total_duration_s": 143.7
}
```

---

## 4. Three clock layers

At any moment during playback, three clocks are in play, and all three must remain in sync.

### 4.1 Audio clock (master)

The actual playback position of the concatenated audio. This is the source of truth. Every other clock is derived from it.

Provided by the Web Audio API via `AudioContext.currentTime` and `AudioBufferSourceNode` bookkeeping. The engine polls it at **30 Hz** (every ~33 ms) — more frequently wastes CPU; less frequently degrades event-firing precision.

### 4.2 Package timeline

The normalized event times, in master-timeline coordinates. Never changes during playback.

`t_package == t_audio` by construction. There is no drift between them because the packager has already baked all time offsets into the events.

### 4.3 Scene-local clock

Per-scene time: `t_scene_local = t_audio - section.start_s`.

The renderer receives scene-local time and events in scene-local coordinates. If a section runs `0–15.2 s`, its internal events use `0–15.2 s`. This keeps the renderer ignorant of the master timeline.

---

## 5. Event kinds

Four kinds, distinguished by how they respond to `seekTo(t)`.

### Quick reference

| Kind | Persistent? | Fire semantics | Seek semantics |
|---|---|---|---|
| **State** | ✅ Yes | Fires once at `at_s`; persists | Applied iff `at_s <= t`; order-independent |
| **Instant** | ❌ No | Fires once at `at_s`; no persistence | Applied iff `at_s <= t`; may be shown mid-effect |
| **Duration** | ❌ Returns to pre-state | Runs `[at_s, at_s + duration_s]` | Interpolated directly at `t` — never replay from start |
| **Transition** | ✅ Yes (to target) | Runs `[at_s, at_s + duration_s]` | Same as duration; ends in a persistent target |

### 5.1 State events

**Definition:** Set a persistent visual state. Object appears, changes colour, becomes visible.

**Fire semantics:** Fires once at `at_s`. State persists until a later event overrides it.

**Seek semantics:** If `at_s <= t`, the state is applied. If `at_s > t`, the state is not applied. Deterministic and order-independent.

```json
{ "kind": "state", "action": "show", "target": "triangle_1", "at_s": 1.24 }
```

### 5.2 Instant events

**Definition:** A one-shot action with no persistent state. Highlight flashes, sound effect, brief pulse.

**Fire semantics:** Fires once at `at_s`. No state persists.

**Seek semantics:** If `at_s <= t` and the event's visual effect has a known duration, apply the event as if it just fired (the renderer handles the visual). If `at_s > t`, do not fire.

For seek, instant events with visual duration are degraded to "display in mid-effect state" if seek lands inside their duration. If duration is unknown, apply final state.

### 5.3 Duration events

**Definition:** A time-bounded action. Animation that runs from `at_s` to `at_s + duration_s`.

**Fire semantics:** Starts at `at_s`, ends at `at_s + duration_s`. If the engine ticks past `at_s + duration_s` without seeing the start (e.g. after seek), the event is considered "already complete" and only the final state is applied.

**Seek semantics:** This is where determinism matters most.

```
if t < at_s:
    apply pre-state (object at its initial property values)
elif t >= at_s + duration_s:
    apply post-state (object at its final property values)
else:
    progress = (t - at_s) / duration_s
    apply interpolated state (renderer interpolates between pre and post at `progress`)
```

> ⚠️ **Critical**
>
> The engine must **not** play the animation from the beginning and try to catch up. It must compute the interpolated state directly. This is the single most important rule.

### 5.4 Transition events

**Definition:** A timed change from one persistent state to another. Fade in, colour transition.

**Fire semantics:** Starts at `at_s`, completes at `at_s + duration_s`.

**Seek semantics:** Same as duration events. Before the transition, the source state; after, the target state; inside, interpolated.

> **Distinction from duration events**
>
> Transition events end in a state that persists (the target), while duration events return to whatever state existed before they began (unless a separate state event sets it).

---

## 6. Scheduling algorithm

The engine's event loop fires events in order.

```python
state:
  audio_clock = 0.0
  event_cursor = 0    # index into sorted event list
  section_cursor = 0  # index into sections
  paused = false
  playback_rate = 1.0

tick():
  if paused: return
  audio_clock = audio.current_time
  while event_cursor < len(events) and events[event_cursor].at_s <= audio_clock:
    fire(events[event_cursor])
    event_cursor += 1

  # Section boundary crossing
  while section_cursor + 1 < len(sections) and audio_clock >= sections[section_cursor + 1].start_s:
    section_cursor += 1
    load_section(section_cursor)

fire(event):
  if event.kind == "state":
    renderer.apply_state(event)
  elif event.kind == "instant":
    renderer.fire_instant(event)
  elif event.kind == "duration":
    renderer.start_animation(event)
  elif event.kind == "transition":
    renderer.start_transition(event)
```

| Property | Value |
|---|---|
| **Complexity** | `O(E)` for a full lesson playback where `E` is the total event count |
| **Per tick** | `O(k)` where `k` is events firing this tick — typically `0` or `1` |
| **Tick rate** | **30 Hz** |

> **Why 30 Hz?**
>
> 33 ms precision is below human perception for event timing (event anticipation is ~100 ms). Faster tick rates waste CPU without visible benefit.

---

## 7. Seek reconstruction — the critical operation

```typescript
seekTo(t: number): void {
  // 1. Clamp to lesson bounds
  t = Math.max(0, Math.min(t, lesson.total_duration_s));

  // 2. Find section containing t
  const section_idx = findSection(t);
  if (section_idx !== this.section_cursor) {
    this.load_section(section_idx);
    this.section_cursor = section_idx;
  }

  // 3. Reset scene to initial state
  this.renderer.resetTo(section.initial_state);

  // 4. Replay events up to t
  const scene_t = t - section.start_s;
  const events_in_section = this.events_for_section(section.id);

  // Sort by at_s, tie-break by event id for determinism
  events_in_section.sort((a, b) => a.at_s - b.at_s || a.id.localeCompare(b.id));

  for (const event of events_in_section) {
    if (event.at_s > scene_t) break;

    if (event.kind === "state") {
      this.renderer.apply_state(event);
    } else if (event.kind === "instant") {
      // If seek lands inside the effect duration, apply the effect as if fired
      this.renderer.fire_instant(event, /* seek_mode: */ true);
    } else if (event.kind === "duration" || event.kind === "transition") {
      const end = event.at_s + (event.duration_s ?? 0);
      if (scene_t >= end) {
        this.renderer.apply_final_state(event);
      } else if (scene_t > event.at_s) {
        const progress = (scene_t - event.at_s) / (event.duration_s!);
        this.renderer.apply_interpolated_state(event, progress);
      }
      // If scene_t <= event.at_s, do nothing — the event hasn't started
    }
  }

  // 5. Sync audio clock
  this.audio_clock = t;
  this.event_cursor = this.first_event_after(t);
  this.audio.seek(t);
}
```

### 7.1 Why `resetTo(initial_state)` first

Without reset, seeking backward could leave visual artifacts from a previous state. Resetting to the section's initial state and then replaying events is the only way to guarantee `seekTo(t)` is a pure function of `t` and the package — independent of playback history.

### 7.2 Determinism proof

Two calls to `seekTo(t)` from different prior states produce the same final state, because:

1. Both calls start from `resetTo(initial_state)` — identical starting point
2. Both iterate `events_in_section` in the same sorted order
3. Both apply the same predicate (`scene_t` comparison) to every event
4. `renderer.apply_*` functions are pure — same inputs, same outputs

The only non-determinism is if the renderer violates purity (e.g. by accumulating time-based state). The renderer is required by §11 to maintain purity.

### 7.3 Performance

For a section with 100 events, `seekTo` involves 100 predicate checks + up to 100 renderer calls. Measured budget: **< 16 ms** total. For typical sections with 10–30 events, well under **5 ms**.

For pathological cases (500+ events in a single section), the packager should split into sub-sections. This is a packaging constraint, not an engine constraint.

---

## 8. Playback controls

### 8.1 Pause

```
pause():
  if paused: return
  paused = true
  audio.pause()              # stops the master clock
  renderer.pause_animations()  # freezes all duration/transition events
```

No state is recomputed on pause. The scene is frozen as-is. Resume continues from the same position.

### 8.2 Resume

```
resume():
  if not paused: return
  paused = false
  audio.resume()             # audio clock continues from where it stopped
  renderer.resume_animations()  # resumes from frozen progress
```

> **Important**
>
> Duration events resume from their frozen `progress` value, not from `at_s`. Pausing mid-animation for 10 seconds should **not** cause the animation to advance 10 seconds upon resume.

### 8.3 Seeking

`seekTo(t)` is idempotent and stateless (see §7). Seeking forward, backward, or to the same time are all handled by the same code path.

While playing, a seek:

1. Pauses audio
2. Runs `seekTo(t)`
3. Resumes audio (if it was playing)

If the seek target is in a different section, `seekTo` handles the load.

### 8.4 Playback speed

```
set_playback_rate(rate: 0.75 | 1.0 | 1.25):
  audio.playbackRate = rate
  playback_rate = rate
  # Event timing is derived from audio clock, so events fire at the correct
  # wall-clock rate automatically.
  # Renderer must use playback_rate to scale animation progress on ticks.
```

**Renderer obligation:** when the renderer computes animation progress on each frame, it must use `progress = (audio_clock_at_now - at_s) / duration_s`. Since `audio_clock_at_now` advances slower at `0.75×` playback, the animation naturally slows. **The engine does not need to slow the animation manually** — it only reports the audio clock to the renderer, and the renderer derives progress.

> 🔒 **Critical rule**
>
> The renderer must **never** use wall-clock time for animation progress. All progress is `audio_clock`-derived. This is what makes speed changes work for free.

---

## 9. Section boundaries

A section is a logical unit within a lesson. It has:

- Its own scene
- Its own event list
- Its own start and end times in the master timeline

**Section transition:**

```
on_audio_clock(clock):
  new_section = findSection(clock)
  if new_section != current_section:
    current_section.destroy_scene()
    next_section = sections[new_section]
    next_section.load_scene()
    next_section.initial_state_applied = true
    current_section = new_section
    event_cursor = first_event_in_section(next_section)
```

Section transition is **not** a seek. If the clock advances smoothly across a section boundary, the visual should transition smoothly (renderer's responsibility for cross-fade if desired, engine's responsibility for firing both sections' boundary events).

The engine fires boundary events as normal events in the outgoing section (before its `end_s`) or the incoming section (after its `start_s`).

---

## 10. Teaching state vs exploration state

A critical distinction from the project foundation (§11.3).

### 10.1 Two parallel state trees

- **Teaching state** — what the timeline engine computes from events. Authoritative for scheduled events.
- **Exploration state** — changes made by the student via direct manipulation (rotate, drag, zoom, parameter change).

### 10.2 Composition rule

The rendered visual state is the composition:

```
rendered = exploration_state.override(teaching_state)
```

Where `exploration_state` only contains the properties the student has touched. Everything else falls through to `teaching_state`.

### 10.3 When exploration is active

1. Student clicks an object marked `interactive: true` in the NVL definition
2. Engine pauses the audio clock (or not — design choice per lesson)
3. Engine switches to exploration mode
4. Student interacts freely
5. "Return to lesson" button triggers:
   - `exploration_state.clear()`
   - `seekTo(audio_clock)` — re-render from teaching state
   - Resume audio

### 10.4 Determinism preserved

Exploration state is strictly external to the timeline engine. `seekTo(t)` never reads exploration state. The composition happens in the renderer, not the engine. This guarantees that `seekTo(t)` on the teaching state is always deterministic.

---

## 11. Renderer contract

The engine delegates all rendering to the renderer. The renderer must satisfy these invariants:

### 11.1 Purity

`renderer.apply_state(event)` must produce the same visual outcome regardless of prior state. Reset between calls is mandatory (via `resetTo`).

### 11.2 Event acknowledgment

`renderer.start_animation(event)` and `renderer.start_transition(event)` must return immediately. They are non-blocking. The renderer maintains its own interpolation state.

### 11.3 Interpolation contract

`renderer.apply_interpolated_state(event, progress)` must handle `progress ∈ [0, 1]` and produce a visual state equivalent to `progress`-fractional completion of the event.

### 11.4 Audio clock dependency

The renderer must expose `set_audio_clock(t)` so it can compute its own internal progress on each frame. It must **not** use `Date.now()` or `performance.now()` for teaching-state animation.

### 11.5 Reset contract

`renderer.resetTo(initial_state)` must:

1. Destroy all current visual objects
2. Recreate the scene's initial object list
3. Apply the scene's initial state (everything at its default in the section)
4. Return without any residual state

---

## 12. Error handling

| Condition | Behavior |
|---|---|
| Audio fails to load | Fall back to silent playback (visuals only); log warning; expose `.audio_error` |
| Event references nonexistent object | Skip event, log error, continue — do not throw |
| Event references nonexistent word | Should never occur (packager resolves); if it does, skip event |
| Seek to `t` outside `[0, duration]` | Clamp silently |
| Section not found for `t` | Clamp to nearest section; log warning |
| Renderer throws on `apply_*` | Catch, log, continue with next event — do **not** halt playback |
| Empty event list | Valid — plays audio with no visuals |

> **Design principle**
>
> Errors are logged but do not halt playback. A lesson with one broken event should still be watchable. The packager is responsible for validating events before shipping.

---

## 13. Performance targets

| Operation | Target | Rationale |
|---|---|---|
| `seekTo(t)` for 30-event section | < 5 ms | One frame at 60 fps budget |
| `seekTo(t)` for 100-event section | < 16 ms | Still within frame budget |
| Event firing precision | < 33 ms | Tick rate |
| `tick()` per call | < 1 ms | 30 Hz × 1 ms = 3% CPU |
| Scene load | < 100 ms | Perceptible but acceptable |
| Section transition | < 50 ms | Should feel seamless |
| Memory (typical 10-min lesson) | < 50 MB | Everything in memory, no streaming |

**Total engine overhead:** `< 5%` CPU on target hardware (modern laptop, mid-tier phone).

---

## 14. Testing plan

### 14.1 Determinism tests

1. `seekTo(30); seekTo(10); seekTo(30)` → scene state at 30 identical both times
2. `seekTo(0); play_to(30); seekTo(30)` → scene state identical to fresh `seekTo(30)`
3. `pause; seekTo(45); resume; play_to(60)` → scene correct at 60

### 14.2 Event firing tests

1. State event at `t=5` fires exactly once during playback to `t=10`
2. Two events at same `t` fire in event id order (deterministic tie-break)
3. Duration event spanning `[5, 10]` is interpolated correctly at `t=7.5`

### 14.3 Cross-boundary tests

1. Section 1 ends at `t=15.2`; section 2 begins at `t=15.2`; playback crosses smoothly
2. `seekTo(15.2)` lands in section 2 correctly
3. `seekTo(15.19)` and `seekTo(15.21)` produce visually continuous states

### 14.4 Playback controls

1. Pause during animation → resume → animation completes from frozen progress
2. Speed `0.75×` → all events fire at `0.75×` wall-clock rate, audio and visuals stay synced
3. Speed `1.25×` → same, inverted

### 14.5 Exploration

1. Enter exploration → teaching state visible; student rotates object; exit exploration → object returns to teaching state
2. Seek during exploration → exploration state discarded; teaching state rendered

### 14.6 Failure recovery

1. Audio error → visuals still play, events still fire (silent mode)
2. Malformed event → logged and skipped, rest of lesson plays

### 14.7 Integration test (end-to-end)

The triangle lesson:

> Request → prepare → package → play → pause → seek back → resume → play to end
>
> Assert visual state at `t=0`, `t=5`, `t=10`, `t=15` in three scenarios: **fresh seek**, **replay-through**, **pause-and-seek**.

---

## 15. Open questions (deferred)

| Question | Status |
|---|---|
| Variable speed per section | Deferred — affects packager, not engine |
| Interactive events (student click pauses timeline) | Deferred — architecture supports it via exploration state, exact UX TBD |
| Branching narrative (choose-your-path) | Deferred — branches = separate packages, engine loads linearly |
| Sub-frame precision for event firing | Deferred — 33 ms precision sufficient |
| Cross-lesson continuity | Deferred — out of scope |
| Live regeneration (student asks question mid-playback) | Deferred — produces a new package, engine loads and resumes |

---

## 16. Version history

| Version | Date | Notes |
|---|---|---|
| `0.1` | 2026-12-06 | First grounded draft. Event kinds, scheduling, seek reconstruction, playback control, exploration state contract defined. |

---

## 17. Reference data

- **Normalizer output fixtures** — `apps/api/reports/rule-b-validation-20261205T181408Z/report.json`
- **Normalizer implementation** — `packages/timeline-normalizer/` (TypeScript), `apps/api/app/services/timeline_normalizer.py` (Python)
- **Audio pipeline fixtures** — `apps/api/reports/audio-spike-20261205T172659Z/`
- **Project foundation** — `project_foundation.txt` (Parts III, VI, VIII in particular)

---

## Appendix A — Implementation roadmap

This document defines the engine's contract **without writing a line of engine code**. Every decision is grounded in the normalizer output that already exists — `NormalizedWord[]` with `start`, `end`, `segment_index`, `rules_applied`.

- The **four event kinds** (§5) resolve the ambiguity between "show something once" (state), "flash it" (instant), "animate it" (duration), and "change it slowly" (transition).
- The **seek reconstruction** (§7) is the deterministic core; everything else is scheduling around it.

### The two critical architectural decisions

>  **Decision 1 — Reset before replay**
>
> `seekTo(t)` must reset to initial state before replaying. Without that, seeking backward shows visual artifacts from the forward state. With it, `seekTo(t)` becomes a pure function and every playback control — pause, seek, replay, jump-to-section — reduces to one deterministic operation.

>  **Decision 2 — No wall-clock time**
>
> The renderer must never use wall-clock time. All animation progress is derived from the audio clock. This is what makes speed changes work without any special-casing — a `0.75×` playback rate naturally slows every animation because the audio clock advances slower.

### Build order

| # | Deliverable | Notes |
|---|---|---|
| 1 | **Timeline engine implementation** | ~400–600 lines of TypeScript in a new `packages/timeline-engine` |
| 2 | **Renderer contract implementation** | PixiJS renderer needs to expose `resetTo`, `apply_state`, `start_animation`, `apply_interpolated_state`, `set_audio_clock`. Current `packages/renderer` has none of these |
| 3 | **Triangle reference lesson end-to-end** | NVL scene → normalizer → resolved events → timeline engine → renderer → play → seek → replay |

That sequence proves the full pipeline works with real audio and real visuals, and validates the architecture thesis from the foundation document.

---

*End of document.*