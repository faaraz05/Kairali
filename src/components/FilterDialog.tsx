import { SlidersHorizontal, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { cn } from "../lib/cn";

export interface FilterButtonProps {
  onClick: () => void;
  activeCount?: number;
  label?: string;
  className?: string;
}

export function FilterButton({
  onClick,
  activeCount = 0,
  label = "Filters",
  className,
}: FilterButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-md border px-3.5 py-2 text-sm font-medium transition-colors",
        activeCount > 0
          ? "border-amber-600 bg-amber-50 text-amber-900 hover:bg-amber-100"
          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50",
        className,
      )}
    >
      <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{label}</span>
      {activeCount > 0 ? (
        <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-amber-700 px-1.5 text-xs font-semibold text-white">
          {activeCount}
        </span>
      ) : null}
    </button>
  );
}

export interface FilterDialogProps {
  open: boolean;
  onClose: () => void;
  onApply: () => void;
  onReset?: () => void;
  title?: string;
  children: ReactNode;
}

export function FilterDialog({
  open,
  onClose,
  onApply,
  onReset,
  title = "Filters",
  children,
}: FilterDialogProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="filter-dialog-title"
    >
      <div
        className="fixed inset-0 bg-black/40"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[85vh] w-full max-w-md flex-col rounded-lg border border-stone-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4">
          <h2
            id="filter-dialog-title"
            className="text-base font-semibold text-stone-900"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 py-4">{children}</div>

        <div className="flex items-center justify-between gap-2 border-t border-stone-200 px-5 py-3">
          <div>
            {onReset ? (
              <button
                type="button"
                onClick={onReset}
                className="min-h-[40px] rounded-md px-3 py-1.5 text-sm font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900"
              >
                Reset
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] rounded-md border border-stone-300 bg-white px-4 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onApply}
              className="min-h-[40px] rounded-md bg-amber-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-amber-800"
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
