CREATE TABLE reminders (
    id TEXT PRIMARY KEY NOT NULL,
    application_id TEXT NOT NULL REFERENCES applications(id),
    title TEXT NOT NULL,
    due_at TEXT,
    completed INTEGER NOT NULL CHECK (completed IN (0, 1))
);
CREATE INDEX reminders_application ON reminders(application_id);

PRAGMA user_version = 4;
