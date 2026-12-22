import { zodResolver } from "@hookform/resolvers/zod";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { FormDialog } from "../../components/FormDialog";
import type { EmployeeWithProfile } from "./api";
import { ResetPasswordSchema, type ResetPasswordFormValues } from "./schemas";

interface ResetPasswordDialogProps {
  open: boolean;
  onClose: () => void;
  employee: EmployeeWithProfile | null;
  onSubmitValues: (values: ResetPasswordFormValues) => Promise<void>;
  submitting?: boolean;
}

export function ResetPasswordDialog({
  open,
  onClose,
  employee,
  onSubmitValues,
  submitting = false,
}: ResetPasswordDialogProps) {
  const [showPassword, setShowPassword] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(ResetPasswordSchema),
    defaultValues: {
      user_id: "",
      new_password: "",
    },
  });

  useEffect(() => {
    reset({
      user_id: open && employee?.user_id ? employee.user_id : "",
      new_password: "",
    });
    setShowPassword(false);
  }, [open, employee, reset]);

  const handleClose = () => {
    if (submitting) return;
    reset({ user_id: "", new_password: "" });
    setShowPassword(false);
    onClose();
  };

  const handleFormSubmit = async (values: ResetPasswordFormValues) => {
    try {
      await onSubmitValues(values);
    } finally {
      setValue("new_password", "");
    }
  };

  return (
    <FormDialog
      open={open && Boolean(employee?.user_id)}
      onClose={handleClose}
      title="Reset Password"
      description={
        employee
          ? `Set a new login password for ${employee.name}.`
          : "Set a new login password."
      }
      footer={
        <>
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="rounded-md border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="reset-password-form"
            disabled={submitting}
            className="rounded-md bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
          >
            {submitting ? "Updating..." : "Reset Password"}
          </button>
        </>
      }
    >
      <form
        id="reset-password-form"
        onSubmit={handleSubmit(handleFormSubmit)}
        className="space-y-3.5"
        autoComplete="off"
        noValidate
      >
        <input type="hidden" {...register("user_id")} />

        <div>
          <label
            htmlFor="reset-new-password"
            className="block text-sm font-medium text-stone-700"
          >
            New Password *
          </label>
          <div className="relative mt-1">
            <input
              id="reset-new-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              placeholder="Minimum 10 characters"
              {...register("new_password")}
              className="w-full rounded-md border border-stone-300 py-2 pr-10 pl-3 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
            />
            <button
              type="button"
              aria-label={showPassword ? "Hide password" : "Show password"}
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-stone-500 hover:text-stone-700"
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
          {errors.new_password ? (
            <p className="mt-1 text-xs text-red-600">
              {errors.new_password.message}
            </p>
          ) : null}
          <p className="mt-1.5 text-xs text-stone-500">
            Passwords are sent securely and are never stored, shown, or logged.
          </p>
        </div>
      </form>
    </FormDialog>
  );
}
