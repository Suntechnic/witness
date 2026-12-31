"""Проверки схем и публичного примера без подключения к Telegram."""
import base64
import copy
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile

import jsonschema
import yaml

ROOT = Path(__file__).resolve().parent
sample = json.loads((ROOT / "vector-v1.json").read_text(encoding="utf-8"))
spec = yaml.safe_load((ROOT / "openapi.yaml").read_text(encoding="utf-8"))
schemas = spec["components"]["schemas"]


def require(test, label):
    if not test:
        raise ValueError(label)


def decode(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def check_json(name, data, allowed=True):
    schema = {"$ref": "#/components/schemas/" + name, "components": spec["components"]}
    validator = jsonschema.Draft202012Validator(schema)
    errors = list(validator.iter_errors(data))
    require((not errors) == allowed, f"{name}, ожидалось {allowed}, найдено {len(errors)} ошибок")


def check_api():
    for schema in schemas.values():
        jsonschema.Draft202012Validator.check_schema(schema)
    for name in ("Page", "Proof", "Challenge"):
        data = sample[name.lower()]
        check_json(name, data)
        check_json(name, {**data, "secret": "лишнее поле"}, False)
    check_json("Proof", {**sample["proof"], "signature": "короткая"}, False)
    check_json("PageRequest", {"after": 0, "through": None})
    check_json("PageRequest", {"after": 4, "through": 7})
    check_json("PageRequest", {"after": -1, "through": None}, False)
    check_json("PageRequest", {"after": 4, "through": None}, False)
    check_json("Page", {**sample["page"], "rows": sample["page"]["rows"][:4], "more": True})
    check_json("Page", {**sample["page"], "rows": sample["page"]["rows"][4:], "after": 4})
    check_json("Error", {"error": "unauthorized"})
    print("JSON Schema — проверены примеры запросов и ответов OpenAPI")


def check_export():
    schema = json.loads((ROOT / "export.schema.json").read_text(encoding="utf-8"))
    jsonschema.Draft202012Validator.check_schema(schema)
    validator = jsonschema.Draft202012Validator(schema)
    validator.validate(sample["export"])
    for kind in ("skipped", "upgrade"):
        changed = copy.deepcopy(sample["export"])
        record = changed["records"][0]["record"]
        record["kind"] = kind
        validator.validate(changed)
        for field in ("author", "messageId", "text", "sentAt", "reason"):
            record["data"] = {field: "лишнее"}
            require(not validator.is_valid(changed), f"Недопустимое поле {kind}.{field}")
    for kind, field, values in [
        ("skipped", "reason", ("consent", "author", "invalid")),
        ("restart", "mode", ("planned", "unexpected")),
        ("restart", "lost", (None, 0, 3)),
    ]:
        changed = copy.deepcopy(sample["export"])
        record = changed["records"][0]["record"]
        record["kind"] = kind
        for value in values:
            record["data"] = {field: value}
            validator.validate(changed)
            record["data"]["text"] = "лишнее"
            require(not validator.is_valid(changed), f"Лишнее поле {kind}")
        record["data"] = {field: "unknown"}
        require(not validator.is_valid(changed), f"Недопустимое значение {kind}.{field}")
    changed = copy.deepcopy(sample["export"])
    changed["records"][1]["record"]["data"]["gapCovered"] = True
    validator.validate(changed)
    for pos, extra in [(1, {"gapCovered": False}), (2, {"gapCovered": True}),
                       (5, {"mode": "planned"}), (0, {"text": "скрытый текст"}), (1, {"editedAt": 5}),
                       (2, {"reply_to_message": {}}), (3, {"reason": "другое"})]:
        invalid = copy.deepcopy(sample["export"])
        invalid["records"][pos]["record"]["data"].update(extra)
        require(not validator.is_valid(invalid), "Лишние поля или неверный тип события")
    print("JSON Schema — проверены экспорт и все виды записей")


def rejected(db, sql, params=()):
    try:
        db.execute(sql, params)
    except sqlite3.IntegrityError:
        return
    raise ValueError("Ожидался отказ SQLite: " + sql)


def check_sql(path):
    db = sqlite3.connect(path)
    db.executescript((ROOT / "schema.sql").read_text(encoding="utf-8"))
    require(db.execute("PRAGMA user_version").fetchone() == (2,), "Версия схемы")
    page = sample["page"]
    chat = page["chatId"]
    db.execute("""INSERT INTO chats(chat_id,setup_id,box_pk,sign_pk,publication,start_msg_id,recording)
                  VALUES(?,?,?,?,'ready',1,'active')""",
               (chat, bytes(16), decode(sample["boxPk"]), decode(sample["signPk"])))
    insert = "INSERT INTO journal VALUES(?,?,?,?,?)"
    for row in page["rows"]:
        args = (chat, row["seq"], row["receivedAt"], decode(row["digest"]), decode(row["ciphertext"]))
        db.execute(insert, args)
    db.execute("INSERT INTO receipts VALUES(0,42,1)")
    db.commit()
    rejected(db, insert, args)
    rejected(db, insert, (chat, 9, *args[2:]))
    rejected(db, "UPDATE journal SET received_at=0")
    rejected(db, "DELETE FROM journal")
    rejected(db, "UPDATE chats SET sign_pk=zeroblob(32)")
    rejected(db, "INSERT INTO receipts VALUES(0,42,1)")
    db.rollback()
    # Откат прерванной транзакции должен отменить запись вместе с отметкой доставки.
    db.execute(insert, (chat, 8, *args[2:]))
    db.execute("INSERT INTO receipts VALUES(0,43,1)")
    db.rollback()
    require(db.execute("SELECT COUNT(*) FROM receipts").fetchone() == (1,), "Откат доставки")
    db.execute("""INSERT INTO outbox(chat_id,kind,reason,quantity,created_at,next_try)
                  VALUES(?,'warning','paused',5,0,0)""", (chat,))
    db.execute("""INSERT INTO outbox(chat_id,kind,reason,quantity,created_at,next_try)
                  VALUES(?,'warning','paused',2,1,1)
                  ON CONFLICT DO UPDATE SET quantity=quantity+excluded.quantity""", (chat,))
    require(db.execute("SELECT quantity FROM outbox").fetchall() == [(7,)], "Счётчик пропусков")
    db.commit()
    backup = sqlite3.connect(path.with_name("copy.sqlite"))
    db.backup(backup)
    require(backup.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "Копия SQLite")
    require(backup.execute("PRAGMA foreign_key_check").fetchall() == [], "Внешние ключи")
    db.close()
    reader = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    for connection in (reader, backup):
        result = connection.execute(
            "SELECT seq, digest FROM journal WHERE chat_id=? ORDER BY seq", (chat,)).fetchall()
        require(result == [(r["seq"], decode(r["digest"])) for r in page["rows"]], "Порядок")
    try:
        reader.execute("UPDATE polling SET epoch=9")
    except sqlite3.OperationalError as exc:
        require(exc.sqlite_errorcode == sqlite3.SQLITE_READONLY, "Ожидался SQLITE_READONLY")
    else:
        raise ValueError("Читатель смог изменить БД")
    reader.close()
    backup.close()
    print("SQLite — проверены ограничения, откат, счётчик, резервная копия и режим чтения")


def check_digests():
    # Только для этого набора ASCII-ключей и целых чисел. Не заменяет общий алгоритм JCS.
    prev = bytes(32)
    for item in sample["export"]["records"]:
        record = item["record"]
        require(decode(record["prev"]) == prev, "Предыдущий хэш")
        encoded = json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
        prev = hashlib.blake2b(encoded, digest_size=32).digest()
        require(decode(item["digest"]) == prev, "Хэш записи")
    require(decode(sample["page"]["head"]) == prev, "Конечный хэш")
    print("BLAKE2b — хэши экспорта совпали")


if __name__ == "__main__":
    check_api()
    check_export()
    check_digests()
    with tempfile.TemporaryDirectory() as work:
        check_sql(Path(work) / "check.sqlite")
