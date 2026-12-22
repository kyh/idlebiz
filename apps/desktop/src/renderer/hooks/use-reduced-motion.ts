import { useSyncExternalStore } from "react";

const query = window.matchMedia("(prefers-reduced-motion: reduce)");

const subscribe = (onStoreChange: () => void): (() => void) => {
  query.addEventListener("change", onStoreChange);

  return () => query.removeEventListener("change", onStoreChange);
};

const getSnapshot = () => query.matches;

export const useReducedMotion = () => useSyncExternalStore(subscribe, getSnapshot);
