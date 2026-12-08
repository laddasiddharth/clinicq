'use client';

import { useEffect, useEffectEvent } from 'react';

/**
 * Single-key shortcuts (D-25). A key runs its action only when the action is allowed right now
 * (null = its button is hidden or disabled). Ignored while typing in a field, while a modal
 * dialog is open (ConfirmDialog), with Ctrl/Alt/Cmd, and on key repeat. Either case.
 */
export function useShortcuts(map: Record<string, (() => unknown) | null>) {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (document.querySelector('dialog[open]')) return;
    const target = e.target instanceof Element ? e.target : null;
    if (
      target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    ) {
      return;
    }
    const run = map[e.key.toLowerCase()];
    if (!run) return;
    e.preventDefault();
    void run();
  });
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}
