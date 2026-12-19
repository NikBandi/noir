/**
 * The only color in Noir: tag and subject markers. Everything else stays monochrome.
 * Use <ColorChip/> or the `chipStyle()` helper; never use these as page backgrounds or text colors.
 */
import type { CSSProperties } from "react";

export const PALETTE = {
  gray: "#8a8a8a",
  red: "#e5484d",
  orange: "#f76b15",
  yellow: "#e2a336",
  green: "#30a46c",
  teal: "#12a594",
  blue: "#3e63dd",
  purple: "#8e4ec6",
  pink: "#d6409f",
} as const;

export type ColorName = keyof typeof PALETTE;
export const COLOR_NAMES = Object.keys(PALETTE) as ColorName[];

export const colorHex = (c: string | null | undefined): string => PALETTE[(c ?? "gray") as ColorName] ?? PALETTE.gray;

/** Inline style for a tinted chip/pill; pair with the `.chip` class from components/ui. Respects "pure mono". */
export const chipStyle = (c: string | null | undefined): CSSProperties => ({ ["--chip" as string]: colorHex(c) });

/* ---- Luminance helpers (theme-aware readability) ---- */

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0").slice(0, 6);
  const n = parseInt(full, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export const isDarkHex = (hex: string) => luminance(hex) < 0.18;

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on `bg`. */
export const readableOn = (bg: string) => (contrastRatio(bg, "#000000") >= contrastRatio(bg, "#ffffff") ? "#000000" : "#ffffff");

/**
 * Tag color tuned for the active theme background: on dark themes lift it toward white,
 * on light ones push toward black, until it reaches ~3:1 against the page so markers stay visible.
 */
export function chipColorOn(c: string | null | undefined, bg: string): string {
  const base = colorHex(c);
  const target = isDarkHex(bg) ? [255, 255, 255] : [0, 0, 0];
  const [r, g, b] = hexToRgb(base);
  for (let t = 0; t <= 0.6; t += 0.1) {
    const mix = [r, g, b].map((v, i) => Math.round(v + (target[i] - v) * t));
    const hex = "#" + mix.map((v) => v.toString(16).padStart(2, "0")).join("");
    if (contrastRatio(hex, bg) >= 3) return hex;
  }
  return base;
}
