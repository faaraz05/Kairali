-- Add cost_per_piece column to public.products for tracking cost of creating a product per piece.

alter table public.products
  add column cost_per_piece numeric(12,2) not null default 0 check (cost_per_piece >= 0);
