// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CustomerPriceRow,
  CustomerRow,
  ProductRow,
  RouteRow,
} from "./api";
import { QuickOrderPanel } from "./QuickOrderPanel";

afterEach(() => {
  cleanup();
});

const routes: RouteRow[] = [
  {
    id: 1,
    name: "North Route",
    active: true,
    created_at: "",
    updated_at: "",
  },
  {
    id: 2,
    name: "South Route",
    active: true,
    created_at: "",
    updated_at: "",
  },
];

const customers: CustomerRow[] = [
  {
    id: 99,
    name: "Walk-in Customer",
    type: "retailer",
    contact: null,
    delivery_address: null,
    route_id: null,
    gst_no: null,
    payment_terms: "Immediate",
    credit_limit: 0,
    opening_bal: 0,
    active: true,
    created_at: "",
    updated_at: "",
  },
  {
    id: 10,
    name: "Hotel Sagar",
    type: "hotel",
    contact: "9876543210",
    delivery_address: "MG Road",
    route_id: 1,
    gst_no: null,
    payment_terms: "Net 7",
    credit_limit: 5000,
    opening_bal: 0,
    active: true,
    created_at: "",
    updated_at: "",
  },
];

const products: ProductRow[] = [
  {
    id: 1,
    name: "Chapathi",
    price: 6,
    cost_per_piece: 2.5,
    recyclable: true,
    shelf_life_days: 3,
    active: true,
    created_at: "",
    updated_at: "",
  },
  {
    id: 2,
    name: "Appam",
    price: 7,
    cost_per_piece: 3,
    recyclable: false,
    shelf_life_days: 2,
    active: true,
    created_at: "",
    updated_at: "",
  },
];

const customerPrices: CustomerPriceRow[] = [
  {
    id: 1,
    customer_id: 10,
    product_id: 1,
    price: 5.5,
    active: true,
    created_at: "",
    updated_at: "",
  },
];

describe("QuickOrderPanel (POS UI in Orders)", () => {
  it("reveals route, delivery date, and notes when a linked customer is selected and uses custom pricing", async () => {
    const onCreateOrder = vi.fn().mockResolvedValue({
      orderId: 501,
      customerName: "Hotel Sagar",
      total: 11,
      paidAmount: 0,
    });

    render(
      <MemoryRouter>
        <QuickOrderPanel
          role="owner"
          customers={customers}
          routes={routes}
          products={products}
          customerPrices={customerPrices}
          onCreateOrder={onCreateOrder}
        />
      </MemoryRouter>,
    );

    // Search and select linked customer
    const search = screen.getByLabelText(/Select Customer/i);
    fireEvent.focus(search);
    fireEvent.click(screen.getByRole("button", { name: /Hotel Sagar/i }));

    // Order fields appear inline with customer's default route auto-selected and locked
    expect(screen.getByLabelText(/Delivery Date/i)).toBeTruthy();
    const routeSelect = screen.getByLabelText(/Route/i) as HTMLSelectElement;
    expect(routeSelect.value).toBe("1");
    expect(routeSelect.disabled).toBe(true);
    expect(
      screen.getByText(/Edit the customer to change it/i),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Order Notes/i), {
      target: { value: "Deliver before 7am" },
    });

    // Tap Chapathi twice (custom price ₹5.50 -> ₹11.00)
    const chapathiTile = screen.getByRole("button", { name: /Chapathi/i });
    fireEvent.click(chapathiTile);
    fireEvent.click(chapathiTile);

    expect(screen.getAllByText(/₹11\.00/).length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole("button", { name: "Create Order" }));

    await waitFor(() => {
      expect(onCreateOrder).toHaveBeenCalledTimes(1);
    });

    const [values, requestId, payments] = onCreateOrder.mock.calls[0];
    expect(values.customer_id).toBe(10);
    expect(values.route_id).toBe(1);
    expect(values.notes).toBe("Deliver before 7am");
    expect(values.items).toEqual([{ product_id: 1, qty: 2 }]);
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(payments).toEqual([]);

    expect(await screen.findByText(/Order #501 saved/i)).toBeTruthy();
  });

  it("uses shared Walk-in Customer and requires full payment on save", async () => {
    const onCreateOrder = vi.fn().mockResolvedValue({
      orderId: 502,
      customerName: "Walk-in Customer",
      total: 7,
      paidAmount: 7,
    });

    render(
      <MemoryRouter>
        <QuickOrderPanel
          role="accountant"
          customers={customers}
          routes={routes}
          products={products}
          customerPrices={[]}
          onCreateOrder={onCreateOrder}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Walk-in" }));
    fireEvent.click(screen.getByRole("button", { name: /Appam/i }));

    // Trying to submit without payment should block walk-in order
    fireEvent.click(screen.getByRole("button", { name: "Create Order" }));
    expect(
      await screen.findByText(/Walk-in orders must be paid in full/i),
    ).toBeTruthy();
    expect(onCreateOrder).not.toHaveBeenCalled();

    // Tap Cash quick button -> fills ₹7.00
    fireEvent.click(screen.getByRole("button", { name: "Cash" }));
    fireEvent.click(screen.getByRole("button", { name: "Create Order" }));

    await waitFor(() => {
      expect(onCreateOrder).toHaveBeenCalledTimes(1);
    });

    const [values, , payments] = onCreateOrder.mock.calls[0];
    expect(values.customer_id).toBe(99);
    expect(values.items).toEqual([{ product_id: 2, qty: 1 }]);
    expect(payments).toHaveLength(1);
    expect(payments[0].mode).toBe("cash");
    expect(payments[0].amount).toBe(7);
  });

  it("restricts Sales role to Cash payment only (hides UPI and Split)", () => {
    render(
      <MemoryRouter>
        <QuickOrderPanel
          role="sales"
          customers={customers}
          routes={routes}
          products={products}
          customerPrices={[]}
          onCreateOrder={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "Cash" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "UPI" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Split" })).toBeNull();
  });

  it("reuses the same client_request_id across retries after failure", async () => {
    const onCreateOrder = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network glitch"))
      .mockResolvedValueOnce({
        orderId: 503,
        customerName: "Walk-in Customer",
        total: 6,
        paidAmount: 6,
      });

    render(
      <MemoryRouter>
        <QuickOrderPanel
          role="owner"
          customers={customers}
          routes={routes}
          products={products}
          customerPrices={[]}
          onCreateOrder={onCreateOrder}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Walk-in" }));
    fireEvent.click(screen.getByRole("button", { name: /Chapathi/i }));
    fireEvent.click(screen.getByRole("button", { name: "Cash" }));

    fireEvent.click(screen.getByRole("button", { name: "Create Order" }));
    expect(await screen.findByText(/Network glitch/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Create Order" }));
    await waitFor(() => {
      expect(onCreateOrder).toHaveBeenCalledTimes(2);
    });

    expect(onCreateOrder.mock.calls[0][1]).toBe(onCreateOrder.mock.calls[1][1]);
  });
});
