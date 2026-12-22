import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../app/auth";
import { ErrorState } from "../../components/ErrorState";
import { LoadingState } from "../../components/LoadingState";
import { todayIST } from "../../lib/format";
import {
  QuickOrderPanel,
  type QuickOrderPaymentSubmission,
  type QuickOrderSavedResult,
} from "./QuickOrderPanel";
import {
  useCreateOrder,
  useCustomerPricesForOrder,
  useOrderCustomers,
  useOrderProducts,
  useOrderRoutes,
  useRecordOrderPayment,
} from "./hooks";
import {
  canMutateOrders,
  computeOrderTotal,
  type OrderFormValues,
} from "./schemas";

export function NewOrderPage() {
  const { profile } = useAuth();
  const canMutate = canMutateOrders(profile?.role);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number>(0);

  const customersQuery = useOrderCustomers();
  const routesQuery = useOrderRoutes();
  const productsQuery = useOrderProducts();
  const customerPricesQuery = useCustomerPricesForOrder(selectedCustomerId);

  const createOrder = useCreateOrder();
  const recordOrderPayment = useRecordOrderPayment();

  if (!canMutate) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-950">
        Your role does not have permission to create orders.
      </div>
    );
  }

  if (
    customersQuery.isLoading ||
    routesQuery.isLoading ||
    productsQuery.isLoading
  ) {
    return <LoadingState label="Loading order entry..." />;
  }

  const firstError =
    customersQuery.error ?? routesQuery.error ?? productsQuery.error;
  if (firstError) {
    return (
      <ErrorState
        message={firstError.message}
        onRetry={() => {
          void customersQuery.refetch();
          void routesQuery.refetch();
          void productsQuery.refetch();
        }}
      />
    );
  }

  const customers = customersQuery.data ?? [];
  const products = productsQuery.data ?? [];
  const customerPrices = customerPricesQuery.data ?? [];

  const handleCreateOrder = async (
    values: OrderFormValues,
    clientRequestId: string,
    payments: QuickOrderPaymentSubmission[],
  ): Promise<QuickOrderSavedResult> => {
    const orderId = await createOrder.mutateAsync({ values, clientRequestId });
    const customer = customers.find((c) => c.id === values.customer_id);
    const total = computeOrderTotal(
      values.items.map((item) => {
        const prod = products.find((p) => p.id === item.product_id);
        const customPrice = customerPrices.find(
          (cp) => cp.product_id === item.product_id && cp.active,
        );
        return {
          qty: item.qty,
          unitPrice: customPrice?.price ?? prod?.price ?? 0,
        };
      }),
    );

    let paidAmount = 0;
    let paymentError: string | null = null;
    const paidOn = todayIST();

    for (const payment of payments) {
      try {
        await recordOrderPayment.mutateAsync({
          orderId,
          customerId: values.customer_id,
          mode: payment.mode,
          amount: payment.amount,
          paidOn,
          clientRequestId: payment.clientRequestId,
        });
        paidAmount += payment.amount;
      } catch (err) {
        paymentError =
          err instanceof Error ? err.message : "Could not record payment.";
        break;
      }
    }

    return {
      orderId,
      customerName: customer?.name ?? `Customer #${values.customer_id}`,
      total,
      paidAmount,
      paymentError,
    };
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
        <div>
          <Link
            to="/orders"
            className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-amber-800 hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Orders
          </Link>
          <h2 className="text-xl font-bold text-stone-900">New Order</h2>
          <p className="text-sm text-stone-500">
            Fast tile-based order entry for walk-in and linked customers.
          </p>
        </div>
      </div>

      <QuickOrderPanel
        role={profile?.role}
        customers={customers}
        routes={routesQuery.data ?? []}
        products={products}
        customerPrices={customerPrices}
        loadingCustomerPrices={customerPricesQuery.isFetching}
        onCustomerChange={setSelectedCustomerId}
        onCreateOrder={handleCreateOrder}
        submitting={createOrder.isPending || recordOrderPayment.isPending}
      />
    </div>
  );
}
