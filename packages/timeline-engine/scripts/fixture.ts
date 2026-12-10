import type { LessonPackage } from "../src/types.js";

export function buildFixture(): LessonPackage {
  return {
    audio: {
      duration_s: 10,
      chunks: [
        { chunk_index: 0, start_s: 0, duration_s: 4.5 },
        { chunk_index: 1, start_s: 4.5, duration_s: 5.5 },
      ],
    },
    words: [],
    segments: [],
    sections: [
      {
        id: "s1", start_s: 0, end_s: 5,
        initial_state: {
          t1: { visible: false, fill: "#3b82f6", opacity: 0 },
          label1: { visible: false, text: "" },
        },
      },
      {
        id: "s2", start_s: 5, end_s: 10,
        initial_state: {
          t1: { visible: true, fill: "#3b82f6", opacity: 1 },
        },
      },
    ],
    events: [
      { id: "ev_001", kind: "state",      action: "show", target: "t1",     at_s: 1.0, duration_s: null, payload: { visible: true } },
      { id: "ev_002", kind: "duration",   action: "draw", target: "t1",     at_s: 1.5, duration_s: 2.0,  payload: {} },
      { id: "ev_003", kind: "state",      action: "show", target: "label1", at_s: 2.0, duration_s: null, payload: { visible: true, text: "Triangle" } },
      { id: "ev_004", kind: "state",      action: "fill", target: "t1",     at_s: 6.0, duration_s: null, payload: { fill: "#ff0000" } },
      { id: "ev_005", kind: "instant",    action: "hl",   target: "t1",     at_s: 6.0, duration_s: null, payload: { duration: 0.5 } },
      { id: "ev_006", kind: "transition", action: "fade", target: "t1",     at_s: 8.0, duration_s: 1.5,  payload: { opacity: 0 } },
    ],
    total_duration_s: 10,
  };
}
