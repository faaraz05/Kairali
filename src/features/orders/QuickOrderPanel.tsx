import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Smartphone,
  Split,
  Trash2,
  User,
  UserCheck,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { UserRole } from "../../app/auth";
import { cn } from "../../lib/cn";
import { formatINR, todayIST } from "../../lib/format";
import { CreditLimitWarningPlaceholder } from "./CreditLimitWarningPlaceholder";
import type {
  CustomerPriceRow,
  CustomerRow,
  ProductRow,
  RouteRow,
} from "./api";
import {
  computeOrderLineTotal,
  computeOrderTotal,
  createIdempotencyKey,
  isWalkInCustomerName,
  OrderFormSchema,
  resolveCustomerOrStandardPrice,
  roundMoney,
  type OrderFormValues,
  type QuickOrderPaymentMode,
} from "./schemas";

interface CartLine {
  product_id: number;
  qty: number;
}

interface PaymentRowState {
  id: string;
  mode: QuickOrderPaymentMode;
  amount: string;
  clientRequestId: string;
}

export interface QuickOrderSavedResult {
  orderId: number;
  customerName: string;
  total: number;
  paidAmount: number;
  paymentError?: string | null;
}

export interface QuickOrderPaymentSubmission {
  mode: QuickOrderPaymentMode;
  amount: number;
  clientRequestId: string;
}

export interface QuickOrderPanelProps {
  role?: UserRole | null;
  customers: CustomerRow[];
  routes: RouteRow[];
  products: ProductRow[];
  customerPrices: CustomerPriceRow[];
  loadingCustomerPrices?: boolean;
  onCustomerChange?: (customerId: number) => void;
  onCreateOrder: (
    values: OrderFormValues,
    clientRequestId: string,
    payments: QuickOrderPaymentSubmission[],
  ) => Promise<QuickOrderSavedResult>;
  submitting?: boolean;
}

function makePaymentRow(
  mode: QuickOrderPaymentMode,
  amount = "",
): PaymentRowState {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    mode,
    amount,
    clientRequestId: createIdempotencyKey(),
  };
}

export function QuickOrderPanel({
  role,
  customers,
  routes,
  products,
  customerPrices,
  loadingCustomerPrices = false,
  onCustomerChange,
  onCreateOrder,
  submitting = false,
}: QuickOrderPanelProps) {
  const canUseUpi = role === "owner" || role === "accountant";
  const today = todayIST();

  const walkInCustomer = useMemo(
    () => customers.find((c) => c.active && isWalkInCustomerName(c.name)) ?? null,
    [customers],
  );
  const linkedCustomers = useMemo(
    () => customers.filter((c) => c.active && !isWalkInCustomerName(c.name)),
    [customers],
  );
  const activeProducts = useMemo(
    () => products.filter((p) => p.active),
    [products],
  );

  const [customerMode, setCustomerMode] = useState<"walk-in" | "customer">(
    "customer",
  );
  const [selectedCustomerId, setSelectedCustomerId] = useState<number>(0);
  const [customerSearch, setCustomerSearch] = useState("");
  const [showCustomerList, setShowCustomerList] = useState(false);

  const [deliveryDate, setDeliveryDate] = useState<string>(today);
  const [notes, setNotes] = useState<string>("");

  const [cartItems, setCartItems] = useState<CartLine[]>([]);
  const [paymentRows, setPaymentRows] = useState<PaymentRowState[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState<QuickOrderSavedResult | null>(
    null,
  );

  const attemptIdRef = useRef<string>(createIdempotencyKey());

  const effectiveCustomer = useMemo(() => {
    if (customerMode === "walk-in") return walkInCustomer;
    return linkedCustomers.find((c) => c.id === selectedCustomerId) ?? null;
  }, [customerMode, walkInCustomer, linkedCustomers, selectedCustomerId]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return linkedCustomers;
    return linkedCustomers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.contact ?? "").toLowerCase().includes(q),
    );
  }, [linkedCustomers, customerSearch]);

  const cartLinesWithDetails = useMemo(() => {
    return cartItems
      .map((line) => {
        const product = activeProducts.find((p) => p.id === line.product_id);
        if (!product) return null;
        const resolved = resolveCustomerOrStandardPrice({
          productId: product.id,
          standardPrice: product.price,
          customerPrices:
            customerMode === "customer" && selectedCustomerId > 0
              ? customerPrices
              : [],
        });
        return {
          ...line,
          productName: product.name,
          unitPrice: resolved.unitPrice,
          isCustomerPrice: resolved.source === "customer",
          lineTotal: computeOrderLineTotal(line.qty, resolved.unitPrice),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [
    cartItems,
    activeProducts,
    customerMode,
    selectedCustomerId,
    customerPrices,
  ]);

  const orderTotal = useMemo(
    () =>
      computeOrderTotal(
        cartLinesWithDetails.map((l) => ({
          qty: l.qty,
          unitPrice: l.unitPrice,
        })),
      ),
    [cartLinesWithDetails],
  );

  const totalPieces = useMemo(
    () => cartLinesWithDetails.reduce((acc, l) => acc + l.qty, 0),
    [cartLinesWithDetails],
  );

  const paidTotal = useMemo(() => {
    let sum = 0;
    for (const row of paymentRows) {
      const val = Number(row.amount);
      if (Number.isFinite(val) && val > 0) sum += val;
    }
    return roundMoney(sum);
  }, [paymentRows]);

  const remainingBalance = roundMoney(Math.max(orderTotal - paidTotal, 0));

  const cartQtyByProduct = useMemo(() => {
    const map = new Map<number, number>();
    for (const item of cartItems) {
      map.set(item.product_id, item.qty);
    }
    return map;
  }, [cartItems]);

  const handleSelectMode = (nextMode: "walk-in" | "customer") => {
    setFormError(null);
    setCustomerMode(nextMode);
    if (nextMode === "walk-in") {
      setSelectedCustomerId(0);
      setDeliveryDate(today);
      setNotes("");
      setShowCustomerList(false);
      onCustomerChange?.(walkInCustomer?.id ?? 0);
    } else {
      setShowCustomerList(true);
    }
  };

  const handleSelectCustomer = (customer: CustomerRow) => {
    setFormError(null);
    setSelectedCustomerId(customer.id);
    setCustomerSearch(customer.name);
    setShowCustomerList(false);
    onCustomerChange?.(customer.id);
  };

  const handleAddTile = (productId: number) => {
    setFormError(null);
    setCartItems((prev) => {
      const idx = prev.findIndex((item) => item.product_id === productId);
      if (idx === -1) return [...prev, { product_id: productId, qty: 1 }];
      return prev.map((item, i) =>
        i === idx ? { ...item, qty: item.qty + 1 } : item,
      );
    });
  };

  const handleStepQty = (productId: number, delta: number) => {
    setFormError(null);
    setCartItems((prev) =>
      prev
        .map((item) =>
          item.product_id === productId
            ? { ...item, qty: item.qty + delta }
            : item,
        )
        .filter((item) => item.qty > 0),
    );
  };

  const handleSetQty = (productId: number, raw: string) => {
    setFormError(null);
    if (raw.trim() === "") {
      setCartItems((prev) =>
        prev.map((item) =>
          item.product_id === productId ? { ...item, qty: 0 } : item,
        ),
      );
      return;
    }
    const num = Math.max(0, Math.floor(Number(raw)));
    if (!Number.isFinite(num)) return;
    setCartItems((prev) =>
      prev.map((item) =>
        item.product_id === productId ? { ...item, qty: num } : item,
      ),
    );
  };

  const handleRemoveItem = (productId: number) => {
    setFormError(null);
    setCartItems((prev) =>
      prev.filter((item) => item.product_id !== productId),
    );
  };

  const handleFullCash = () => {
    setFormError(null);
    setPaymentRows([
      makePaymentRow("cash", orderTotal > 0 ? orderTotal.toFixed(2) : ""),
    ]);
  };

  const handleFullUpi = () => {
    if (!canUseUpi) return;
    setFormError(null);
    setPaymentRows([
      makePaymentRow("UPI", orderTotal > 0 ? orderTotal.toFixed(2) : ""),
    ]);
  };

  const handleSplitCashUpi = () => {
    if (!canUseUpi) return;
    setFormError(null);
    if (paymentRows.length === 1) {
      const first = paymentRows[0];
      const firstAmt = Number(first.amount || 0);
      if (firstAmt > 0 && firstAmt < orderTotal) {
        const rem = roundMoney(orderTotal - firstAmt);
        const secondMode: QuickOrderPaymentMode =
          first.mode === "cash" ? "UPI" : "cash";
        setPaymentRows([first, makePaymentRow(secondMode, rem.toFixed(2))]);
        return;
      }
    }
    setPaymentRows([makePaymentRow("cash", ""), makePaymentRow("UPI", "")]);
  };

  const handlePayLater = () => {
    setFormError(null);
    setPaymentRows([]);
  };

  const handlePaymentRowChange = (
    id: string,
    patch: Partial<Pick<PaymentRowState, "mode" | "amount">>,
  ) => {
    setFormError(null);
    setPaymentRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };

  const handleRemovePaymentRow = (id: string) => {
    setFormError(null);
    setPaymentRows((prev) => prev.filter((row) => row.id !== id));
  };

  const handleReset = () => {
    attemptIdRef.current = createIdempotencyKey();
    setCartItems([]);
    setPaymentRows([]);
    setNotes("");
    setDeliveryDate(today);
    setSelectedCustomerId(0);
    setCustomerSearch("");
    setShowCustomerList(false);
    setFormError(null);
    onCustomerChange?.(0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);

    if (!effectiveCustomer) {
      setFormError(
        customerMode === "walk-in"
          ? 'Shared "Walk-in Customer" record was not found. Create a customer named "Walk-in Customer" or select a linked customer.'
          : "Select a customer before creating the order.",
      );
      return;
    }

    const validItems = cartItems.filter((item) => item.qty > 0);
    const parsed = OrderFormSchema.safeParse({
      customer_id: effectiveCustomer.id,
      delivery_date: customerMode === "customer" ? deliveryDate : today,
      route_id:
        customerMode === "customer" ? (effectiveCustomer.route_id ?? null) : null,
      notes: customerMode === "customer" ? notes : "Walk-in order",
      items: validItems,
    });

    if (!parsed.success) {
      setFormError(
        parsed.error.issues[0]?.message ??
          "Check order items and details before saving.",
      );
      return;
    }

    const paymentSubmissions: QuickOrderPaymentSubmission[] = [];
    for (const row of paymentRows) {
      if (row.amount.trim() === "") continue;
      const amt = Number(row.amount);
      if (!Number.isFinite(amt) || amt <= 0) {
        setFormError("Payment amount must be greater than zero.");
        return;
      }
      if (row.mode === "UPI" && !canUseUpi) {
        setFormError("Sales role can record Cash payments only.");
        return;
      }
      paymentSubmissions.push({
        mode: row.mode,
        amount: roundMoney(amt),
        clientRequestId: row.clientRequestId,
      });
    }

    const sumPayments = roundMoney(
      paymentSubmissions.reduce((acc, p) => acc + p.amount, 0),
    );
    if (sumPayments > orderTotal) {
      setFormError(
        `Payments (${formatINR(sumPayments)}) cannot exceed order total (${formatINR(orderTotal)}).`,
      );
      return;
    }

    if (customerMode === "walk-in" && sumPayments !== orderTotal) {
      setFormError(
        `Walk-in orders must be paid in full (${formatINR(orderTotal)}).`,
      );
      return;
    }

    try {
      const result = await onCreateOrder(
        parsed.data,
        attemptIdRef.current,
        paymentSubmissions,
      );
      setLastSaved(result);
      handleReset();
    } catch (err) {
      // Keep attemptIdRef unchanged on failure so retries reuse client_request_id
      setFormError(
        err instanceof Error ? err.message : "Could not create order.",
      );
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="space-y-4 pb-8"
      noValidate
    >
      {lastSaved ? (
        <div
          role="status"
          className={cn(
            "flex flex-col justify-between gap-3 rounded-lg border p-4 sm:flex-row sm:items-center",
            lastSaved.paymentError
              ? "border-amber-300 bg-amber-50 text-amber-950"
              : "border-emerald-300 bg-emerald-50 text-emerald-950",
          )}
        >
          <div className="flex items-start gap-2.5">
            {lastSaved.paymentError ? (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
            )}
            <div className="text-sm">
              <p className="font-semibold">
                Order #{lastSaved.orderId} saved for {lastSaved.customerName} (
                {formatINR(lastSaved.total)})
                {lastSaved.paidAmount > 0
                  ? ` · Paid ${formatINR(lastSaved.paidAmount)}`
                  : ""}
              </p>
              {lastSaved.paymentError ? (
                <p className="mt-0.5 text-xs text-amber-900">
                  Payment was not saved: {lastSaved.paymentError}. Record it in{" "}
                  <Link to="/payments" className="underline">
                    Payments
                  </Link>
                  .
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to={`/orders/${lastSaved.orderId}`}
              className="inline-flex min-h-[44px] items-center rounded-md border border-current/20 bg-white px-3.5 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50"
            >
              View Order #{lastSaved.orderId}
            </Link>
            <button
              type="button"
              onClick={() => setLastSaved(null)}
              className="inline-flex min-h-[44px] items-center rounded-md px-3 py-2 text-xs font-medium hover:bg-black/5"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left: Product Tile Grid */}
        <section
          aria-label="Product tiles"
          className="rounded-xl border border-stone-200 bg-white p-4 lg:col-span-7"
        >
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-5 w-5 text-amber-700" />
              <h3 className="text-base font-semibold text-stone-900">
                Tap Products to Add
              </h3>
            </div>
            {loadingCustomerPrices ? (
              <span className="text-xs text-stone-500">
                Updating customer prices...
              </span>
            ) : null}
          </div>

          {activeProducts.length === 0 ? (
            <p className="py-10 text-center text-sm text-stone-500">
              No active products available.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {activeProducts.map((product) => {
                const resolved = resolveCustomerOrStandardPrice({
                  productId: product.id,
                  standardPrice: product.price,
                  customerPrices:
                    customerMode === "customer" && selectedCustomerId > 0
                      ? customerPrices
                      : [],
                });
                const qtyInCart = cartQtyByProduct.get(product.id) ?? 0;

                return (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => handleAddTile(product.id)}
                    className={cn(
                      "relative flex min-h-[84px] flex-col items-start justify-between rounded-lg border p-3 text-left transition active:scale-[0.98]",
                      qtyInCart > 0
                        ? "border-amber-600 bg-amber-50 ring-1 ring-amber-600"
                        : "border-stone-200 bg-stone-50 hover:border-amber-400 hover:bg-amber-50/40",
                    )}
                  >
                    <span className="pr-7 text-sm font-semibold text-stone-900">
                      {product.name}
                    </span>
                    <div className="mt-2 flex w-full items-center justify-between">
                      <span className="text-sm font-bold text-amber-800">
                        {formatINR(resolved.unitPrice)}
                      </span>
                      {resolved.source === "customer" ? (
                        <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950">
                          Custom
                        </span>
                      ) : null}
                    </div>
                    {qtyInCart > 0 ? (
                      <span className="absolute top-2 right-2 flex h-6 min-w-[24px] items-center justify-center rounded-full bg-amber-700 px-1.5 text-xs font-bold text-white">
                        {qtyInCart}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Customer, Order Details, Cart & Payment */}
        <section
          aria-label="Order summary and checkout"
          className="flex flex-col gap-4 rounded-xl border border-stone-200 bg-white p-4 lg:col-span-5"
        >
          {/* Customer Type Toggle */}
          <div>
            <p className="mb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase">
              Customer
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={customerMode === "walk-in"}
                onClick={() => handleSelectMode("walk-in")}
                className={cn(
                  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition",
                  customerMode === "walk-in"
                    ? "border-amber-700 bg-amber-700 text-white"
                    : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50",
                )}
              >
                <User className="h-4 w-4" />
                Walk-in
              </button>
              <button
                type="button"
                aria-pressed={customerMode === "customer"}
                onClick={() => handleSelectMode("customer")}
                className={cn(
                  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition",
                  customerMode === "customer"
                    ? "border-amber-700 bg-amber-700 text-white"
                    : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50",
                )}
              >
                <UserCheck className="h-4 w-4" />
                Linked Customer
              </button>
            </div>
          </div>

          {customerMode === "walk-in" ? (
            <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600">
              {walkInCustomer ? (
                <>
                  Saves as an order under{" "}
                  <strong className="text-stone-900">Walk-in Customer</strong>.
                  Full payment is required on save.
                </>
              ) : (
                <span className="text-red-700">
                  No active &quot;Walk-in Customer&quot; record found in
                  Customers. Please create one or apply migration 013.
                </span>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Searchable Customer Picker */}
              <div className="relative">
                <label
                  htmlFor="quick-order-customer-search"
                  className="mb-1 block text-xs font-medium text-stone-700"
                >
                  Select Customer *
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-stone-400" />
                  <input
                    id="quick-order-customer-search"
                    type="text"
                    value={customerSearch}
                    onFocus={() => setShowCustomerList(true)}
                    onChange={(e) => {
                      setCustomerSearch(e.target.value);
                      setShowCustomerList(true);
                      if (selectedCustomerId > 0) {
                        setSelectedCustomerId(0);
                        onCustomerChange?.(0);
                      }
                    }}
                    placeholder="Search customer by name or phone..."
                    className="min-h-[44px] w-full rounded-lg border border-stone-300 bg-white py-2 pr-3 pl-9 text-sm focus:border-amber-600 focus:outline-none"
                  />
                </div>
                {showCustomerList ? (
                  <div className="absolute z-20 mt-1 max-h-52 w-full overflow-y-auto rounded-lg border border-stone-200 bg-white shadow-lg">
                    {filteredCustomers.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-stone-500">
                        No matching customers found.
                      </p>
                    ) : (
                      filteredCustomers.map((cust) => (
                        <button
                          key={cust.id}
                          type="button"
                          onClick={() => handleSelectCustomer(cust)}
                          className={cn(
                            "flex min-h-[44px] w-full items-center justify-between border-b border-stone-100 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-amber-50",
                            cust.id === selectedCustomerId && "bg-amber-50",
                          )}
                        >
                          <span className="font-medium text-stone-900">
                            {cust.name}
                          </span>
                          {cust.contact ? (
                            <span className="text-xs text-stone-500">
                              {cust.contact}
                            </span>
                          ) : null}
                        </button>
                      ))
                    )}
                  </div>
                ) : null}
              </div>

              {/* Order-specific fields shown when a linked customer is selected */}
              {effectiveCustomer ? (
                <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/40 p-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="quick-order-delivery-date"
                        className="mb-1 block text-xs font-medium text-stone-700"
                      >
                        Delivery Date *
                      </label>
                      <input
                        id="quick-order-delivery-date"
                        type="date"
                        value={deliveryDate}
                        onChange={(e) => setDeliveryDate(e.target.value)}
                        className="min-h-[44px] w-full rounded-md border border-stone-300 bg-white px-2.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="quick-order-route"
                        className="mb-1 block text-xs font-medium text-stone-700"
                      >
                        Route
                      </label>
                      <select
                        id="quick-order-route"
                        value={
                          effectiveCustomer.route_id
                            ? String(effectiveCustomer.route_id)
                            : ""
                        }
                        disabled
                        aria-readonly="true"
                        className="min-h-[44px] w-full cursor-not-allowed rounded-md border border-stone-200 bg-stone-100 px-2.5 py-2 text-sm text-stone-700"
                      >
                        <option value="">No route assigned</option>
                        {routes.map((route) => (
                          <option key={route.id} value={String(route.id)}>
                            {route.name}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-[11px] text-stone-500">
                        Set from the customer profile. Edit the customer to
                        change it.
                      </p>
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="quick-order-notes"
                      className="mb-1 block text-xs font-medium text-stone-700"
                    >
                      Order Notes
                    </label>
                    <input
                      id="quick-order-notes"
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      maxLength={500}
                      placeholder="Optional delivery instructions..."
                      className="min-h-[44px] w-full rounded-md border border-stone-300 bg-white px-2.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
                    />
                  </div>
                  <CreditLimitWarningPlaceholder
                    customerId={effectiveCustomer.id}
                    customerName={effectiveCustomer.name}
                    creditLimit={effectiveCustomer.credit_limit}
                    orderTotal={remainingBalance}
                  />
                </div>
              ) : null}
            </div>
          )}

          {/* Cart Lines */}
          <div className="space-y-2 border-t border-stone-200 pt-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
                Order Items ({totalPieces} pcs)
              </p>
              {cartLinesWithDetails.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setCartItems([])}
                  className="text-xs font-medium text-red-700 hover:underline"
                >
                  Clear
                </button>
              ) : null}
            </div>

            {cartLinesWithDetails.length === 0 ? (
              <p className="rounded-lg border border-dashed border-stone-200 py-6 text-center text-xs text-stone-500">
                Tap a product tile to add items.
              </p>
            ) : (
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {cartLinesWithDetails.map((line) => (
                  <div
                    key={line.product_id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 p-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-stone-900">
                        {line.productName}
                      </p>
                      <p className="text-xs text-stone-500">
                        {formatINR(line.unitPrice)} × {line.qty} ={" "}
                        <span className="font-semibold text-stone-800">
                          {formatINR(line.lineTotal)}
                        </span>
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Decrease ${line.productName} quantity`}
                        onClick={() => handleStepQty(line.product_id, -1)}
                        className="flex h-10 w-10 items-center justify-center rounded-md border border-stone-300 bg-white text-stone-700 hover:bg-stone-100"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        aria-label={`${line.productName} quantity`}
                        value={line.qty === 0 ? "" : line.qty}
                        onChange={(e) =>
                          handleSetQty(line.product_id, e.target.value)
                        }
                        className="h-10 w-14 rounded-md border border-stone-300 bg-white text-center text-sm font-semibold"
                      />
                      <button
                        type="button"
                        aria-label={`Increase ${line.productName} quantity`}
                        onClick={() => handleStepQty(line.product_id, 1)}
                        className="flex h-10 w-10 items-center justify-center rounded-md border border-stone-300 bg-white text-stone-700 hover:bg-stone-100"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${line.productName}`}
                        onClick={() => handleRemoveItem(line.product_id)}
                        className="flex h-10 w-10 items-center justify-center rounded-md text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Quick Payment Section */}
          <div className="space-y-2 border-t border-stone-200 pt-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
                Payment (Optional for Linked)
              </p>
              {!canUseUpi ? (
                <span className="text-[11px] text-stone-500">
                  Sales: Cash only
                </span>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                onClick={handleFullCash}
                className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
              >
                <Banknote className="h-3.5 w-3.5" />
                Cash
              </button>
              {canUseUpi ? (
                <>
                  <button
                    type="button"
                    onClick={handleFullUpi}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 text-xs font-semibold text-sky-900 hover:bg-sky-100"
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    UPI
                  </button>
                  <button
                    type="button"
                    onClick={handleSplitCashUpi}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-md border border-stone-300 bg-stone-50 px-2 text-xs font-semibold text-stone-800 hover:bg-stone-100"
                  >
                    <Split className="h-3.5 w-3.5" />
                    Split
                  </button>
                </>
              ) : null}
              {customerMode === "customer" ? (
                <button
                  type="button"
                  onClick={handlePayLater}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-amber-300 bg-amber-50 px-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Pay Later
                </button>
              ) : null}
            </div>

            {paymentRows.length > 0 ? (
              <div className="space-y-2 pt-1">
                {paymentRows.map((row) => (
                  <div key={row.id} className="flex items-center gap-2">
                    <select
                      aria-label="Payment mode"
                      value={row.mode}
                      onChange={(e) =>
                        handlePaymentRowChange(row.id, {
                          mode: e.target.value as QuickOrderPaymentMode,
                        })
                      }
                      className="min-h-[44px] w-28 rounded-md border border-stone-300 bg-white px-2 text-sm"
                    >
                      <option value="cash">Cash</option>
                      {canUseUpi ? <option value="UPI">UPI</option> : null}
                    </select>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      aria-label="Payment amount"
                      value={row.amount}
                      onChange={(e) =>
                        handlePaymentRowChange(row.id, {
                          amount: e.target.value,
                        })
                      }
                      placeholder="0.00"
                      className="min-h-[44px] flex-1 rounded-md border border-stone-300 bg-white px-3 text-sm font-medium"
                    />
                    <button
                      type="button"
                      aria-label="Remove payment row"
                      onClick={() => handleRemovePaymentRow(row.id)}
                      className="flex h-11 w-11 items-center justify-center rounded-md text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Totals & Submit */}
          <div className="space-y-3 border-t border-stone-200 pt-3">
            <div className="space-y-1 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-stone-600">Order Total</span>
                <span className="text-lg font-bold text-stone-900">
                  {formatINR(orderTotal)}
                </span>
              </div>
              {paidTotal > 0 ? (
                <div className="flex items-center justify-between text-xs text-emerald-700">
                  <span>Paying Now</span>
                  <span className="font-semibold">{formatINR(paidTotal)}</span>
                </div>
              ) : null}
              {remainingBalance > 0 && orderTotal > 0 ? (
                <div className="flex items-center justify-between text-xs text-amber-800">
                  <span>Balance Due</span>
                  <span className="font-semibold">
                    {formatINR(remainingBalance)}
                  </span>
                </div>
              ) : null}
            </div>

            {formError ? (
              <div
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
              >
                {formError}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={submitting || cartLinesWithDetails.length === 0}
              className="inline-flex min-h-[48px] w-full items-center justify-center rounded-lg bg-amber-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? "Saving Order..." : "Create Order"}
            </button>
          </div>
        </section>
      </div>
    </form>
  );
}
