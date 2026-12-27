import { useCallback, useLayoutEffect, useRef } from "react";

/** A click this soon after an answer moved was aimed at what stood there. */
export const SETTLE_MS = 500;

const placesIn = (box: Element | null) => Array.from(box?.querySelectorAll("[data-answers]") ?? [], el => {
  const { left, top } = el.getBoundingClientRect();
  return `${Math.round(left)},${Math.round(top)}`;
}).join(" ");

/** Whether a click on an answer can be trusted: `what` they answer and where
 *  they are on screen has not changed just now. The answers are the elements
 *  with `data-answers` in the box that gets `ref`. Their places are measured,
 *  because anything drawn above them moves them: a note, a heading, a row
 *  that went away. */
export function useSettled(what: string) {
  const box = useRef<Element | null>(null);
  const last = useRef({ what: "", places: "", at: 0 });
  const measure = useCallback(() => {
    const places = placesIn(box.current);
    if (places !== last.current.places) last.current = { ...last.current, places, at: Date.now() };
  }, []);
  useLayoutEffect(() => {
    if (what !== last.current.what) last.current = { ...last.current, what, at: Date.now() };
    measure();
  });
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    box.current = el;
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    // The person moved these, and sees where they went.
    const scrolled = () => { last.current.places = placesIn(el); };
    el.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      box.current = null;
      resized.disconnect();
      el.removeEventListener("scroll", scrolled);
    };
  }, [measure]);
  return { ref, settled: () => Date.now() - last.current.at >= SETTLE_MS };
}
