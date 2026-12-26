-- A changed comments link changes every subscriber's user entry for sync, as a changed title,
-- link, or content does (0028); it is in no content version, so clients keep the text they have.
DROP TRIGGER entries_touch_subscribers ON entries;
--> statement-breakpoint
CREATE TRIGGER entries_touch_subscribers AFTER UPDATE OF content_hash, full_content, comments_url ON entries FOR EACH ROW WHEN (OLD.content_hash IS DISTINCT FROM NEW.content_hash OR OLD.full_content IS DISTINCT FROM NEW.full_content OR OLD.comments_url IS DISTINCT FROM NEW.comments_url) EXECUTE FUNCTION touch_subscriber_entries();
