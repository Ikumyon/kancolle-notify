---
name: 艦これ通知
description: 管理画面とセットアップの共通スタイル
colors:
  text: "#192332"
  muted: "#58687b"
  line: "#dfe4eb"
  soft: "#f5f6f8"
  accent: "#245bce"
  tint: "#e7efff"
  danger: "#b02b35"
  success: "#087452"
  surface: "#ffffff"
typography:
  body:
    fontFamily: '"Segoe UI", "Yu Gothic UI", "Hiragino Sans", "Noto Sans JP", Meiryo, sans-serif'
    fontSize: "15px"
    lineHeight: 1.6
  heading:
    fontSize: "1.65rem"
    lineHeight: 1.4
    letterSpacing: "-0.02em"
  countdown:
    fontSize: "clamp(42px, 5.1vw, 76px)"
    lineHeight: 1.18
    letterSpacing: "-0.03em"
rounded:
  control: "7px"
  alert: "8px"
  next: "14px"
spacing:
  row: "10px"
  stack: "16px"
components:
  button:
    rounded: "{rounded.control}"
    padding: "8px 12px"
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.surface}"
  button-danger:
    textColor: "{colors.danger}"
  input:
    rounded: "{rounded.control}"
    padding: "8px 12px"
  step:
    backgroundColor: "{colors.tint}"
    rounded: "{rounded.control}"
  next:
    backgroundColor: "#eff5ff"
    rounded: "{rounded.next}"
---

# 艦これ通知の画面設計

## Overview

**次の完了と残り時間がすぐに読める管理画面**

白い作業面に濃い文字を置き、左側の薄い灰色の領域で目的を選ぶ。管理画面では次の予定に視線を集め、セットアップでは現在の手順で必要な入力に集中できるようにする。

- 青で選択位置と主操作を示す。
- 状態は色と短い日本語で伝える。

## Colors

本文には `text`、時刻の補足や説明には `muted`、区切りには `line` を使う。主操作は `accent`、削除や登録の失効は `danger`、完了は `success` で示す。

## Typography

共通の書体は [base.css](apps/ui/base.css) に定義する。数字には等幅数字を指定し、時計の更新で位置がずれないようにする。次の予定では残り時間を最も大きく、一覧では残り時間を18pxで表示する。

## Layout

- 管理画面は左に幅220pxのメニュー、右に最大幅1320pxの作業面を配置する。幅900px以下でメニューを折り畳み、630px以下で予定を左右2列に組み替える。
- セットアップは左に幅220pxの手順一覧、右に最大幅900pxのフォームを置く。幅760px以下では現在の手順だけを上部に表示する。

## Elevation & Depth

共通の操作部品に影は付けない。薄い背景色で次の予定をまとめ、一覧と設定項目を横罫線と余白で区切る。

## Shapes

入力欄とボタンの角は小さく丸め、次の予定はより大きな角丸で囲む。手順番号は円形、セットアップの目的選択は行全体を押せる長方形とする。

## Components

- タイマーは次の完了、絞り込みと手動予約、完了順の一覧の順に置く。種別アイコンには名称を添える。
- 設定はクラウド通知、端末側の通知、接続に分ける。通知履歴、登録端末と招待、診断ログはそれぞれ独立した画面で扱う。
- セットアップは目的に応じた手順だけを表示する。戻る操作は左、次の操作は右に置き、削除には明示的な確認を求める。
- 共通ボタンと通常の入力欄は高さ40px以上。ホバー時は背景や枠色を変え、キーボード操作時は青い輪郭でフォーカスを示す。無効時は不透明度を58%に下げる。

## Do's and Don'ts

### Do:

- **Do** 完了時刻と通知時刻を区別する。
- **Do** 未接続と予定なしを別の文言で示す。

### Don't:

- **Don't** 認証情報を常時表示しない。
- **Don't** 目的ごとに装飾的なカードを並べない。
