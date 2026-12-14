-- A wrong or unreadable photo of a sign-in sheet can be removed (and
-- replaced) by whoever keeps attendance, not only HR and admin. Only the
-- sign-in sheet folder; other staff documents keep their HR-only rule.
CREATE POLICY staff_docs_sheet_photos_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'staff-documents' AND name LIKE 'attendance-sheets/%' AND att_can_manage());
