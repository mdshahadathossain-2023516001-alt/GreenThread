-- The sign-in page again gives one answer for a wrong password and an unknown email
-- (product owner, 25 December 2026), so nobody outside the database may ask which it was.
-- The page counts a wrong try through login_failed, as before 20261225000002.
-- reset_refused stays: the reset page still says when an email has no account.
revoke execute on function public.login_refused from anon, authenticated;
