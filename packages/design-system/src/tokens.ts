export interface Palette {
  primary: string;
  primaryDark: string;
  accent: string;
  accentSoft: string;
  text: string;
  textMuted: string;
  textOnPrimary: string;
  background: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  success: string;
  warning: string;
  danger: string;
  highlight: string;
  focus: string;
  connection: string;
  // Semantic alias by category
  objectDefault: string;
  objectSecondary: string;
  objectTertiary: string;
  objectDanger: string;
}

export const lightPalette: Palette = {
  primary: "#2563eb",
  primaryDark: "#1e3a8a",
  accent: "#f59e0b",
  accentSoft: "#fef3c7",
  text: "#0f172a",
  textMuted: "#64748b",
  textOnPrimary: "#ffffff",
  background: "#ffffff",
  surface: "#f8fafc",
  surfaceElevated: "#ffffff",
  border: "#e2e8f0",
  success: "#10b981",
  warning: "#f59e0b",
  danger: "#dc2626",
  highlight: "#f59e0b",
  focus: "#3b82f6",
  connection: "#64748b",
  objectDefault: "#3b82f6",
  objectSecondary: "#8b5cf6",
  objectTertiary: "#06b6d4",
  objectDanger: "#ef4444",
};

export const darkPalette: Palette = {
  primary: "#3b82f6",
  primaryDark: "#60a5fa",
  accent: "#fbbf24",
  accentSoft: "#451a03",
  text: "#f1f5f9",
  textMuted: "#94a3b8",
  textOnPrimary: "#ffffff",
  background: "#0f172a",
  surface: "#1e293b",
  surfaceElevated: "#334155",
  border: "#334155",
  success: "#34d399",
  warning: "#fbbf24",
  danger: "#f87171",
  highlight: "#fbbf24",
  focus: "#60a5fa",
  connection: "#94a3b8",
  objectDefault: "#60a5fa",
  objectSecondary: "#a78bfa",
  objectTertiary: "#22d3ee",
  objectDanger: "#f87171",
};

export const typography = {
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  monoFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
  emojiFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
  sizes: { xs: 12, sm: 14, base: 16, lg: 20, xl: 28, xxl: 40, display: 64 },
  weights: { normal: "400", medium: "500", semibold: "600", bold: "700" },
  lineHeight: { tight: 1.2, normal: 1.5, relaxed: 1.65 },
} as const;

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 } as const;
export const radii = { sm: 4, md: 8, lg: 12, xl: 20, pill: 999 } as const;

export const shadows = {
  sm: "0 1px 2px rgba(0,0,0,0.05)",
  md: "0 2px 8px rgba(0,0,0,0.08)",
  lg: "0 8px 24px rgba(0,0,0,0.12)",
} as const;

export interface DesignTheme {
  name: "light" | "dark";
  palette: Palette;
  typography: typeof typography;
  spacing: typeof spacing;
  radii: typeof radii;
  shadows: typeof shadows;
}

export const lightTheme: DesignTheme = {
  name: "light", palette: lightPalette, typography, spacing, radii, shadows,
};
export const darkTheme: DesignTheme = {
  name: "dark", palette: darkPalette, typography, spacing, radii, shadows,
};
export const defaultTheme = lightTheme;
