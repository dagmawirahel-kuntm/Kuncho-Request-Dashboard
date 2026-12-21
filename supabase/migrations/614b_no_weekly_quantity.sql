-- Piece work is recorded on the PM's day sheet only (since 26 Oct); the weekly sheet reads it.
DROP FUNCTION IF EXISTS public.record_labour_week_quantity(uuid, uuid, date, numeric);
