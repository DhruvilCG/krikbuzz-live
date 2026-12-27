-- Emails are compared case-insensitively by storing them in lowercase (the API lowercases
-- every email it receives). This makes the database enforce it too, so the unique index on
-- "email" also means "unique regardless of letter case", whoever writes to the table.
-- It fails, rather than changing data, if any stored email is not lowercase.
ALTER TABLE "User" ADD CONSTRAINT "User_email_lowercase" CHECK ("email" = lower("email"));
