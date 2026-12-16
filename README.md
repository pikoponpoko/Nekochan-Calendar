# Nekochan-Calendar

アニメーション映画祭の応募カレンダー（https://calendar.pikopon.net/ 、`nekochan-calendar.pikoponpoko.workers.dev` も継続稼働）。

- 映画祭データは Workers KV（`cal:data`）にあり、`index.html` の `/*@DATA@*/` に配信時に埋め込む。KV が空のときは `src/seed.json` を使う。`seed.json` は初期値なので、本番の最新データは KV 側。
- 参加歴など非公開のデータは `cal:priv`。オーナーとしてログインしたときだけ埋め込む。
- 編集は MCP（`/mcp`）から。OAuth（パスワードで許可）か、API キーの Bearer で接続する。変更は `cal:log` に記録され、`undo_last_change` で戻せる。
- `/api/me/plan`（応募予定）と `/api/me/gcal`（Googleカレンダーの対応表）はオーナーか API キーで読み書きできる。
- プレビュー環境は本番と KV を共有するので、本番以外のホストではキーに `pv:` を付けて分けている。
