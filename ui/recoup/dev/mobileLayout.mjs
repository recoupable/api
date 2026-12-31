// Simulated ChatGPT host geometry, in CSS pixels.
export const portrait = { width: 393, height: 852 };
export const landscape = { width: portrait.height, height: portrait.width };
export const compact = { width: 320, height: portrait.height };
export const laptop = { width: 1280, height: 960 };
export const portraitInsets = { top: 132, bottom: 94, left: 0, right: 0 };
export const landscapeInsets = { ...portraitInsets, left: 64, right: 56 };
export const fallbackHeaderHeight = 112;
export const alignmentTolerance = 2;
