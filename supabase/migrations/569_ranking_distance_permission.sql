-- 569: Find a driver returned "permission denied" for everyone signed in.
--
-- dispatch_candidates (566) and transport_stand_coverage run as the caller
-- and measure distance with att_distance_m, which only postgres and the
-- service role could execute. Tested as the database owner the ranking
-- worked; from the dispatch board every call failed with 403. The function
-- is pure arithmetic (great-circle distance between two points) and reads
-- nothing, so signed-in users may call it. Not granted to anon: the one
-- no-sign-in path that needs it, driver_set_base, runs as its owner.
GRANT EXECUTE ON FUNCTION public.att_distance_m(double precision, double precision, double precision, double precision) TO authenticated;
