-- 591b: the trip lookup runs with the database's rights: whoever records the
-- loaders may not be able to read every transport job.
ALTER FUNCTION tg_loader_sheet_from_trip() SECURITY DEFINER;
