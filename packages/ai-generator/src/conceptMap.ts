/**
 * Deterministic concept → icon mapping used to post-process AI output.
 * Fixes the common failure where the AI uses a generic rectangle for a
 * named concept (e.g. water → rectangle) even though an icon exists.
 */
export const CONCEPT_TO_ICON: Record<string, string> = {
  // Water / weather
  water: "droplet", liquid: "droplet", drop: "droplet", droplet: "droplet",
  rain: "cloud", rainfall: "cloud",
  cloud: "cloud", clouds: "cloud", sky: "cloud",
  sun: "sun", sunlight: "sun", heat: "sun", solar: "sun", energy: "zap",
  wind: "wind", air: "wind", breeze: "wind", evaporation: "wind",
  condensation: "cloud", precipitation: "droplet",

  // Security
  key: "key", keys: "key", password: "key", credential: "key", token: "key",
  pubkey: "key", privkey: "key", privatekey: "key", publickey: "key",
  lock: "lock", encryption: "lock", encrypted: "lock", cipher: "lock", ciphertext: "lock",
  decrypt: "unlock", decrypting: "unlock", decryption: "unlock",
  shield: "shield", security: "shield", protect: "shield", safe: "shield",

  // Biology
  heart: "heart", organ: "heart", blood: "heart",
  brain: "brain", mind: "brain", neural: "brain", thought: "brain",
  dna: "dna", gene: "dna", genetic: "dna", chromosome: "dna",
  cell: "circle", cells: "circle", bacteria: "circle", virus: "circle",

  // Science / math
  atom: "atom", molecule: "atom", electron: "atom", proton: "atom",
  chemistry: "flask", experiment: "flask", lab: "flask",
  math: "sigma", formula: "sigma", equation: "sigma", function: "sigma",
  sum: "sigma", sigma: "sigma", infinity: "infinity",
  graph: "chart-bar", chart: "chart-bar", data: "chart-bar", plot: "chart-bar",
  trend: "trend-up", growth: "trend-up", increase: "trend-up",

  // Code / tech
  code: "code", program: "code", algorithm: "code", function_call: "code",
  computer: "cpu", machine: "cpu", cpu: "cpu", processor: "cpu",
  database: "database", db: "database", storage: "database",
  server: "server", servers: "server",
  network: "network", internet: "network", connection: "network",
  wifi: "wifi", signal: "wifi",
  terminal: "terminal", shell: "terminal", console: "terminal",

  // Education
  book: "book", learn: "book", study: "book", read: "book", knowledge: "book",
  idea: "lightbulb", concept: "lightbulb", insight: "lightbulb", think: "lightbulb",

  // Time
  clock: "clock", time: "clock", timer: "hourglass", hourglass: "hourglass",

  // World
  globe: "globe", earth: "globe", world: "globe", planet: "globe", map: "globe",

  // Symbols
  check: "check", correct: "check", success: "check",
  x: "x", error: "x", wrong: "x",
  warning: "shield", alert: "shield", danger: "shield",
  info: "info", information: "info",
};

/** Normalize a string for concept lookup (handles camelCase, snake_case, spaced). */
function normalizeForLookup(text: string): string[] {
  const lowered = text
    .toLowerCase()
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/[^a-z_]/g, "");
  return lowered.split("_").filter(Boolean);
}

export function lookupConcept(text: string): string | null {
  const tokens = normalizeForLookup(text);
  if (tokens.length === 0) return null;
  const joined = tokens.join("");
  if (CONCEPT_TO_ICON[joined]) return CONCEPT_TO_ICON[joined];
  for (const t of tokens) {
    if (CONCEPT_TO_ICON[t]) return CONCEPT_TO_ICON[t];
  }
  for (let i = 0; i < tokens.length - 1; i++) {
    const bigram = tokens[i] + tokens[i + 1];
    if (CONCEPT_TO_ICON[bigram]) return CONCEPT_TO_ICON[bigram];
  }
  return null;
}
