'use client';

import { type ReactNode, useEffect, useId, useRef } from 'react';
import { Button } from './ui';

/**
 * In-page "are you sure?" for destructive staff actions, instead of `window.confirm`: embedded
 * and in-app browsers (and some kiosk setups) answer browser dialogs with Cancel without showing
 * them. A native `<dialog>` opened with `showModal()`: focus stays inside, the page behind is
 * inert, Escape or a click on the backdrop cancels. Focus starts on Cancel, the safe answer.
 * Panel shortcuts are paused while it's open (`useShortcuts`).
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Several dialogs can share a page (one per staff row): each needs its own title id.
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Escape: the browser would close the dialog itself; let the parent's state do it.
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      // A click on the backdrop lands on the <dialog> element itself, not on its content.
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/50"
    >
      <div className="flex flex-col gap-4 p-6 text-lg">
        <h2 id={titleId} className="text-xl font-bold">
          {title}
        </h2>
        <div className="flex flex-col gap-2 text-slate-700">{children}</div>
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <Button variant="secondary" onClick={onCancel} autoFocus>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
