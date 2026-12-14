-- 593b's sheet-photo storage policies call att_can_manage(), but signed-in
-- users could not execute it, and Postgres checks EXECUTE on every function in
-- an RLS expression, so every storage upload/read by app users failed.
-- The function only reports the caller's own role; safe to expose.
GRANT EXECUTE ON FUNCTION public.att_can_manage() TO authenticated;
