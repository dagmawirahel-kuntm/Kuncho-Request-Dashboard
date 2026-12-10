-- 588b: repair the vendors whose several bank accounts had been typed into the
-- one box. Re-saving them in 587 ran tidy_vendor_record, which strips all
-- whitespace from bank_account, so the line breaks between their numbers were
-- lost before 588 could split them (Fifila and Fusion were already run
-- together before today). Their accounts are rebuilt here from the text as it
-- was, each as its own account. They were all checked as one box, so each
-- account keeps that check. Primary: the one marked with an arrow, else the
-- first one listed.

ALTER TABLE vendors DISABLE TRIGGER trg_enforce_vendor_maker_checker;
ALTER TABLE vendors DISABLE TRIGGER set_updated_at;

DO $fix$
DECLARE
  r record;
  v vendors;
  prim text;
BEGIN
  PERFORM set_config('kuncho.vba_sync', 'on', true);
  FOR r IN
    SELECT * FROM (VALUES
      ('05aa6055-8611-453d-828b-7780ca27683d'::uuid, 'CBE -1000295174955 | 01304115416200 | 0027005002001 | COOP -1000002009807',
        '[["1000295174955","Commercial Bank of Ethiopia",null],["01304115416200",null,null],["0027005002001",null,null],["1000002009807","COOP",null]]'::jsonb),
      ('a0794b1e-5a09-4c22-91bd-fdf379e102b8'::uuid, 'ADDIS 0280537903203001 | NIB 7000060012771 | ZEMEN 1264110926991015 | ABYSSINIA 224388055 | DASHEN 0129843004011 | SIINQEE 1084440251218 | AWASH 013041565683500 | HIBERT 1461815070903010 | ANBESA 0011290513914 | BERHAN 2501270170522 | CBE 1000640765473',
        '[["0280537903203001","Addis Bank S.C.",null],["7000060012771","Nib International Bank",null],["1264110926991015","ZMNBNK",null],["224388055","BOA",null],["0129843004011","Dashen Bank",null],["1084440251218","Siinqee Bank",null],["013041565683500","AWBNK",null],["1461815070903010","Hibret Bank",null],["0011290513914","Anbesa Bank",null],["2501270170522","Berhan International Bank",null],["1000640765473","Commercial Bank of Ethiopia",null]]'::jsonb),
      ('65c10b14-b5f4-48f3-af21-1c8541581854'::uuid, '1000549578857 (personal) | 146119317 (BOA CA)',
        '[["1000549578857","Commercial Bank of Ethiopia","personal"],["146119317","BOA","CA"]]'::jsonb),
      ('6d2c573a-5061-4809-bbcb-500a44c08ab0'::uuid, '1000004654057 | 1000485312017',
        '[["1000004654057","Commercial Bank of Ethiopia",null],["1000485312017","Commercial Bank of Ethiopia",null]]'::jsonb),
      ('1cae4e05-f7a1-47d9-a266-be02071f0c69'::uuid, '1000355624866 1000061070307 <-',
        '[["1000061070307","Commercial Bank of Ethiopia","marked as the one to use"],["1000355624866","Commercial Bank of Ethiopia",null]]'::jsonb),
      ('9b10b711-4acc-4145-808a-f8a0f70a0ebe'::uuid, '- NEW ACCOUNT 1000654783148 1000635207756',
        '[["1000654783148","Commercial Bank of Ethiopia","new account"],["1000635207756","Commercial Bank of Ethiopia",null]]'::jsonb)
    ) AS t(vendor_id, original, accts)
  LOOP
    SELECT * INTO v FROM vendors WHERE id = r.vendor_id;
    CONTINUE WHEN NOT FOUND;
    DELETE FROM vendor_bank_accounts WHERE vendor_id = r.vendor_id;
    prim := r.accts->0->>0;
    INSERT INTO vendor_bank_accounts (vendor_id, account_number, bank_id, label, is_primary, verification_status,
                                      entered_by, entered_at, verified_by, verified_at, created_at)
    SELECT r.vendor_id, a->>0, (SELECT id FROM accounts WHERE account_name = a->>1), a->>2, (a->>0) = prim,
           v.verification_status, v.entered_by, v.entered_at, v.verified_by, v.verified_at, COALESCE(v.entered_at, v.created_at)
      FROM jsonb_array_elements(r.accts) a;
    UPDATE vendors SET
      bank_account = prim,
      bank_id = (SELECT bank_id FROM vendor_bank_accounts WHERE vendor_id = r.vendor_id AND account_number = prim),
      notes = concat_ws(E'\n',
                NULLIF(regexp_replace(COALESCE(notes, ''), '\n?Bank accounts were typed together \([^\n]*\); split into separate accounts on [0-9-]+\.', '', 'g'), ''),
                'Bank accounts were typed together (' || r.original || '); split into separate accounts on ' || CURRENT_DATE || '.')
     WHERE id = r.vendor_id;
  END LOOP;
  PERFORM set_config('kuncho.vba_sync', '', true);
END $fix$;

ALTER TABLE vendors ENABLE TRIGGER set_updated_at;
ALTER TABLE vendors ENABLE TRIGGER trg_enforce_vendor_maker_checker;

SELECT bank_party_directory_refresh('vendor', id) FROM vendors WHERE id IN (
  '05aa6055-8611-453d-828b-7780ca27683d', 'a0794b1e-5a09-4c22-91bd-fdf379e102b8', '65c10b14-b5f4-48f3-af21-1c8541581854',
  '6d2c573a-5061-4809-bbcb-500a44c08ab0', '1cae4e05-f7a1-47d9-a266-be02071f0c69', '9b10b711-4acc-4145-808a-f8a0f70a0ebe');
