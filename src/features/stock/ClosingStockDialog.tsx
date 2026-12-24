import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { FormDialog } from "../../components/FormDialog";
import type { RawMaterialStockRow } from "./api";
import {
  ClosingStockSchema,
  createIdempotencyKey,
  type ClosingStockFormInput,
  type ClosingStockFormValues,
} from "./schemas";

export interface ClosingStockDialogProps {
  open: boolean;
  onClose: () => void;
  materials: RawMaterialStockRow[];
  initialMaterialId?: number | null;
  onSubmitValues: (
    values: ClosingStockFormValues,
    clientRequestId: string,
  ) => Promise<void>;
  submitting?: boolean;
}

function formatQty(qty: number): string {
  const rounded = Math.round((qty + Number.EPSILON) * 1000) / 1000;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(3).replace(/\.?0+$/, "");
}

export function ClosingStockDialog({
  open,
  onClose,
  materials,
  initialMaterialId,
  onSubmitValues,
  submitting = false,
}: ClosingStockDialogProps) {
  const attemptIdRef = useRef<string>(createIdempotencyKey());
  const wasOpenRef = useRef<boolean>(open);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const defaultMaterialId =
    initialMaterialId ?? materials[0]?.material_id ?? 0;

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ClosingStockFormInput, unknown, ClosingStockFormValues>({
    resolver: zodResolver(ClosingStockSchema),
    defaultValues: {
      material_id: defaultMaterialId,
      closing_qty: 0,
      reason: "",
    },
  });

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      attemptIdRef.current = createIdempotencyKey();
      setSubmitError(null);
      const targetId = initialMaterialId ?? materials[0]?.material_id ?? 0;
      const mat = materials.find((m) => m.material_id === targetId);
      reset({
        material_id: targetId,
        closing_qty: mat ? Math.max(0, mat.stock_qty) : 0,
        reason: "",
      });
    } else if (open && initialMaterialId) {
      setSubmitError(null);
      const mat = materials.find((m) => m.material_id === initialMaterialId);
      reset({
        material_id: initialMaterialId,
        closing_qty: mat ? Math.max(0, mat.stock_qty) : 0,
        reason: "",
      });
    }
    wasOpenRef.current = open;
  }, [open, initialMaterialId, materials, reset]);

  const selectedMaterialId = useWatch({ control, name: "material_id" });
  const watchedClosingQty = useWatch({ control, name: "closing_qty" });
  const selectedMaterial = materials.find(
    (m) => m.material_id === Number(selectedMaterialId),
  );

  const currentStock = selectedMaterial ? Number(selectedMaterial.stock_qty) : 0;
  const parsedClosing = Number(watchedClosingQty);
  const variance = Number.isFinite(parsedClosing)
    ? Math.round((parsedClosing - currentStock + Number.EPSILON) * 1000) / 1000
    : 0;

  const handleFormSubmit = async (values: ClosingStockFormValues) => {
    setSubmitError(null);
    try {
      await onSubmitValues(values, attemptIdRef.current);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Could not record closing stock.",
      );
    }
  };

  return (
    <FormDialog
      open={open}
      onClose={submitting ? () => {} : onClose}
      title="Record Closing Stock"
      description="Enter the physical closing count to reconcile raw material inventory."
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-md border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="closing-stock-form"
            disabled={submitting}
            className="rounded-md bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Save Closing Stock"}
          </button>
        </>
      }
    >
      <form
        id="closing-stock-form"
        onSubmit={handleSubmit(handleFormSubmit)}
        className="space-y-3.5"
        noValidate
      >
        {submitError ? (
          <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {submitError}
          </div>
        ) : null}

        <div>
          <label
            htmlFor="closing-material"
            className="block text-sm font-medium text-stone-700"
          >
            Raw Material *
          </label>
          <select
            id="closing-material"
            {...register("material_id")}
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
          >
            <option value={0}>Select raw material...</option>
            {materials
              .filter((m) => m.active || m.material_id === Number(selectedMaterialId))
              .map((mat) => (
                <option key={mat.material_id} value={mat.material_id}>
                  {mat.name} ({mat.unit}) — System: {formatQty(mat.stock_qty)}
                </option>
              ))}
          </select>
          {errors.material_id ? (
            <p className="mt-1 text-xs text-red-600">
              {errors.material_id.message}
            </p>
          ) : null}
        </div>

        <div className="rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-700">
          <div className="flex items-center justify-between">
            <span>Current System Stock:</span>
            <span className="font-semibold text-stone-900">
              {formatQty(currentStock)} {selectedMaterial?.unit ?? ""}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span>Adjustment Variance:</span>
            <span
              className={
                variance < 0
                  ? "font-semibold text-red-700"
                  : variance > 0
                    ? "font-semibold text-emerald-700"
                    : "font-semibold text-stone-700"
              }
            >
              {variance > 0 ? `+${formatQty(variance)}` : formatQty(variance)}{" "}
              {selectedMaterial?.unit ?? ""}
            </span>
          </div>
        </div>

        <div>
          <label
            htmlFor="closing-qty"
            className="block text-sm font-medium text-stone-700"
          >
            Actual Closing Stock{selectedMaterial ? ` (${selectedMaterial.unit})` : ""} *
          </label>
          <input
            id="closing-qty"
            type="number"
            step="0.001"
            min="0"
            {...register("closing_qty")}
            className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
          />
          {errors.closing_qty ? (
            <p className="mt-1 text-xs text-red-600">
              {errors.closing_qty.message}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="closing-reason"
            className="block text-sm font-medium text-stone-700"
          >
            Note (Optional)
          </label>
          <input
            id="closing-reason"
            type="text"
            placeholder="e.g. End of day physical count"
            {...register("reason")}
            className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
          />
          {errors.reason ? (
            <p className="mt-1 text-xs text-red-600">{errors.reason.message}</p>
          ) : null}
        </div>
      </form>
    </FormDialog>
  );
}
