/** A sliding sidebar can hold its place for a few frames before it moves. */
const STILL_FRAMES_BEFORE_STOP = 10;

/**
 * Calls `onFrame` in each frame until the element stops moving, because an
 * Obsidian sidebar slides its pane without a resize or scroll event.
 * Returns a function that stops the calls.
 */
export function followElementUntilStill(
  element: Element,
  onFrame: () => void,
): () => void {
  let previous = element.getBoundingClientRect();
  let stillFrames = 0;

  const follow = (): void => {
    // Measured before `onFrame` writes styles, so the browser lays out once.
    const current = element.getBoundingClientRect();
    onFrame();
    const isStill = current.x === previous.x && current.y === previous.y;
    stillFrames = isStill ? stillFrames + 1 : 0;
    previous = current;
    if (stillFrames < STILL_FRAMES_BEFORE_STOP) {
      frameId = window.requestAnimationFrame(follow);
    }
  };

  let frameId = window.requestAnimationFrame(follow);
  return () => window.cancelAnimationFrame(frameId);
}
