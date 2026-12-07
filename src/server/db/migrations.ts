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
];
