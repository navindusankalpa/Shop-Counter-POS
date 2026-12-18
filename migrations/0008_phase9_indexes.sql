-- Indexes for the date windows used by reports, exports and the dashboard.
-- Without them a year of returns and cash or stock movements is read in full each time.
CREATE INDEX returns_created_at_idx ON returns (created_at);
CREATE INDEX returns_sale_cancel_idx ON returns (sale_id, cancels_sale);
CREATE INDEX return_lines_return_idx ON return_lines (return_id);
CREATE INDEX return_lines_sale_line_idx ON return_lines (sale_line_id);
CREATE INDEX cash_movements_at_idx ON cash_movements (at);
CREATE INDEX stock_movements_at_idx ON stock_movements (at);
