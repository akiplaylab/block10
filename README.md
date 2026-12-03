# ブロック 10

ブロック 10 は、足し算を通して数の組み合わせを楽しく学び、計算力の土台をつくるゲームです。

[![ブロック 10 であそぶ。虹の下に「8 + ? = 10」の式と青いブロック8個・空の点線スロット2個](public/ogp.png)](https://akiplaylab.github.io/block10/)

**[ブロック 10 であそぶ](https://akiplaylab.github.io/block10/)**

## ドキュメント

- [教育理念](docs/Philosophy.md)
- [利用ガイド](docs/UserGuide.md)
- [仕様書](docs/Specification.md)
- [開発ガイド](docs/Development.md)

## GitHub Pages への公開

GitHub Actions は `main` を [本番](https://akiplaylab.github.io/block10/) に公開します。[PR プレビュー一覧](https://akiplaylab.github.io/block10/test/) には、同一リポジトリのブランチから `main` に向けたオープン PR のうち、ビルドに成功したものが並びます。各プレビューのパスは `/block10/test/pr-<PR 番号>/` です。

`main` への push と、PR の作成・更新・再オープン・クローズ・編集の通知で自動更新します。マージやクローズ、ベースブランチの `main` からの変更に伴い、対象のプレビューを削除します。

マージ競合などで `pull_request` の通知が実行されない場合は、リポジトリの「Actions」→「Deploy to GitHub Pages」→「Run workflow」を開き、ブランチに `main` を選んで手動実行します。

## ライセンス

ブロック 10 は [MIT License](LICENSE) のもとで公開されています。

配布物に含まれる Vite のポリフィルの著作権表示とライセンスは [第三者ライセンス通知](public/THIRD-PARTY-NOTICES.txt) に記載しています。
