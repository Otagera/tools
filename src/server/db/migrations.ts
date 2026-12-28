/**
 * Schema migrations, applied in order and recorded by name. Never edit one
 * that has shipped; add a new one.
 */

export const migrations: Array<{
	name: string;
	sql: string;
	/** Rebuilds a referenced table: run with foreign keys off, then checked. */
	rebuild?: boolean;
}> = [
	{
		name: "001_initial",
		sql: `
		CREATE TABLE setting (
			key        TEXT PRIMARY KEY,
			value      TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);

		-- WebAuthn credentials. One user, so no user table.
		CREATE TABLE passkey (
			id           TEXT PRIMARY KEY,    -- credential id, base64url
			public_key   BLOB NOT NULL,
			counter      INTEGER NOT NULL DEFAULT 0,
			transports   TEXT,                -- JSON array
			name         TEXT NOT NULL,
			backed_up    INTEGER NOT NULL DEFAULT 0,
			created_at   TEXT NOT NULL,
			last_used_at TEXT
		);

		-- Signed-in browsers. Only a hash of the cookie token is stored.
		CREATE TABLE session (
			token_hash   TEXT PRIMARY KEY,
			created_at   TEXT NOT NULL,
			expires_at   TEXT NOT NULL,
			last_seen_at TEXT NOT NULL,
			user_agent   TEXT
		);

		-- Bearer tokens for the Mac CLI. Only a hash is stored; the token is
		-- shown once when made.
		CREATE TABLE api_token (
			id           INTEGER PRIMARY KEY,
			token_hash   TEXT NOT NULL UNIQUE,
			name         TEXT NOT NULL,
			device       TEXT NOT NULL,       -- which device it acts as, e.g. Mac
			created_at   TEXT NOT NULL,
			last_used_at TEXT
		);

		-- Devices that asked for notifications (Web Push).
		CREATE TABLE push_subscription (
			id         INTEGER PRIMARY KEY,
			endpoint   TEXT NOT NULL UNIQUE,
			p256dh     TEXT NOT NULL,
			auth       TEXT NOT NULL,
			device     TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL
		);

		-- Drop: things sent between devices. A text item keeps its body
		-- forever (until deleted); a file item's bytes live on the volume and
		-- expire unless pinned. An expired file keeps its row, so
		-- the history still says what was sent.
		CREATE TABLE drop_item (
			id             TEXT PRIMARY KEY,  -- time-sortable
			kind           TEXT NOT NULL CHECK (kind IN ('text','file')),
			text           TEXT,              -- the text, or a file's caption
			name           TEXT,              -- file name
			mime           TEXT,
			size           INTEGER,
			local_path     TEXT,              -- under filesDir; null once expired
			device         TEXT NOT NULL,     -- who sent it: Android, Mac...
			pinned         INTEGER NOT NULL DEFAULT 0,
			created_at     TEXT NOT NULL,
			expires_at     TEXT,              -- files only; ignored while pinned
			expired_at     TEXT,              -- set when the bytes were deleted
			last_access_at TEXT NOT NULL
		);
		CREATE INDEX drop_item_created ON drop_item (created_at);

		-- Chunked uploads in progress.
		CREATE TABLE drop_upload (
			id         TEXT PRIMARY KEY,
			name       TEXT NOT NULL,
			mime       TEXT NOT NULL,
			size       INTEGER NOT NULL,
			received   INTEGER NOT NULL DEFAULT 0,
			text       TEXT,
			device     TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		`,
	},
	{
		name: "002_links",
		sql: `
		-- Links: saved pages, found again by searching what they said. Tags
		-- are stored as ",a,b," so a tag filter is a LIKE on ",tag,".
		CREATE TABLE link (
			id            TEXT PRIMARY KEY,   -- time-sortable, like drop items
			url           TEXT NOT NULL UNIQUE, -- normalised (tracking params dropped)
			title         TEXT,
			description   TEXT,
			site          TEXT NOT NULL,      -- hostname without www.
			icon          TEXT,               -- favicon URL
			note          TEXT,
			tags          TEXT NOT NULL DEFAULT ',',
			content       TEXT,               -- the page's readable text, capped
			fetch_status  TEXT NOT NULL DEFAULT 'pending'
			              CHECK (fetch_status IN ('pending','ok','failed')),
			fetch_error   TEXT,
			device        TEXT NOT NULL,
			created_at    TEXT NOT NULL,
			updated_at    TEXT NOT NULL
		);
		CREATE INDEX link_site ON link (site);

		-- Full-text index over the link table (external content: the text
		-- lives once, in link). Porter stemming so "recipe" finds "recipes".
		CREATE VIRTUAL TABLE link_fts USING fts5(
			title, description, note, tags, url, content,
			content = 'link', content_rowid = 'rowid',
			tokenize = 'porter unicode61 remove_diacritics 2'
		);
		CREATE TRIGGER link_ai AFTER INSERT ON link BEGIN
			INSERT INTO link_fts (rowid, title, description, note, tags, url, content)
			VALUES (new.rowid, new.title, new.description, new.note, replace(new.tags, ',', ' '), new.url, new.content);
		END;
		CREATE TRIGGER link_ad AFTER DELETE ON link BEGIN
			INSERT INTO link_fts (link_fts, rowid, title, description, note, tags, url, content)
			VALUES ('delete', old.rowid, old.title, old.description, old.note, replace(old.tags, ',', ' '), old.url, old.content);
		END;
		CREATE TRIGGER link_au AFTER UPDATE ON link BEGIN
			INSERT INTO link_fts (link_fts, rowid, title, description, note, tags, url, content)
			VALUES ('delete', old.rowid, old.title, old.description, old.note, replace(old.tags, ',', ' '), old.url, old.content);
			INSERT INTO link_fts (rowid, title, description, note, tags, url, content)
			VALUES (new.rowid, new.title, new.description, new.note, replace(new.tags, ',', ' '), new.url, new.content);
		END;
		`,
	},
	{
		name: "003_oauth",
		sql: `
		-- OAuth for MCP clients (the Claude apps). Clients register themselves
		-- (RFC 7591); a signed-in browser approves each one. Only hashes of
		-- codes and tokens are stored.
		CREATE TABLE oauth_client (
			id            TEXT PRIMARY KEY,
			name          TEXT NOT NULL,
			redirect_uris TEXT NOT NULL,      -- JSON array
			created_at    TEXT NOT NULL
		);

		CREATE TABLE oauth_code (
			code_hash      TEXT PRIMARY KEY,
			client_id      TEXT NOT NULL REFERENCES oauth_client (id) ON DELETE CASCADE,
			redirect_uri   TEXT NOT NULL,
			code_challenge TEXT NOT NULL,
			expires_at     TEXT NOT NULL
		);

		-- One row per approval. Refreshing rotates both tokens; the previous
		-- refresh token stays good for a short grace, for racing refreshes.
		CREATE TABLE oauth_grant (
			id                 INTEGER PRIMARY KEY,
			client_id          TEXT NOT NULL REFERENCES oauth_client (id) ON DELETE CASCADE,
			device             TEXT NOT NULL,
			access_hash        TEXT NOT NULL UNIQUE,
			access_expires_at  TEXT NOT NULL,
			refresh_hash       TEXT NOT NULL UNIQUE,
			prev_refresh_hash  TEXT,
			rotated_at         TEXT,
			refresh_expires_at TEXT NOT NULL,
			created_at         TEXT NOT NULL,
			last_used_at       TEXT
		);
		CREATE INDEX oauth_grant_prev ON oauth_grant (prev_refresh_hash);
		`,
	},
	{
		name: "004_link_media",
		sql: `
		-- What a link is (video, music, film, book, article, code, pdf, site)
		-- and its preview picture. kind NULL means "not looked at since this
		-- migration": those links are fetched again once, which fills both in.
		ALTER TABLE link ADD COLUMN kind TEXT;
		ALTER TABLE link ADD COLUMN image TEXT;      -- file name under linkImagesDir
		ALTER TABLE link ADD COLUMN image_url TEXT;  -- where the picture came from
		CREATE INDEX link_kind ON link (kind);
		`,
	},
	{
		name: "005_kept",
		sql: `
		-- Kept: things that stood out, looked back on by when they happened.
		-- A link is kept when kept_at is set; nothing else changes for it.
		ALTER TABLE link ADD COLUMN kept_at TEXT;
		ALTER TABLE link ADD COLUMN happened_on TEXT;  -- YYYY-MM-DD, when you watched/read/heard it
		ALTER TABLE link ADD COLUMN why TEXT;          -- one line, optional
		ALTER TABLE link ADD COLUMN moment TEXT;       -- a timestamp, track or quote, optional
		CREATE INDEX link_happened ON link (happened_on) WHERE kept_at IS NOT NULL;

		-- Collections sit beside kinds and tags. A link can be in many.
		CREATE TABLE collection (
			id         TEXT PRIMARY KEY,
			name       TEXT NOT NULL,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE collection_item (
			collection_id TEXT NOT NULL REFERENCES collection (id) ON DELETE CASCADE,
			link_id       TEXT NOT NULL REFERENCES link (id) ON DELETE CASCADE,
			position      INTEGER NOT NULL,
			added_at      TEXT NOT NULL,
			PRIMARY KEY (collection_id, link_id)
		);
		CREATE INDEX collection_item_link ON collection_item (link_id);
		`,
	},
	{
		name: "006_memories",
		sql: `
		-- Memories are worked out on request; these only remember what was
		-- opened (for "kept, never reopened" and "rediscover"), what was seen,
		-- and which kinds of memory were turned down.
		ALTER TABLE link ADD COLUMN opened_at TEXT;
		ALTER TABLE collection ADD COLUMN opened_at TEXT;
		CREATE TABLE memory_seen (
			id      TEXT PRIMARY KEY,
			seen_at TEXT NOT NULL
		);
		CREATE TABLE memory_rule (
			rule       TEXT PRIMARY KEY,
			fewer      INTEGER NOT NULL DEFAULT 0,  -- 1 less often, 2 off
			updated_at TEXT NOT NULL
		);
		`,
	},
	{
		name: "007_search_kept",
		sql: `
		-- Search what you wrote when keeping something too: why and moment
		-- join the index (as the last two columns, so snippet(…, 5) is still
		-- the page text). Rebuilt from the link table.
		DROP TRIGGER link_ai;
		DROP TRIGGER link_ad;
		DROP TRIGGER link_au;
		DROP TABLE link_fts;
		CREATE VIRTUAL TABLE link_fts USING fts5(
			title, description, note, tags, url, content, why, moment,
			content = 'link', content_rowid = 'rowid',
			tokenize = 'porter unicode61 remove_diacritics 2'
		);
		CREATE TRIGGER link_ai AFTER INSERT ON link BEGIN
			INSERT INTO link_fts (rowid, title, description, note, tags, url, content, why, moment)
			VALUES (new.rowid, new.title, new.description, new.note, replace(new.tags, ',', ' '), new.url, new.content, new.why, new.moment);
		END;
		CREATE TRIGGER link_ad AFTER DELETE ON link BEGIN
			INSERT INTO link_fts (link_fts, rowid, title, description, note, tags, url, content, why, moment)
			VALUES ('delete', old.rowid, old.title, old.description, old.note, replace(old.tags, ',', ' '), old.url, old.content, old.why, old.moment);
		END;
		-- Only when indexed text changes: opening a page (opened_at) or a
		-- fetch status change shouldn't rewrite the index.
		CREATE TRIGGER link_au AFTER UPDATE OF title, description, note, tags, url, content, why, moment ON link BEGIN
			INSERT INTO link_fts (link_fts, rowid, title, description, note, tags, url, content, why, moment)
			VALUES ('delete', old.rowid, old.title, old.description, old.note, replace(old.tags, ',', ' '), old.url, old.content, old.why, old.moment);
			INSERT INTO link_fts (rowid, title, description, note, tags, url, content, why, moment)
			VALUES (new.rowid, new.title, new.description, new.note, replace(new.tags, ',', ' '), new.url, new.content, new.why, new.moment);
		END;
		INSERT INTO link_fts (link_fts) VALUES ('rebuild');
		`,
	},
	{
		name: "008_done",
		sql: `
		-- Listened, watched or read: the day it was done. Apart from kept,
		-- which is only for what stood out. And an album's artist, from its page.
		ALTER TABLE link ADD COLUMN done_on TEXT;
		ALTER TABLE link ADD COLUMN artist TEXT;
		CREATE INDEX link_kind_done ON link (kind, done_on);
		`,
	},
	{
		name: "009_listens",
		sql: `
		-- Each time something was listened to, watched or read, with a rough
		-- date (YYYY, YYYY-MM or YYYY-MM-DD; NULL: a while back) and what was
		-- thought of it then. Replaces link.done_on, which becomes the first.
		CREATE TABLE listen (
			id         TEXT PRIMARY KEY,
			link_id    TEXT NOT NULL REFERENCES link (id) ON DELETE CASCADE,
			on_day     TEXT,
			thoughts   TEXT,
			device     TEXT NOT NULL,
			by_chat    INTEGER NOT NULL DEFAULT 0,  -- added from a Claude chat
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE INDEX listen_link ON listen (link_id);
		INSERT INTO listen (id, link_id, on_day, device, created_at, updated_at)
			SELECT lower(hex(randomblob(9))), id, done_on, device, updated_at, updated_at
			FROM link WHERE done_on IS NOT NULL;
		-- Kept before there were listened dates: keeping means it was got to.
		INSERT INTO listen (id, link_id, on_day, device, created_at, updated_at)
			SELECT lower(hex(randomblob(9))), id, happened_on, device, kept_at, kept_at
			FROM link
			WHERE kept_at IS NOT NULL AND done_on IS NULL
			  AND kind IN ('music', 'video', 'film', 'book', 'article', 'pdf');
		DROP INDEX link_kind_done;
		ALTER TABLE link DROP COLUMN done_on;

		-- All of a link's thoughts in one column, kept up to date by the app,
		-- so search finds them (the last column: snippet 8).
		ALTER TABLE link ADD COLUMN thoughts TEXT;
		DROP TRIGGER link_ai;
		DROP TRIGGER link_ad;
		DROP TRIGGER link_au;
		DROP TABLE link_fts;
		CREATE VIRTUAL TABLE link_fts USING fts5(
			title, description, note, tags, url, content, why, moment, thoughts,
			content = 'link', content_rowid = 'rowid',
			tokenize = 'porter unicode61 remove_diacritics 2'
		);
		CREATE TRIGGER link_ai AFTER INSERT ON link BEGIN
			INSERT INTO link_fts (rowid, title, description, note, tags, url, content, why, moment, thoughts)
			VALUES (new.rowid, new.title, new.description, new.note, replace(new.tags, ',', ' '), new.url, new.content, new.why, new.moment, new.thoughts);
		END;
		CREATE TRIGGER link_ad AFTER DELETE ON link BEGIN
			INSERT INTO link_fts (link_fts, rowid, title, description, note, tags, url, content, why, moment, thoughts)
			VALUES ('delete', old.rowid, old.title, old.description, old.note, replace(old.tags, ',', ' '), old.url, old.content, old.why, old.moment, old.thoughts);
		END;
		CREATE TRIGGER link_au AFTER UPDATE OF title, description, note, tags, url, content, why, moment, thoughts ON link BEGIN
			INSERT INTO link_fts (link_fts, rowid, title, description, note, tags, url, content, why, moment, thoughts)
			VALUES ('delete', old.rowid, old.title, old.description, old.note, replace(old.tags, ',', ' '), old.url, old.content, old.why, old.moment, old.thoughts);
			INSERT INTO link_fts (rowid, title, description, note, tags, url, content, why, moment, thoughts)
			VALUES (new.rowid, new.title, new.description, new.note, replace(new.tags, ',', ' '), new.url, new.content, new.why, new.moment, new.thoughts);
		END;
		INSERT INTO link_fts (link_fts) VALUES ('rebuild');
		`,
	},
	{
		name: "010_album_data",
		sql: `
		-- What MusicBrainz (or Deezer) knows about an album. Title and artist
		-- stay as saved or edited; these sit beside them.
		ALTER TABLE link ADD COLUMN album_year INTEGER;
		ALTER TABLE link ADD COLUMN track_count INTEGER;
		ALTER TABLE link ADD COLUMN label TEXT;
		ALTER TABLE link ADD COLUMN mb_release_group TEXT;
		ALTER TABLE link ADD COLUMN deezer_album TEXT;
		ALTER TABLE link ADD COLUMN artist_ref TEXT;    -- mb:<id> or dz:<id>
		ALTER TABLE link ADD COLUMN meta_source TEXT;   -- musicbrainz | deezer
		-- NULL: not looked up yet; pending | found | none | failed | cleared
		ALTER TABLE link ADD COLUMN meta_status TEXT;
		ALTER TABLE link ADD COLUMN meta_checked_at TEXT;
		-- The artist as the page gave it, to undo a merge; and whether it
		-- was typed in by hand (merges by MusicBrainz leave those alone).
		ALTER TABLE link ADD COLUMN artist_from_page TEXT;
		ALTER TABLE link ADD COLUMN artist_edited INTEGER NOT NULL DEFAULT 0;
		UPDATE link SET artist_from_page = artist WHERE artist IS NOT NULL;

		-- Artist names merged into one ("Dave" means "Santan Dave").
		-- active 0: undone, and not to be made again by MusicBrainz.
		CREATE TABLE artist_rule (
			name       TEXT PRIMARY KEY COLLATE NOCASE,
			canonical  TEXT NOT NULL,
			source     TEXT NOT NULL,   -- you | musicbrainz
			active     INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL
		);
		`,
	},
	{
		name: "011_research",
		sql: `
		-- Research: one folder per thing being bought, on a canvas. Each source
		-- is an ordinary saved link (so its page stays searchable in Links)
		-- with a price, placed on the folder's canvas. Prices are minor units
		-- (kobo); naira only for now, the column is there for when FX arrives.
		CREATE TABLE research (
			id             TEXT PRIMARY KEY,
			name           TEXT NOT NULL,
			status         TEXT NOT NULL DEFAULT 'open'
			               CHECK (status IN ('open','bought','dropped')),
			bought_link_id TEXT REFERENCES link (id) ON DELETE SET NULL,
			x              REAL NOT NULL,     -- the folder's place on the Research canvas
			y              REAL NOT NULL,
			created_at     TEXT NOT NULL,
			updated_at     TEXT NOT NULL
		);
		CREATE TABLE research_source (
			research_id TEXT NOT NULL REFERENCES research (id) ON DELETE CASCADE,
			link_id     TEXT NOT NULL REFERENCES link (id) ON DELETE CASCADE,
			price       INTEGER,              -- kobo, as the shop shows it; NULL: not priced yet
			extra       INTEGER,              -- delivery, framing, customs
			currency    TEXT NOT NULL DEFAULT 'NGN',
			detail      TEXT,                 -- what this offer is: size, framed, ships from abroad
			added_by    TEXT NOT NULL CHECK (added_by IN ('you','claude')),
			priced_at   TEXT,
			x           REAL NOT NULL,        -- the card's place inside the folder
			y           REAL NOT NULL,
			added_at    TEXT NOT NULL,
			PRIMARY KEY (research_id, link_id)
		);
		CREATE INDEX research_source_link ON research_source (link_id);
		`,
	},
];
