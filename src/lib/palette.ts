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
