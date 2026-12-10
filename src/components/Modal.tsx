"use client";

import { X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, type ReactNode } from "react";
import { useFocusTrap } from "@/lib/focusTrap";

const modalStack: symbol[] = [];

export function Modal({
  title,
  onClose,
  children,
  wide,
  preventClose,
  onRequestClose,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  preventClose?: boolean;
  onRequestClose?: () => void;
}) {
  const headingId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(true, dialogRef);

  const handleRequestClose = useCallback(() => {
    if (preventClose) {
      onRequestClose?.();
    } else {
      onClose();
    }
  }, [preventClose, onRequestClose, onClose]);

  useEffect(() => {
    const token = Symbol("modal");
    modalStack.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && modalStack[modalStack.length - 1] === token) {
        e.preventDefault();
        handleRequestClose();
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      const idx = modalStack.lastIndexOf(token);
      if (idx !== -1) modalStack.splice(idx, 1);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [handleRequestClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
    >
      <div
        className="absolute inset-0 bg-black/60"
        onClick={handleRequestClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`relative max-h-[92vh] w-full ${
          wide ? "sm:max-w-3xl" : "sm:max-w-lg"
        } animate-fade-up overflow-y-auto rounded-t-2xl bg-white shadow-xl outline-none sm:rounded-xl dark:bg-zinc-900`}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-zinc-200 bg-white/95 px-4 py-3 backdrop-blur sm:px-6 dark:border-zinc-800 dark:bg-zinc-900/95">
          <h2 id={headingId} className="text-base font-semibold sm:text-lg">
            {title}
          </h2>
          <button
            type="button"
            onClick={handleRequestClose}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>
        <div className="px-4 py-4 sm:px-6 sm:py-5">{children}</div>
      </div>
    </div>
  );
}
