/**
 * App colour themes. Each is a set of CSS variables in globals.css, applied
 * with `data-theme` on <html>. Chosen with the APP_THEME env var; read at
 * render time, so a change needs a dev-server restart or a redeploy.
 */
export const THEMES = [
  { id: "ember", name: "Ember", description: "Warm orange on slate with a charcoal sidebar. The default." },
  { id: "mono", name: "Mono", description: "Monochrome, light sidebar, black buttons. Orange only as an accent." },
  { id: "paper", name: "Paper", description: "Warm stone neutrals, terracotta accent and serif headings." },
  { id: "ink", name: "Ink", description: "Dark mode: near-black panels with an orange accent." },
  { id: "slate", name: "Slate", description: "Familiar SaaS: white everywhere and one indigo accent." },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export const DEFAULT_THEME: ThemeId = "ember";

export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((theme) => theme.id === value);
}

/** The theme from APP_THEME, or the default when unset or unknown. */
export function appTheme(): ThemeId {
  const value = process.env.APP_THEME?.trim().toLowerCase();
  return isThemeId(value) ? value : DEFAULT_THEME;
}
