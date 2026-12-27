import { useLayoutEffect, useRef, type RefObject } from "react";

/** A click this soon after an answer moved was aimed at what stood there. */
export const SETTLE_MS = 500;

/** Whether a click on an answer can be trusted: `what` they answer and where
 *  they are on screen has not changed just now. The answers are the elements
 *  in `box` with `data-answers`. Their places are measured, because anything
 *  drawn above them moves them: a note, a heading, a row that went away. */
export function useSettled(box: RefObject<HTMLElement | null>, what: string): () => boolean {
  const last = useRef({ seen: "", at: 0 });
  useLayoutEffect(() => {
    const places = Array.from(box.current?.querySelectorAll("[data-answers]") ?? [], el => {
      const { left, top } = el.getBoundingClientRect();
      return `${Math.round(left)},${Math.round(top)}`;
    });
    const seen = JSON.stringify([what, places]);
    if (seen !== last.current.seen) last.current = { seen, at: Date.now() };
  });
  return () => Date.now() - last.current.at >= SETTLE_MS;
}
