-- Plan 3: new enum values, in their own migration because Postgres cannot use
-- a value in the same transaction that adds it.
--   reading_quality  'simulated'           demo data, shown clearly on passports (phase F)
--   member_role      'compliance_officer'  approves passports before signing (phase G)
--   passport_status  'in_review', 'approved', 'rejected'  approval flow (phase G)
alter type public.reading_quality add value if not exists 'simulated';
alter type public.member_role add value if not exists 'compliance_officer';
alter type public.passport_status add value if not exists 'in_review' before 'published';
alter type public.passport_status add value if not exists 'approved' before 'published';
alter type public.passport_status add value if not exists 'rejected' after 'superseded';
