"""Leitor de textos em inglês com vocabulário.

Servidor local (somente biblioteca padrão do Python):
  - lista os .txt da pasta ./textos (numerados pela ordem do nome do arquivo)
  - consulta tradução (MyMemory) e definição (Free Dictionary API), com cache
  - guarda palavras/expressões e seus contextos em SQLite (vocabulario.db)

Uso:  python server.py   (ou: uv run server.py)
"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TEXTS_DIR = ROOT / "textos"
STATIC_DIR = ROOT / "static"
DB_PATH = ROOT / "vocabulario.db"
HOST, PORT = "127.0.0.1", 8765
USER_AGENT = "english-reader/1.0"

DB_LOCK = threading.Lock()


# ---------------------------------------------------------------- database
def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


CONN = db()


def init_db() -> None:
    with DB_LOCK:
        CONN.executescript(
            """
            CREATE TABLE IF NOT EXISTS words (
                id          INTEGER PRIMARY KEY,
                term        TEXT NOT NULL UNIQUE COLLATE NOCASE,
                translation TEXT NOT NULL DEFAULT '',
                meaning     TEXT NOT NULL DEFAULT '',
                notes       TEXT NOT NULL DEFAULT '',
                learned     INTEGER NOT NULL DEFAULT 0,
                reviews     INTEGER NOT NULL DEFAULT 0,
                correct     INTEGER NOT NULL DEFAULT 0,
                last_review TEXT,
                created     TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS contexts (
                id       INTEGER PRIMARY KEY,
                word_id  INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
                sentence TEXT NOT NULL,
                source   TEXT NOT NULL DEFAULT '',
                created  TEXT NOT NULL,
                UNIQUE (word_id, sentence)
            );
            CREATE TABLE IF NOT EXISTS lookup_cache (
                q       TEXT PRIMARY KEY,
                kind    TEXT NOT NULL,
                data    TEXT NOT NULL,
                created TEXT NOT NULL
            );
            """
        )
        CONN.commit()


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def word_row(row: sqlite3.Row) -> dict:
    w = dict(row)
    w["contexts"] = [
        dict(c)
        for c in CONN.execute(
            "SELECT id, sentence, source, created FROM contexts WHERE word_id=? ORDER BY id",
            (w["id"],),
        )
    ]
    return w


def list_words() -> list[dict]:
    with DB_LOCK:
        rows = CONN.execute("SELECT * FROM words ORDER BY created DESC").fetchall()
        return [word_row(r) for r in rows]


def save_word(data: dict) -> dict:
    term = " ".join(str(data.get("term", "")).split()).strip()
    if not term:
        raise ValueError("termo vazio")
    with DB_LOCK:
        row = CONN.execute("SELECT id FROM words WHERE term=?", (term,)).fetchone()
        if row:
            wid = row["id"]
            fields = {
                k: data[k] for k in ("translation", "meaning", "notes") if data.get(k)
            }
            if fields:
                sets = ", ".join(f"{k}=?" for k in fields)
                CONN.execute(
                    f"UPDATE words SET {sets} WHERE id=?", (*fields.values(), wid)
                )
        else:
            cur = CONN.execute(
                "INSERT INTO words(term, translation, meaning, notes, created) VALUES (?,?,?,?,?)",
                (
                    term,
                    data.get("translation", ""),
                    data.get("meaning", ""),
                    data.get("notes", ""),
                    now(),
                ),
            )
            wid = cur.lastrowid
        sentence = str(data.get("context", "")).strip()
        if sentence:
            CONN.execute(
                "INSERT OR IGNORE INTO contexts(word_id, sentence, source, created) VALUES (?,?,?,?)",
                (wid, sentence, data.get("source", ""), now()),
            )
        CONN.commit()
        return word_row(
            CONN.execute("SELECT * FROM words WHERE id=?", (wid,)).fetchone()
        )


def update_word(wid: int, data: dict) -> dict:
    allowed = ("translation", "meaning", "notes", "learned")
    fields = {k: data[k] for k in allowed if k in data}
    with DB_LOCK:
        if fields:
            sets = ", ".join(f"{k}=?" for k in fields)
            CONN.execute(f"UPDATE words SET {sets} WHERE id=?", (*fields.values(), wid))
            CONN.commit()
        row = CONN.execute("SELECT * FROM words WHERE id=?", (wid,)).fetchone()
        if not row:
            raise KeyError(wid)
        return word_row(row)


def review_word(wid: int, ok: bool) -> dict:
    with DB_LOCK:
        CONN.execute(
            "UPDATE words SET reviews=reviews+1, correct=correct+?, last_review=? WHERE id=?",
            (1 if ok else 0, now(), wid),
        )
        CONN.commit()
        row = CONN.execute("SELECT * FROM words WHERE id=?", (wid,)).fetchone()
        if not row:
            raise KeyError(wid)
        return word_row(row)


def delete_word(wid: int) -> None:
    with DB_LOCK:
        CONN.execute("DELETE FROM words WHERE id=?", (wid,))
        CONN.commit()


def delete_context(cid: int) -> None:
    with DB_LOCK:
        CONN.execute("DELETE FROM contexts WHERE id=?", (cid,))
        CONN.commit()


# ---------------------------------------------------------------- texts
def read_text_file(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def text_files() -> list[Path]:
    TEXTS_DIR.mkdir(exist_ok=True)
    return sorted(
        (p for p in TEXTS_DIR.iterdir() if p.is_file() and p.suffix.lower() == ".txt"),
        key=lambda p: p.name.lower(),
    )


def title_from(path: Path) -> str:
    stem = (
        re.sub(r"^\d+[\s._-]*", "", path.stem)
        .replace("_", " ")
        .replace("-", " ")
        .strip()
    )
    stem = stem or path.stem
    return stem[:1].upper() + stem[1:]


def list_texts() -> list[dict]:
    out = []
    for i, p in enumerate(text_files(), start=1):
        content = read_text_file(p)
        out.append(
            {
                "num": i,
                "file": p.name,
                "title": title_from(p),
                "words": len(re.findall(r"[A-Za-z]+", content)),
            }
        )
    return out


def get_text(name: str) -> dict:
    for i, p in enumerate(text_files(), start=1):
        if p.name == name:
            return {
                "num": i,
                "file": p.name,
                "title": title_from(p),
                "content": read_text_file(p),
            }
    raise KeyError(name)


def add_text(filename: str, content: str) -> dict:
    stem = (
        re.sub(r"[^\w\s.-]", "", Path(filename).stem, flags=re.UNICODE).strip()
        or "texto"
    )
    existing = text_files()
    nums = [int(m.group(1)) for p in existing if (m := re.match(r"^(\d+)", p.name))]
    nxt = max(nums, default=0) + 1
    if not re.match(r"^\d+", stem):
        stem = f"{nxt:03d}-{stem}"
    path = TEXTS_DIR / f"{stem}.txt"
    if path.exists():
        path = TEXTS_DIR / f"{nxt:03d}-{stem}.txt"
    path.write_text(content, encoding="utf-8")
    return {"file": path.name}


# ---------------------------------------------------------------- lookups
def http_json(url: str) -> object | None:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return {"http_error": e.code} if e.code == 404 else None
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
        return None


def cached(kind: str, q: str, fetch) -> dict:
    key = f"{kind}:{q.lower()}"
    with DB_LOCK:
        row = CONN.execute("SELECT data FROM lookup_cache WHERE q=?", (key,)).fetchone()
    if row:
        return json.loads(row["data"])
    data = fetch(q)
    if data.get("ok"):
        with DB_LOCK:
            CONN.execute(
                "INSERT OR REPLACE INTO lookup_cache(q, kind, data, created) VALUES (?,?,?,?)",
                (key, kind, json.dumps(data, ensure_ascii=False), now()),
            )
            CONN.commit()
    return data


def fetch_translation(q: str) -> dict:
    url = "https://api.mymemory.translated.net/get?" + urllib.parse.urlencode(
        {"q": q, "langpair": "en|pt-br"}
    )
    data = http_json(url)
    if not isinstance(data, dict):
        return {"ok": False, "main": "", "alternatives": []}
    main = (data.get("responseData") or {}).get("translatedText") or ""
    alts: list[str] = []
    for m in data.get("matches") or []:
        t = str(m.get("translation", "")).strip()
        if (
            t
            and t.lower() != main.lower()
            and t.lower() not in (a.lower() for a in alts)
        ):
            alts.append(t)
    return {"ok": bool(main), "main": main, "alternatives": alts[:5]}


def fetch_definition(q: str) -> dict:
    url = "https://api.dictionaryapi.dev/api/v2/entries/en/" + urllib.parse.quote(
        q.lower()
    )
    data = http_json(url)
    if not isinstance(data, list) or not data:
        # resposta válida "não encontrado" também é cacheada
        return {"ok": isinstance(data, dict), "phonetic": "", "meanings": []}
    phonetic = ""
    meanings = []
    for entry in data:
        phonetic = (
            phonetic
            or entry.get("phonetic")
            or next(
                (p.get("text") for p in entry.get("phonetics", []) if p.get("text")), ""
            )
        )
        for m in entry.get("meanings", []):
            defs = [
                {"definition": d.get("definition", ""), "example": d.get("example", "")}
                for d in m.get("definitions", [])[:3]
            ]
            meanings.append({"pos": m.get("partOfSpeech", ""), "definitions": defs})
    return {"ok": True, "phonetic": phonetic or "", "meanings": meanings[:4]}


def lookup(q: str, with_definition: bool) -> dict:
    q = " ".join(q.split())[:500]
    out = {"q": q, "translation": cached("tr", q, fetch_translation)}
    if with_definition:
        out["definition"] = cached("def", q, fetch_definition)
    return out


# ---------------------------------------------------------------- http
MIME = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "EnglishReader/1.0"

    def log_message(self, fmt: str, *args) -> None:  # silencioso
        pass

    # helpers
    def send_json(self, obj: object, status: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def serve_static(self, rel: str) -> None:
        path = (STATIC_DIR / rel).resolve()
        if STATIC_DIR not in path.parents or not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        body = path.read_bytes()
        self.send_response(200)
        self.send_header(
            "Content-Type",
            MIME.get(path.suffix, "application/octet-stream") + "; charset=utf-8",
        )
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def route(self, method: str) -> None:
        parsed = urllib.parse.urlparse(self.path)
        parts = [
            urllib.parse.unquote(p) for p in parsed.path.strip("/").split("/") if p
        ]
        qs = urllib.parse.parse_qs(parsed.query)
        try:
            if not parts or parts[0] != "api":
                if method != "GET":
                    self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)
                    return
                self.serve_static("/".join(parts) or "index.html")
                return
            api = parts[1:]
            match (method, api):
                case ("GET", ["texts"]):
                    self.send_json(list_texts())
                case ("GET", ["texts", name]):
                    self.send_json(get_text(name))
                case ("POST", ["texts"]):
                    d = self.read_json()
                    self.send_json(
                        add_text(
                            str(d.get("filename", "texto")), str(d.get("content", ""))
                        ),
                        201,
                    )
                case ("GET", ["lookup"]):
                    q = (qs.get("q") or [""])[0]
                    full = (qs.get("def") or ["1"])[0] != "0"
                    self.send_json(lookup(q, full))
                case ("GET", ["words"]):
                    self.send_json(list_words())
                case ("POST", ["words"]):
                    self.send_json(save_word(self.read_json()), 201)
                case ("PUT", ["words", wid]):
                    self.send_json(update_word(int(wid), self.read_json()))
                case ("DELETE", ["words", wid]):
                    delete_word(int(wid))
                    self.send_json({"ok": True})
                case ("POST", ["words", wid, "review"]):
                    self.send_json(
                        review_word(int(wid), bool(self.read_json().get("ok")))
                    )
                case ("DELETE", ["contexts", cid]):
                    delete_context(int(cid))
                    self.send_json({"ok": True})
                case _:
                    self.send_json({"error": "rota não encontrada"}, 404)
        except KeyError:
            self.send_json({"error": "não encontrado"}, 404)
        except (ValueError, json.JSONDecodeError) as e:
            self.send_json({"error": str(e)}, 400)

    def do_GET(self) -> None:
        self.route("GET")

    def do_POST(self) -> None:
        self.route("POST")

    def do_PUT(self) -> None:
        self.route("PUT")

    def do_DELETE(self) -> None:
        self.route("DELETE")


def main() -> None:
    init_db()
    TEXTS_DIR.mkdir(exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    url = f"http://{HOST}:{PORT}/"
    print(f"Leitor de inglês rodando em {url}  (Ctrl+C para sair)")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nEncerrado.")


if __name__ == "__main__":
    main()
