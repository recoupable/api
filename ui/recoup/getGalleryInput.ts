const TOUCH_POINTER = "(hover: none), (pointer: coarse), (any-pointer: coarse)";
const FINE_HOVER = "(hover: hover) and (pointer: fine)";

/** A laptop can support both native touch scrolling and a mouse preview. */
export function getGalleryInput() {
  return {
    touch: navigator.maxTouchPoints > 0 || matchMedia(TOUCH_POINTER).matches,
    hover: matchMedia(FINE_HOVER).matches,
  };
}
