-- "Sign in with Hina" for standalone Akiba: Hina becomes a third way to be linked to an account.
-- Alone in its own migration because a new enum value cannot be used in the transaction that adds it.
ALTER TYPE "oauth_provider" ADD VALUE IF NOT EXISTS 'hina';
