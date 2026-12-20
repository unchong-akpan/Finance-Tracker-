import { useEffect, useRef } from 'react';

/**
 * Tiny command bus for page-scoped assistant commands (filter, AI review,
 * export). The assistant may issue one while its page isn't mounted yet, so
 * commands are queued until a listener subscribes, then delivered in order.
 */
const listeners = new Set();
const pending = [];

export function emitCommand(command) {
  if (!command) return;
  if (listeners.size === 0) {
    pending.push(command);
    return;
  }
  listeners.forEach((listener) => listener(command));
}

export function takePendingCommands() {
  return pending.splice(0, pending.length);
}

/** Subscribe the calling component to app commands for as long as it's mounted. */
export function useAppCommand(handler) {
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    const listener = (command) => handlerRef.current?.(command);
    listeners.add(listener);
    takePendingCommands().forEach(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}
