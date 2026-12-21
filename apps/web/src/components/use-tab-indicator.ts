"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

interface IndicatorState {
  left: number;
  width: number;
  visible: boolean;
  ready: boolean;
}

const ACTIVE_SELECTOR =
  ':scope > a[aria-current="page"], :scope > a[data-origin], :scope > a.active, :scope > button[aria-selected="true"], :scope > button.active';

/**
 * Tracks the active tab's position inside a tab bar so a single sliding
 * underline can glide smoothly between tabs without layout shift on mount.
 */
export function useTabIndicator(containerRef: RefObject<HTMLElement | null>, activeKey: string) {
  const [state, setState] = useState<IndicatorState>({ left: 0, width: 0, visible: false, ready: false });
  const hasMeasuredRef = useRef(false);

  const measure = () => {
    const container = containerRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(ACTIVE_SELECTOR);
    if (!activeEl) {
      setState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    const left = activeEl.offsetLeft;
    const width = activeEl.offsetWidth;
    const ready = hasMeasuredRef.current;
    hasMeasuredRef.current = true;
    setState({ left, width, visible: true, ready });
  };

  useLayoutEffect(() => {
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(onResize);
      observer.observe(container);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return state;
}
