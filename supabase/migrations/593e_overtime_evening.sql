-- 593e: Evening on the overtime sheet (after work ends, until 22:00);
-- Morning is now only before work starts.
ALTER TABLE overtime_lines DROP CONSTRAINT IF EXISTS overtime_lines_kinds_check;
ALTER TABLE overtime_lines ADD CONSTRAINT overtime_lines_kinds_check
  CHECK (kinds <@ ARRAY['morning', 'evening', 'night', 'sunday', 'holiday']::text[]);
