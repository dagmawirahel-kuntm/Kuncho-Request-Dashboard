-- 572: the area a trip point is in is looked up once per spot, by the
-- place-name edge function: Google's reverse geocoding when its key is set,
-- else OpenStreetMap. Answers are kept here so a spot is never paid for twice.
SET search_path TO public;

CREATE TABLE IF NOT EXISTS public.geo_area_cache (
  key text PRIMARY KEY,                 -- "9.0123,38.7456" (4 decimals, about 11 m)
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  label text NOT NULL,
  source text NOT NULL,                 -- google | openstreetmap
  looked_up_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.geo_area_cache IS 'Names of spots from reverse geocoding, one lookup per spot (572). Written by the place-name edge function only.';
ALTER TABLE public.geo_area_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.geo_area_cache FROM anon, authenticated;
