# Reverb Time Remapping

残響の時間発展と音波の振動を分離し、原音・IR・Wetの時間参照を独立制御する音響実験用Webアプリ。

正規版A（再設計前のUI）は `app-a/` に退避しています。現行公開入口 `app/` はこの退避工程では変更せず、Muse実験版は `prototype/` に保持します。正規版は公開・開発中で、現行画面には旧分類の7方式が実装されています。最新要求では方式数を完成条件とせず、通常/詳細の共通操作体系、寄与別残響時間制御、全長連続試聴、Muse操作性、実音源の聴感と物理端末受入を追跡します。上位要求と残件は [Issue #1](https://github.com/kinoko34077/reverb-time-remapping/issues/1)、全体回帰・制約・開発配分は [Issue #21](https://github.com/kinoko34077/reverb-time-remapping/issues/21)、正式ロードマップは [計画B #61](https://github.com/kinoko34077/reverb-time-remapping/issues/61)、利用者起点UI/UXの再設計は [Issue #48](https://github.com/kinoko34077/reverb-time-remapping/issues/48) を参照してください。

公開版: <https://kinoko34077.github.io/reverb-time-remapping/app/>

Muse実験版: <https://kinoko34077.github.io/reverb-time-remapping/prototype/>

開発運用: https://github.com/kinoko34077/devflow/blob/main/AGENTS.md

## 正規版Aの保存境界

- 保存元: `7088764608d7f22542a55aad249cca45c5372fe6` の `app/`（Git tree `803c7323c9b0686ba17010a1ddd7b50bcb7d9819`）。`app-a/` はこのUIツリーをそのまま保存したものです。
- `src/` と `shared/` は共通の実装を参照し、DSP・再生機構・共有部品を別管理しません。保存元commitで当時の全実装も復元できます。現在の共通機構を使うA版と、保存元全体の厳密な歴史再現は区別します。
- `app/` と `app-a/` の同一UIは退避時点の一時的な重複です。A版は比較用の保存UIとして扱い、並行して同じ機能の改修を繰り返すことはしません。
- 正規版A/B（UIの世代）と、計画A/B（開発ロードマップ）は別概念です。正規版Bの設計・実装はこの退避工程の対象外です。

## 正規版B（開発中）

- 独立入口 `app-b/`。現行 `app/` と保存版 `app-a/` は保持。UI/UX計画は #48 の comment 7283998264。U1では既存 controller と共有部品を共用し、独立レイアウト・初回再生・基本操作を接続する。A/B設定snapshot・全体波形・完全な残響時計は後続工程。
