"use client";

import { useEffect } from "react";

// Pointer effects for the landing page:
// - [data-spot] cards get --mx / --my so their glow follows the cursor.
// - the [data-tilt] phone leans gently toward the cursor (fine pointers only,
//   never under reduced motion).
export function LandingEffects() {
  useEffect(() => {
    const cleanups: Array<() => void> = [];

    for (const el of document.querySelectorAll<HTMLElement>("[data-spot]")) {
      const onMove = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        el.style.setProperty("--mx", `${e.clientX - r.left}px`);
        el.style.setProperty("--my", `${e.clientY - r.top}px`);
      };
      el.addEventListener("pointermove", onMove);
      cleanups.push(() => el.removeEventListener("pointermove", onMove));
    }

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const fine = window.matchMedia("(pointer: fine)").matches;
    const tilt = document.querySelector<HTMLElement>("[data-tilt]");
    const area = tilt?.closest("section");
    if (tilt && area && fine && !reduce) {
      let raf = 0;
      const onMove = (e: PointerEvent) => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const x = e.clientX / window.innerWidth - 0.5;
          const y = e.clientY / window.innerHeight - 0.5;
          tilt.style.setProperty("--ry", `${(x * 12).toFixed(2)}deg`);
          tilt.style.setProperty("--rx", `${(-y * 8).toFixed(2)}deg`);
        });
      };
      const onLeave = () => {
        tilt.style.setProperty("--ry", "0deg");
        tilt.style.setProperty("--rx", "0deg");
      };
      area.addEventListener("pointermove", onMove);
      area.addEventListener("pointerleave", onLeave);
      cleanups.push(() => {
        cancelAnimationFrame(raf);
        area.removeEventListener("pointermove", onMove);
        area.removeEventListener("pointerleave", onLeave);
      });
    }

    return () => {
      for (const c of cleanups) c();
    };
  }, []);

  return null;
}
