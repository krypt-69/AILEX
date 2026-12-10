export function slugify(topic: string): string {
  let t = topic.toLowerCase().trim();
  t = t.replace(
    /^(please\s+)?(explain|teach me about|teach me|teach|show me|show|tell me about|tell me|help me understand|introduce|describe|walk me through|what is|what are|whats|what's|how does|how do|how is|how)\s+/i,
    "",
  );
  t = t.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return t || "lesson";
}
