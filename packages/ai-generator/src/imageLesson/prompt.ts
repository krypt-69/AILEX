export interface PromptContext {
  topic: string;
  components: Array<{ id: string; name: string }>;
  visual_context?: string;
  mode?: "with_components" | "image_only";
}

export function buildPrompt(ctx: PromptContext): string {
  if (ctx.mode === "image_only") {
    return `You are teaching: "${ctx.topic}"

A diagram will be displayed to the student while you narrate. It shows: ${ctx.visual_context ?? "a diagram related to the topic"}.

You CANNOT highlight specific regions — the diagram is displayed as a single image. Your narration must teach through WORDS while the student looks at the diagram.

YOUR JOB:
Write a teaching script that will play over this diagram. Since you cannot point at regions, your narration must TELL the student where to look and WHAT to see.

GOOD narration for image_only mode:
- "This diagram shows how prices are set. Notice the red curve — that represents demand. When it crosses the blue supply curve, you see the equilibrium price."
- "Look at the two axes: the horizontal shows quantity, the vertical shows price. The curves show how each responds."
- "Here's the key insight: as you move along the demand curve from left to right, price falls as quantity rises."

BAD narration:
- "The red curve is here." (too vague, doesn't teach)
- "There is a diagram." (doesn't help)
- "Supply and demand." (just labels)

HARD RULES:
1. Each section is 60-160 characters. Speakable aloud.
2. Each section should reference SOMETHING visible in the diagram OR build on the previous section.
3. Do NOT mention "components" or "regions" — you're not pointing at things, you're teaching.
4. 3-5 sections total.
5. Plain English. No markdown. No lists inside narration.
6. Every "trigger_phrase" MUST be a substring of that section's "text".

Return ONLY this JSON object:

{
  "title": "short title, 2-6 words",
  "description": "one sentence describing what the student will learn",
  "objectives": ["2-4 bullet points of what the student will understand"],
  "sections": [
    {
      "text": "60-160 char narration",
      "focus_component": null,
      "trigger_phrase": "exact substring of text"
    }
  ]
}`;
  }

  const componentList = ctx.components
    .map(c => `  - "${c.id}" (${c.name})`)
    .join("\n");

  return `You are a TEACHER preparing an interactive visual lesson.

The student asked: "${ctx.topic}"

${ctx.visual_context && ctx.visual_context.toLowerCase() !== ctx.topic.toLowerCase() ? `IMPORTANT: The chosen diagram shows "${ctx.visual_context}", not "${ctx.topic}" directly. This is deliberate — "${ctx.visual_context}" is a concept that HELPS explain "${ctx.topic}". Your narration must:
1. Teach the student about "${ctx.topic}" — not just describe the diagram.
2. Use the diagram's components (curves, points, arrows, regions) as the visual evidence for your explanation.
3. Explicitly connect "${ctx.visual_context}" to "${ctx.topic}" in the opening or a middle section.
Example: if teaching "money" using a "supply and demand" diagram, don't just explain supply and demand — explain that money's value depends on supply and demand.` : ""}

You have been given a diagram with these components (identified by their id and display name):

${componentList}

YOUR JOB:
Write a teaching script that explains HOW the subject works and WHY it matters. Each section of your script will be paired with ONE visual component that becomes highlighted while that section is being narrated.

YOU ARE TEACHING, NOT LABELING.
Bad narration: "The right atrium is here." — this is a label, useless.
Good narration: "Blood returns from your body into the right atrium, which holds it briefly before passing it on." — this teaches function and purpose.
Bad narration: "The left ventricle is a large chamber." — this is a description, not a lesson.
Good narration: "The left ventricle has the thickest muscle because it must pump blood to your entire body, not just your lungs." — this teaches why.

HARD RULES:
1. Every section MUST explain what the focused component does, or how it connects to the previous/next one. No label-only sections.
2. Every section's "trigger_phrase" MUST be a substring of that section's "text" (verbatim, character-for-character, same capitalization not required).
3. Every "focus_component" MUST be one of the component ids listed above.
4. Do not mention components that aren't in the list.
5. Do not focus on the same component in two consecutive sections unless you genuinely need two sentences about it.
6. Narration text per section: 60-160 characters. Long enough to teach one idea, short enough to stay focused.
7. 3-5 sections total.
8. Use plain, spoken language a person could say out loud. No markdown. No parenthetical citations. No lists inside narration.


TRIGGER PHRASE GUIDANCE (hard requirement — the pipeline matches these exactly):
- Length: 2 to 3 words MAXIMUM.
- Prefer the component's exact name from the list above.
- Do NOT include possessives ('s), adjectives (thick, large, thin), or descriptive clauses.
- The trigger must appear VERBATIM (ignoring case) as a substring of the section text.
- Bad:  "left ventricle's thick muscle"       (5 tokens, 1 possessive)
- Good: "left ventricle"                      (2 tokens, matches the component name)
- Bad:  "the oxygen-rich blood in the left atrium"  (7 tokens)
- Good: "left atrium"                         (2 tokens)
- Bad:  "ventricles"                          (plural, off-spec)
- Good: "ventricle"                           (singular, matches component name)

TEACHING SHAPE:
- First section: introduce what the whole system does (function of the diagram as a whole).
- Middle sections: one component each, explaining function and connection to next.
- Last section: what the student should now understand about the whole system.

Return ONLY this JSON object, no prose, no markdown fences:

{
  "title": "short title, 2-6 words",
  "description": "one sentence describing what the student will learn",
  "objectives": ["2-4 bullet points of what the student will understand"],
  "sections": [
    {
      "text": "60-160 char narration that teaches function, not labels",
      "focus_component": "component_id_from_list",
      "trigger_phrase": "exact substring of text"
    }
  ]
}`;
}

export const REPAIR_PROMPT = (errors: string) =>
  `Your previous output had these validation errors:\n\n${errors}\n\nReturn the FULL corrected JSON object, fixing ONLY those issues. No prose, no markdown.`;
