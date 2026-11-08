-- An idea's fingerprint is unique per author, not globally: two people can hold the same view, and an
-- exact copy must never return someone else's (possibly private) idea.
alter table ideas drop constraint if exists ideas_content_hash_key;
create unique index if not exists ideas_author_hash on ideas (author_id, content_hash);
create index if not exists ideas_hash on ideas (content_hash);
