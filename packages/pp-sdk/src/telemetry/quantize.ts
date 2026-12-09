export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** True if any part of the rectangle is inside the viewport. */
export function intersectsViewport(rect: RectLike, vw: number, vh: number): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.left < vw &&
    rect.top < vh &&
    rect.left + rect.width > 0 &&
    rect.top + rect.height > 0
  );
}

/** Share of the document seen so far, 0..100: bottom of the viewport over document height. */
export function scrollDepthPct(scrollY: number, viewportHeight: number, scrollHeight: number): number {
  if (scrollHeight <= viewportHeight || scrollHeight <= 0) return 100;
  return Math.round(clamp(((scrollY + viewportHeight) / scrollHeight) * 100, 0, 100));
}
