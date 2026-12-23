-- The name a person gives when they sign up (onboarding, 2026-12-23). Shown back to them; not unique and not a
-- handle (usernames stay as they are). No email is stored: an email sign-in lives with Privy only.
alter table users add column if not exists display_name text;
