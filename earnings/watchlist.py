import json
import sqlite3
from datetime import datetime, timezone
from threading import RLock


class Watchlist:
    def __init__(self,path=":memory:"):
        self.db = sqlite3.connect(path,check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.lock = RLock()
        self.db.execute("""CREATE TABLE IF NOT EXISTS watchlist (
            ticker TEXT PRIMARY KEY, company TEXT, cik INTEGER, refreshed TEXT, releases TEXT NOT NULL DEFAULT '[]', error TEXT
        )""")
        self.db.commit()

    @staticmethod
    def unpack(row):
        if row:
            return {**dict(row),"releases":json.loads(row["releases"])}

    def list(self):
        with self.lock:
            return [self.unpack(row) for row in self.db.execute("SELECT * FROM watchlist ORDER BY ticker")]

    def get(self,ticker):
        with self.lock:
            return self.unpack(self.db.execute("SELECT * FROM watchlist WHERE ticker=?",(ticker,)).fetchone())

    def save(self,result):
        with self.lock,self.db:
            self.db.execute("""INSERT INTO watchlist (ticker,company,cik,refreshed,releases,error)
              VALUES (?,?,?,?,?,NULL) ON CONFLICT(ticker) DO UPDATE SET company=excluded.company,cik=excluded.cik,
              refreshed=excluded.refreshed,releases=excluded.releases,error=NULL""",
              (result["ticker"],result["company"],result.get("cik"),datetime.now(timezone.utc).isoformat(),
               json.dumps(result["releases"],ensure_ascii=False)))
            return self.get(result["ticker"])

    def fail(self,ticker,error):
        with self.lock,self.db:
            self.db.execute("""INSERT INTO watchlist (ticker,error) VALUES (?,?)
                             ON CONFLICT(ticker) DO UPDATE SET error=excluded.error""",(ticker,error))
            return self.get(ticker)

    def remove(self,ticker):
        with self.lock,self.db:
            return self.db.execute("DELETE FROM watchlist WHERE ticker=?",(ticker,)).rowcount > 0
