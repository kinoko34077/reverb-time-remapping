# Reverb Time Remapping

残響の時間発展と音波の振動を分離し、原音・IR・Wetの時間参照を独立制御する音響実験用Webアプリ。

**正規版Bのみが現行の開発・製品受入対象です。** 公開B版（開発中）：<https://kinoko34077.github.io/reverb-time-remapping/app-b/>

上位要求と残件は [#1](https://github.com/kinoko34077/reverb-time-remapping/issues/1)、総合是正・最新要求は [#21](https://github.com/kinoko34077/reverb-time-remapping/issues/21)、正式ロードマップは [#61](https://github.com/kinoko34077/reverb-time-remapping/issues/61)、UI/UX・API責務分離は [#48](https://github.com/kinoko34077/reverb-time-remapping/issues/48) を参照してください。技術正本は [実験仕様](docs/SPECIFICATION.md) と [時間モデル](docs/TIME_MODEL_CONTRACT.md)。開発運用は [devflow](https://github.com/kinoko34077/devflow/blob/main/AGENTS.md) に従います。

## 開発境界

- BのUIは機能APIを呼び出し、状態・適用結果を表示する。機能・処理順序・実行状態は画面から分離する。既存DSP、ATF/FW等の機能APIは必要な範囲で再利用する。
- B v2は `app-b/main.mjs` から独立機能APIへ接続し、旧コントローラをimportしない。実入口・保証移管は [B v2 受入表](docs/B_V2_ENTRY_ACCEPTANCE.md) を参照。背景再生・音程保持・連続PCM・寄与別Freeze・実機/聴感等の完成条件は維持する。
- 旧UI互換・旧版の動作維持や機能追従は要求しない。Bと共通機能の必要回帰、安全性、音響契約は保証対象とする。

## 歴史的参考版

- A保存版 `app-a/` は `7088764608d7f22542a55aad249cca45c5372fe6` の `app/`（tree `803c7323c9b0686ba17010a1ddd7b50bcb7d9819`）を保存したUI。厳密な当時の全実装は保存元commitから参照する。
- 旧 `app/` とMuse `prototype/` は履歴・参考資産。現行機能との互換性を保証しない。旧版の削除・URL変更は今回行わない。
- 正規版A/B（UI世代）と計画A/B（ロードマップ世代）は別概念。旧計画A #4は履歴。
