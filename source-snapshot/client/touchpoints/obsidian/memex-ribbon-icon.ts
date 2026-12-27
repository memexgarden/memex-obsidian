import memexLogoSvgMarkup from "@/files/icons/memexlogosolid.svg?raw";
import { addIcon } from "obsidian";

export const MEMEX_RIBBON_ICON_ID = "memex-logo";

/** Obsidian draws a custom icon in a square of this size. */
const OBSIDIAN_ICON_SIZE = 100;

/** Registers the Memex logo in the text color of the Obsidian theme. */
export function registerMemexRibbonIcon(): void {
  addIcon(MEMEX_RIBBON_ICON_ID, toObsidianIconContent(memexLogoSvgMarkup));
}

function toObsidianIconContent(svgMarkup: string): string {
  const svg = new DOMParser().parseFromString(
    svgMarkup,
    "image/svg+xml",
  ).documentElement;
  const width = Number(svg.getAttribute("width"));
  const height = Number(svg.getAttribute("height"));
  const scale = OBSIDIAN_ICON_SIZE / Math.max(width, height);
  const left = (OBSIDIAN_ICON_SIZE - width * scale) / 2;
  const top = (OBSIDIAN_ICON_SIZE - height * scale) / 2;

  for (const path of svg.querySelectorAll("path")) {
    path.setAttribute("fill", "currentColor");
  }
  return `<g transform="translate(${left} ${top}) scale(${scale})">${svg.innerHTML}</g>`;
}
