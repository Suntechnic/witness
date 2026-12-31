-- Схема SQLite v3, протокол Witness v1. Миграцию выполняет единственный писатель.
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = DELETE;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;

BEGIN IMMEDIATE;

CREATE TABLE chats (
    -- Постоянный ID журнала из ссылки. Текущий адрес Telegram определяется через group_upgrades.
    chat_id       TEXT PRIMARY KEY,
    chat_type     TEXT NOT NULL DEFAULT 'supergroup' CHECK(chat_type IN ('group','supergroup')),
    setup_id      BLOB NOT NULL UNIQUE CHECK(length(setup_id) = 16),
    box_pk        BLOB NOT NULL CHECK(length(box_pk) = 32),
    sign_pk       BLOB NOT NULL CHECK(length(sign_pk) = 32),
    publication   TEXT NOT NULL CHECK(publication IN ('sending','sent','uncertain','ready')),
    start_msg_id  INTEGER CHECK(start_msg_id > 0),
    recording     TEXT NOT NULL DEFAULT 'waiting' CHECK(recording IN ('waiting','active','paused')),
    reason        TEXT CHECK(reason IN ('absent','rights','unknown','consent','policy')),
    checked_at    INTEGER,
    last_run      TEXT, -- running:<UUID>, clean:<UUID> или прежний UUID без отметки завершения
    confirmed_seq INTEGER NOT NULL DEFAULT 0 CHECK(confirmed_seq >= 0),
    CHECK((publication IN ('sent','ready')) = (start_msg_id IS NOT NULL)),
    CHECK(recording = 'waiting' OR publication = 'ready'),
    CHECK((recording = 'paused') = (reason IS NOT NULL))
) STRICT;

-- Открыты только адрес, порядок, время получения и контрольный хэш.
CREATE TABLE journal (
    chat_id     TEXT NOT NULL REFERENCES chats(chat_id),
    seq         INTEGER NOT NULL CHECK(seq BETWEEN 1 AND 9007199254740991),
    received_at INTEGER NOT NULL CHECK(received_at >= 0),
    digest      BLOB NOT NULL CHECK(length(digest) = 32),
    ciphertext  BLOB NOT NULL CHECK(length(ciphertext) BETWEEN 49 AND 262192),
    PRIMARY KEY (chat_id, seq)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER require_next_seq BEFORE INSERT ON journal
WHEN NEW.seq <> COALESCE((SELECT max(seq) FROM journal WHERE chat_id = NEW.chat_id), 0) + 1
BEGIN
    SELECT RAISE(ABORT, 'Нарушена последовательность журнала');
END;

CREATE TRIGGER forbid_update BEFORE UPDATE ON journal
BEGIN
    SELECT RAISE(ABORT, 'Изменение журнала запрещено');
END;

CREATE TRIGGER forbid_delete BEFORE DELETE ON journal
BEGIN
    SELECT RAISE(ABORT, 'Удаление из журнала запрещено');
END;

CREATE TRIGGER fixed_keys BEFORE UPDATE OF chat_id, setup_id, box_pk, sign_pk ON chats
BEGIN
    SELECT RAISE(ABORT, 'Замена ключей запрещена');
END;

-- Служебные данные. Текстов, имён участников и исходных Update здесь нет.
CREATE TABLE group_upgrades (
    group_id      TEXT PRIMARY KEY,
    supergroup_id TEXT NOT NULL UNIQUE
) STRICT, WITHOUT ROWID;

CREATE TABLE pending_chats (
    chat_id    TEXT PRIMARY KEY,
    next_check INTEGER NOT NULL
) STRICT;

CREATE TABLE participants (
    chat_id     TEXT NOT NULL REFERENCES chats(chat_id),
    user_id     TEXT NOT NULL,
    role        TEXT NOT NULL CHECK(role IN ('owner','admin','member','left')),
    consent     INTEGER NOT NULL DEFAULT 0 CHECK(consent IN (0,1)),
    changed_at  INTEGER NOT NULL,
    prior_mask  TEXT CHECK(prior_mask IS NULL OR json_valid(prior_mask)),
    prior_until INTEGER,
    bot_mask    TEXT CHECK(bot_mask IS NULL OR json_valid(bot_mask)),
    reconcile   INTEGER NOT NULL DEFAULT 0 CHECK(reconcile IN (0,1)),
    PRIMARY KEY(chat_id,user_id),
    CHECK(role <> 'left' OR consent = 0)
) STRICT, WITHOUT ROWID;

CREATE TABLE polling (
    singleton  INTEGER PRIMARY KEY CHECK(singleton = 1),
    epoch      INTEGER NOT NULL DEFAULT 0 CHECK(epoch >= 0),
    last_id    INTEGER,
    last_at    INTEGER
) STRICT;
INSERT INTO polling(singleton) VALUES(1);

CREATE TABLE receipts (
    epoch       INTEGER NOT NULL,
    update_id   INTEGER NOT NULL,
    decided_at  INTEGER NOT NULL,
    PRIMARY KEY(epoch,update_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX receipts_age ON receipts(decided_at);

CREATE TABLE outbox (
    batch_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    TEXT NOT NULL REFERENCES chats(chat_id),
    kind       TEXT NOT NULL CHECK(kind IN ('warning','confirm','status')),
    reason     TEXT CHECK(reason IN ('waiting','paused','author','consent','invalid')),
    quantity   INTEGER NOT NULL CHECK(quantity > 0),
    ref_seq    INTEGER CHECK(ref_seq >= 0),
    state      TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending')),
    created_at INTEGER NOT NULL,
    next_try   INTEGER NOT NULL,
    CHECK((kind = 'warning') = (reason IS NOT NULL)),
    CHECK((kind = 'confirm') = (ref_seq IS NOT NULL))
) STRICT;
CREATE INDEX due_batch ON outbox(next_try,batch_id);
CREATE UNIQUE INDEX one_pending_warning ON outbox(chat_id,reason)
    WHERE kind = 'warning' AND state = 'pending';

-- v3
ALTER TABLE chats ADD COLUMN next_check INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN failures INTEGER NOT NULL DEFAULT 0 CHECK(failures >= 0);
ALTER TABLE chats ADD COLUMN paused_at INTEGER;
ALTER TABLE polling ADD COLUMN live_at INTEGER;
ALTER TABLE participants ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbox ADD COLUMN paused_at INTEGER;
ALTER TABLE outbox ADD COLUMN resumed_at INTEGER;
CREATE INDEX due_check ON chats(next_check);
CREATE INDEX due_member ON participants(retry_at,chat_id) WHERE role='member' AND reconcile=1;
CREATE INDEX due_connection ON pending_chats(next_check);
PRAGMA user_version = 3;
COMMIT;
