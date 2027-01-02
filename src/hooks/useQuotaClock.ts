import { useSyncExternalStore } from "react";

let now = Math.floor(Date.now() / 1000);
let timer: number | undefined;
const listeners = new Set<() => void>();

function tick() {
  const current = Math.floor(Date.now() / 1000);
  if (current === now) return;
  now = current;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (timer === undefined) {
    timer = window.setInterval(tick, 1000);
    window.addEventListener("focus", tick);
    tick();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.clearInterval(timer);
      timer = undefined;
      window.removeEventListener("focus", tick);
    }
  };
}

const getSnapshot = () => now;
const disabledValue = () => 0;
const noSubscription = () => () => {};

export function useQuotaClock(enabled = true) {
  const snapshot = enabled ? getSnapshot : disabledValue;
  return useSyncExternalStore(enabled ? subscribe : noSubscription, snapshot, snapshot);
}
