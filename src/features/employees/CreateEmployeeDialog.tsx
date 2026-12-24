import { zodResolver } from "@hookform/resolvers/zod";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { FormDialog } from "../../components/FormDialog";
import type { RouteRow } from "./api";
import {
  CreateEmployeeSchema,
  USER_ROLES,
  USER_ROLE_LABELS,
  type CreateEmployeeFormInput,
  type CreateEmployeeFormValues,
} from "./schemas";

interface CreateEmployeeDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmitValues: (values: CreateEmployeeFormValues) => Promise<void>;
  routes?: RouteRow[];
  submitting?: boolean;
}

const EMPTY_VALUES: CreateEmployeeFormInput = {
  full_name: "",
  job_title: "",
  phone: "",
  email: "",
  password: "",
  role: "sales",
  route_id: "",
};

export function CreateEmployeeDialog({
  open,
  onClose,
  onSubmitValues,
  routes = [],
  submitting = false,
}: CreateEmployeeDialogProps) {
  const [showPassword, setShowPassword] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors },
  } = useForm<CreateEmployeeFormInput, unknown, CreateEmployeeFormValues>({
    resolver: zodResolver(CreateEmployeeSchema),
    defaultValues: EMPTY_VALUES,
  });

  const selectedRole = watch("role");

  useEffect(() => {
    reset(EMPTY_VALUES);
    setShowPassword(false);
  }, [open, reset]);

  const handleClose = () => {
    if (submitting) return;
    reset(EMPTY_VALUES);
    setShowPassword(false);
    onClose();
  };

  const handleFormSubmit = async (values: CreateEmployeeFormValues) => {
    try {
      await onSubmitValues(values);
    } finally {
      setValue("password", "");
    }
  };

  return (
    <FormDialog
      open={open}
      onClose={handleClose}
      title="Create Employee + Login"
      description="Create a staff record and link a system login (EMP-1, EMP-2)."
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
            form="create-employee-form"
            disabled={submitting}
            className="rounded-md bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Employee"}
          </button>
        </>
      }
    >
      <form
        id="create-employee-form"
        onSubmit={handleSubmit(handleFormSubmit)}
        className="space-y-3.5"
        autoComplete="off"
        noValidate
      >
        <div className="grid gap-3.5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label
              htmlFor="employee-full-name"
              className="block text-sm font-medium text-stone-700"
            >
              Full Name *
            </label>
            <input
              id="employee-full-name"
              type="text"
              {...register("full_name")}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
            />
            {errors.full_name ? (
              <p className="mt-1 text-xs text-red-600">
                {errors.full_name.message}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="employee-job-title"
              className="block text-sm font-medium text-stone-700"
            >
              Job Title
            </label>
            <input
              id="employee-job-title"
              type="text"
              placeholder="e.g. Production Supervisor"
              {...register("job_title")}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
            />
            {errors.job_title ? (
              <p className="mt-1 text-xs text-red-600">
                {errors.job_title.message}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="employee-phone"
              className="block text-sm font-medium text-stone-700"
            >
              Phone
            </label>
            <input
              id="employee-phone"
              type="tel"
              placeholder="e.g. 9876543210"
              {...register("phone")}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
            />
            {errors.phone ? (
              <p className="mt-1 text-xs text-red-600">
                {errors.phone.message}
              </p>
            ) : null}
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="employee-email"
              className="block text-sm font-medium text-stone-700"
            >
              Login Email *
            </label>
            <input
              id="employee-email"
              type="email"
              autoComplete="off"
              placeholder="staff@kairalifoods.com"
              {...register("email")}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
            />
            {errors.email ? (
              <p className="mt-1 text-xs text-red-600">
                {errors.email.message}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="employee-password"
              className="block text-sm font-medium text-stone-700"
            >
              Initial Password *
            </label>
            <div className="relative mt-1">
              <input
                id="employee-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                placeholder="Minimum 10 characters"
                {...register("password")}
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
            {errors.password ? (
              <p className="mt-1 text-xs text-red-600">
                {errors.password.message}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="employee-role"
              className="block text-sm font-medium text-stone-700"
            >
              Role *
            </label>
            <select
              id="employee-role"
              {...register("role")}
              className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
            >
              {USER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {USER_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
            {errors.role ? (
              <p className="mt-1 text-xs text-red-600">{errors.role.message}</p>
            ) : null}
          </div>

          {selectedRole === "sales" ? (
            <div className="sm:col-span-2">
              <label
                htmlFor="employee-route"
                className="block text-sm font-medium text-stone-700"
              >
                Assigned Route
              </label>
              <select
                id="employee-route"
                {...register("route_id")}
                className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-amber-600 focus:ring-1 focus:ring-amber-600 focus:outline-none"
              >
                <option value="">No route assigned</option>
                {routes.map((route) => (
                  <option key={route.id} value={String(route.id)}>
                    {route.name}
                  </option>
                ))}
              </select>
              {errors.route_id ? (
                <p className="mt-1 text-xs text-red-600">
                  {errors.route_id.message}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </form>
    </FormDialog>
  );
}
