import {DatabaseSync} from 'node:sqlite';

export function createWatchlist(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE IF NOT EXISTS watchlist (
    ticker TEXT PRIMARY KEY, company TEXT, cik INTEGER, refreshed TEXT, releases TEXT NOT NULL DEFAULT '[]', error TEXT
  )`);
  const all = db.prepare('SELECT * FROM watchlist ORDER BY ticker');
  const one = db.prepare('SELECT * FROM watchlist WHERE ticker = ?');
  const save = db.prepare(`INSERT INTO watchlist (ticker, company, cik, refreshed, releases, error)
    VALUES (?, ?, ?, ?, ?, NULL)
    ON CONFLICT(ticker) DO UPDATE SET company=excluded.company, cik=excluded.cik,
      refreshed=excluded.refreshed, releases=excluded.releases, error=NULL`);
  const fail = db.prepare(`INSERT INTO watchlist (ticker, error) VALUES (?, ?)
    ON CONFLICT(ticker) DO UPDATE SET error=excluded.error`);
  const remove = db.prepare('DELETE FROM watchlist WHERE ticker = ?');
  const unpack = row => row && ({...row,releases:JSON.parse(row.releases)});
  return {
    list:() => all.all().map(unpack),
    get:ticker => unpack(one.get(ticker)),
    save(result) {
      save.run(result.ticker,result.company,result.cik ?? null,new Date().toISOString(),JSON.stringify(result.releases));
      return this.get(result.ticker);
    },
    fail(ticker,error) {fail.run(ticker,error);return this.get(ticker);},
    remove:ticker => remove.run(ticker).changes > 0,
  };
}
