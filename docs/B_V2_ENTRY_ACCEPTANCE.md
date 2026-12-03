# B v2 実入口・保証移管（候補）

#48 D7 / #61 N2。app-b/ 同一入口を独立APIへ切替える候補。公開・最終受入は別。
旧Bの固有DOM・CSS・A起動・旧rail外観は履歴であり互換保証しない。必要な音響・安全・状態保証を移管する。旧 app/ の他試験は当面すべて実行し、保証を移管するまで退役しない。

| 旧 ui-b-workspace の観測 | 新Bの対応試験 |
|---|---|
| 起動・実再生・先頭停止、失敗・復帰 | ui-b-workspace（同じ app-b/ 実入口、生成値拒否・破損ファイルlast-good）／audition-engine（実PCM・出力・失敗） |
| 詳細開閉で素材/設定/再生保持、Mix | ui-b-workspace（revision/clock/Mix/BYPASS/A-B）／b-v2-workspace（実入口） |
| IR Freeze/解除、精密桁入力・取消、範囲/端点・枠移動 | b-v2-workspace（実入口）／audition-engine.test（API） |
| IR Window / Spectral 選択の共有 | b-v2-workspace（実端点、範囲移動、有限再合成）／IR selection/engine契約。方式往復の追加検証は残件 |
| Source/Wet範囲・速度・反復、実スクラブ、観察 | b-v2-workspace（実入口）／scrub-pair/共有ATF・実PCM |
| 狭幅/回転・波形 | 両B実入口試験（320/390/844/1280）、物理端末・触覚は未確認 |
| A/旧B DOM、旧rail/文言への固定assert | 対象外。機能保証に対応する上記観測へ移管、旧版はGit履歴に保持 |
| 旧app import/DOM依存の禁止 | b-entry-boundary.test・実HTTP request観測 |
| PCM128連続性、出力保護、共通DSP/ピン/意味契約 | 既存すべての単体/ブラウザ試験を維持（CI変更なし）。既存失敗の根治未達 |

候補のB公開前には必要CI・正式Review・実入口の受入を満たす。T3実時間・通常IRの独立原音/励振・物理端末・聴感等の親受入は別。旧UI固有の検証と共通音響の検証を混同しない。

旧 material-spectrum.browser の精密周波数・実PCM参照・スペクトログラム時刻/Hz/dB測定は新B実入口へ移管。素材分析はBypass後も取得できる独立参照であり、実Wet分岐の消音を別途測る。旧DOMでのunavailable表示は仕様ではない。計測値は丸め前のbin/centerFrameと同じデータをcanvas metadataに保持し、画面の丸め表示と照合する。


旧 `ir-window-wave.browser.test.mjs` はB実入口へ移管。B端点・ドラッグ中適用revision不変・範囲幅を保つ移動は `b-v2-workspace`、A端点の静止pointer非漂移・再描画後のhit・通常wheelのIR参照操作・Ctrl+wheelの音響非変更・素材終端範囲は移管後の `ir-window-wave` が検証する。旧画面の窓start/length欄をwheelで移動する固有挙動はSPEC 11.1/11.2のBの参照時刻操作・独立範囲handleに置換し、同一DOM/数値欄の挙動を受入条件としない。共有ATFの端点交差・幅維持・境界試験は保持。旧app/コードと公開URLは変更しない。

長尺MP3のB保証補強候補: `b-v2-workspace.browser.test.mjs` の既存3分ステレオfixtureで2秒正配置、末尾近傍の共通位置seek・原音固定、原音終了後のWet参照、実PCM窓の有限値とDryゼロ、独立Wet再生時計の進行・停止を検証する。旧 `three-minute-mp3.browser.test.mjs` の負配置・長尺波形操作・範囲/反復・独立方向等の未移管保証は維持し、旧試験は削除しない。音切れ・聴感・全長連続再生の受入とは別。
