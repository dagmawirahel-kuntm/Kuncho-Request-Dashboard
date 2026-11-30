-- A pay request's piece-work line rounded quantities to whole numbers:
-- to_char's 'FM…0.##' drops the decimals, so 15.5 m of skirting printed as
-- "16 m" and 161.67 m² of plaster as "162 m²" while the amount was right.
-- They now keep up to two decimals (and no trailing dot on whole numbers).

DO $mig$
DECLARE v_old text; v_new text;
BEGIN
  v_old := pg_get_functiondef('public.labour_pay_request_lines(uuid)'::regprocedure);
  v_new := replace(v_old, 'trim(to_char(days_worked, ''FM999,999,990.##''))', 'rtrim(to_char(days_worked, ''FM999,999,990.99''), ''.'')');
  v_new := replace(v_new, 'trim(to_char(days_worked, ''FM990.##''))', 'rtrim(to_char(days_worked, ''FM990.99''), ''.'')');
  IF v_new = v_old OR v_new LIKE '%.##%' THEN RAISE EXCEPTION 'labour_pay_request_lines: anchors not found'; END IF;
  EXECUTE v_new;
END $mig$;
