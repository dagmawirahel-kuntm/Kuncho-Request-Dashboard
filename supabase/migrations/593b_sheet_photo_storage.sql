-- 593b: photos and scans of the paper sheets. Whoever writes overtime sheets
-- can put the paper in overtime-sheets/; whoever keeps attendance can put
-- the signed sign-in pages in attendance-sheets/. Nothing else in the
-- staff-documents bucket opens up.
DROP POLICY IF EXISTS staff_docs_sheet_photos_insert ON storage.objects;
CREATE POLICY staff_docs_sheet_photos_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'staff-documents' AND (
    (name LIKE 'overtime-sheets/%' AND public.can_file_overtime())
    OR (name LIKE 'attendance-sheets/%' AND public.att_can_manage())));
DROP POLICY IF EXISTS staff_docs_sheet_photos_select ON storage.objects;
CREATE POLICY staff_docs_sheet_photos_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'staff-documents' AND (
    (name LIKE 'overtime-sheets/%' AND (public.can_file_overtime() OR public.can_see_all_overtime()))
    OR (name LIKE 'attendance-sheets/%' AND public.att_can_manage())));
