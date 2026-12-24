import { describe, expect, it } from "vitest";
import { calculateEstimatedMargin, calculateRecipeCost } from "./cost";

describe("calculateRecipeCost", () => {
  it("computes line and total cost per 500 pieces when all rates are present", () => {
    const summary = calculateRecipeCost(
      [
        {
          material_id: 1,
          material_name: "Atta",
          unit: "kg",
          qty_per_500_pieces: 17.5,
        },
        {
          material_id: 2,
          material_name: "Ghee",
          unit: "kg",
          qty_per_500_pieces: 1.25,
        },
      ],
      { 1: 42, 2: 600 },
    );

    expect(summary.has_items).toBe(true);
    expect(summary.is_complete).toBe(true);
    expect(summary.missing_rate_material_ids).toEqual([]);
    expect(summary.lines).toEqual([
      {
        material_id: 1,
        material_name: "Atta",
        unit: "kg",
        qty_per_500_pieces: 17.5,
        rate: 42,
        cost_per_500_pieces: 735,
        missing_rate: false,
      },
      {
        material_id: 2,
        material_name: "Ghee",
        unit: "kg",
        qty_per_500_pieces: 1.25,
        rate: 600,
        cost_per_500_pieces: 750,
        missing_rate: false,
      },
    ]);
    expect(summary.known_cost_per_500_pieces).toBe(1485);
    expect(summary.total_cost_per_500_pieces).toBe(1485);
    expect(summary.cost_per_piece).toBe(2.97);
  });

  it("supports Map rate lookup and treats rate 0 as known", () => {
    const rateMap = new Map<number, number | null>([
      [1, 40],
      [2, 0],
    ]);
    const summary = calculateRecipeCost(
      [
        { material_id: 1, qty_per_500_pieces: 10 },
        { material_id: 2, qty_per_500_pieces: 25 },
      ],
      rateMap,
    );

    expect(summary.is_complete).toBe(true);
    expect(summary.total_cost_per_500_pieces).toBe(400);
    expect(summary.lines[1].missing_rate).toBe(false);
    expect(summary.lines[1].cost_per_500_pieces).toBe(0);
  });

  it("flags missing rates clearly and leaves total cost null", () => {
    const summary = calculateRecipeCost(
      [
        { material_id: 1, qty_per_500_pieces: 10 },
        { material_id: 3, qty_per_500_pieces: 2.5 },
      ],
      { 1: 50, 3: null },
    );

    expect(summary.has_items).toBe(true);
    expect(summary.is_complete).toBe(false);
    expect(summary.missing_rate_material_ids).toEqual([3]);
    expect(summary.known_cost_per_500_pieces).toBe(500);
    expect(summary.total_cost_per_500_pieces).toBeNull();
    expect(summary.cost_per_piece).toBeNull();
    expect(summary.lines[1].missing_rate).toBe(true);
    expect(summary.lines[1].cost_per_500_pieces).toBeNull();
  });

  it("handles empty recipe items safely", () => {
    const summary = calculateRecipeCost([], {});
    expect(summary.has_items).toBe(false);
    expect(summary.is_complete).toBe(false);
    expect(summary.total_cost_per_500_pieces).toBeNull();
    expect(summary.known_cost_per_500_pieces).toBe(0);
  });
});

describe("calculateEstimatedMargin", () => {
  it("computes margin per 500 pieces, per piece, and percentage", () => {
    const cost = calculateRecipeCost(
      [{ material_id: 1, qty_per_500_pieces: 20 }],
      { 1: 50 },
    );
    const margin = calculateEstimatedMargin(5, cost);

    expect(margin.is_complete).toBe(true);
    expect(margin.revenue_per_500_pieces).toBe(2500);
    expect(margin.total_cost_per_500_pieces).toBe(1000);
    expect(margin.estimated_margin_per_500_pieces).toBe(1500);
    expect(margin.estimated_margin_per_piece).toBe(3);
    expect(margin.estimated_margin_pct).toBe(60);
  });

  it("handles negative margin when cost exceeds selling price", () => {
    const cost = calculateRecipeCost(
      [{ material_id: 1, qty_per_500_pieces: 50 }],
      { 1: 60 },
    );
    const margin = calculateEstimatedMargin(5, cost);

    expect(margin.estimated_margin_per_500_pieces).toBe(-500);
    expect(margin.estimated_margin_per_piece).toBe(-1);
    expect(margin.estimated_margin_pct).toBe(-20);
  });

  it("avoids division by zero when product price is 0", () => {
    const cost = calculateRecipeCost(
      [{ material_id: 1, qty_per_500_pieces: 10 }],
      { 1: 25 },
    );
    const margin = calculateEstimatedMargin(0, cost);

    expect(margin.is_complete).toBe(true);
    expect(margin.estimated_margin_per_500_pieces).toBe(-250);
    expect(margin.estimated_margin_pct).toBeNull();
  });

  it("returns null margin values when recipe cost is incomplete", () => {
    const cost = calculateRecipeCost(
      [{ material_id: 1, qty_per_500_pieces: 10 }],
      {},
    );
    const margin = calculateEstimatedMargin(6, cost);

    expect(margin.is_complete).toBe(false);
    expect(margin.revenue_per_500_pieces).toBe(3000);
    expect(margin.estimated_margin_per_500_pieces).toBeNull();
    expect(margin.estimated_margin_per_piece).toBeNull();
    expect(margin.estimated_margin_pct).toBeNull();
    expect(margin.missing_rate_material_ids).toEqual([1]);
  });
});
