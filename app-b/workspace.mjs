import {createWorkspaceWave} from "./workspace-wave.mjs";
import {editAxisRange} from "../src/axis-range.mjs";
import {spectralSelection,editSharedIRSelection} from "../src/ir-selection.mjs";
import {createSpectrumPlot} from "../ui/spectrum-plot.mjs";
import {createMaterialSpectrogramView} from "../ui/material-spectrogram-view.mjs";
import {createDigitWheelPicker} from "../shared/fw/digit-wheel-picker.mjs";

// The view owns focus, disclosure, drafts and graph viewport only.
// Every audio action and measurement is requested through the engine API.
export function mountAuditionWorkspace(root,engine){
  root.innerHTML=`<main class="rtr-workspace">
<header><strong>Reverb Time Remapping</strong><button data-action="detail" aria-expanded="false">詳細</button></header>
<section class="materials">
  <div class="material-picker"><strong>原音 <span data-source-name>—</span></strong><button type="button" data-action="choose-source" aria-label="原音ファイルを選択">ファイルを選択</button><input data-source-file type="file" hidden accept="audio/mpeg,audio/mp3,.mp3,audio/wav,audio/x-wav,.wav,audio/ogg,.ogg,audio/mp4,.m4a,audio/aac,.aac,audio/flac,.flac,audio/*"><label>音源<select data-source><option value="" disabled>ファイル素材</option><option value="piano-like">ピアノ</option><option value="sine">サイン波</option><option value="chord">和音</option><option value="impulse">インパルス</option><option value="noise">ノイズ</option><option value="drums-like">ドラム</option><option value="square">矩形波</option><option value="saw">鋸歯状波</option></select></label><details data-source-params><summary>生成設定</summary><label data-source-duration-row>長さ <input data-source-duration type="number" step="any" inputmode="decimal"> s</label><label data-source-frequency-row>周波数 <input data-source-frequency type="number" step="any" inputmode="decimal"> Hz</label></details></div>
  <div class="material-picker"><strong>IR <span data-ir-name>—</span></strong><button type="button" data-action="choose-ir" aria-label="IRファイルを選択">ファイルを選択</button><input data-ir-file type="file" hidden accept="audio/mpeg,audio/mp3,.mp3,audio/wav,audio/x-wav,.wav,audio/ogg,.ogg,audio/mp4,.m4a,audio/aac,.aac,audio/flac,.flac,audio/*"><label>IR<select data-ir><option value="" disabled>ファイル素材</option><option value="dense">高密度</option><option value="delay">Delay</option><option value="sparse">多重反射</option><option value="band-decay">帯域別減衰</option></select></label><details data-ir-params><summary>生成設定</summary><label data-ir-duration-row>長さ <input data-ir-duration type="number" step="any" inputmode="decimal"> s</label></details></div>
  <div class="control-row material-status"><output data-status role="status">未準備</output><button data-action="retry" hidden>再試行</button><button data-action="cancel-preparation" hidden>取消</button></div>
</section>
<section class="transport"><div class="control-row"><button data-action="play" aria-label="再生">▶</button><button data-action="pause" aria-label="一時停止">Ⅱ</button><button data-action="stop" aria-label="停止">■</button><label class="transport-seek">共通位置 <input data-common-position type="number" step="any" inputmode="decimal" aria-label="共通再生位置（秒）" disabled> s <output data-common-end> / —</output></label><span class="grow"></span><button data-action="bypass" aria-pressed="false">Bypass</button><button data-action="excitation" aria-pressed="false" hidden>入力停止</button><button data-action="trigger-impulse" hidden disabled>再励振</button></div><div class="transport-notices"><small data-output-route aria-live="polite"></small><small data-excitation-status hidden></small></div>
<div class="control-row" data-source-controls hidden>
<label>原音速度 <input data-source-speed type="number" step="any" inputmode="decimal" aria-label="原音速度"> ×</label>
<button type="button" data-action="source-unit">1×</button><label>原音反復 <select data-source-boundary><option value="zero">なし</option><option value="repeat">反復</option><option value="pingpong">往復</option></select></label>
<label>A <input data-source-start type="number" min="0" step="any" inputmode="decimal"> s</label><button type="button" data-action="source-start-here" aria-label="現在の原音位置をAに指定">A</button><label>B <input data-source-end type="number" min="0" step="any" inputmode="decimal"> s</label><button type="button" data-action="source-end-here" aria-label="現在の原音位置をBに指定">B</button><button type="button" data-action="source-full-range">原音全範囲</button></div>
<div data-source-wave class="wave-area"><div class="overview"><canvas data-overview tabindex="0" role="slider" aria-label="原音全体波形"></canvas><span data-range class="wave-overview-selection" hidden></span><i data-position></i><button type="button" data-range-move role="slider" aria-label="原音範囲を幅を保って移動" hidden>↔</button></div>
<details data-source-detail><summary>原音拡大波形</summary><div class="detail-wave wave-detail-wrap"><canvas data-detail tabindex="0" role="slider" aria-label="原音拡大波形"></canvas><span data-edge-a class="wave-marker wave-marker-a" hidden>A</span><span data-edge-b class="wave-marker wave-marker-b" hidden>B</span><span class="wave-data-status" role="status" aria-live="polite"></span><button type="button" class="wave-channel-toggle" aria-label="波形表示: 左右" hidden>LR</button><div class="ruler">${Array.from({length:5},()=>'<span data-ruler-tick></span>').join("")}</div></div>
<div class="control-row"><button data-zoom-out aria-label="原音縮小">−</button><output data-zoom-label>—</output><button data-zoom-in aria-label="原音拡大">＋</button><button data-action="source-here">再生位置へ</button><button data-action="source-view" aria-pressed="false">表示移動</button></div></details></div></section>
<section class="reverb"><div class="control-row"><strong>残響時間</strong><label>対象 <select data-reverb-target aria-label="残響操作対象"><option value="ir">IR</option><option value="wet">合成済みWet</option><option value="contribution" disabled>発生済み寄与（実時間・疎入力）</option></select></label><span class="grow"></span><output data-target>現在入力へのIR</output></div>
<div class="control-row"><button data-action="full-range">全範囲</button><output data-range-label>—</output><span class="grow"></span><button data-action="save-a">A保存</button><button data-action="save-b">B保存</button></div>
<div class="control-row" data-time-controls><button data-action="reverse" aria-label="逆行">◀</button><button data-action="freeze" aria-pressed="false">固定</button><button data-action="forward" aria-label="順行">▶</button><button data-action="unit-rate">1×</button><label>速度 <input data-rate type="number" step="any"> ×</label><button data-digit-for="rate" type="button" aria-label="速度の桁入力" aria-haspopup="dialog" aria-expanded="false">桁</button><label>境界<select data-boundary><option value="zero">反復なし</option><option value="repeat">反復</option><option value="pingpong">往復</option></select></label><label>残響参照 <input data-reference type="number" min="0" step="any"> s</label><button data-digit-for="reference" type="button" aria-label="位置の桁入力" aria-haspopup="dialog" aria-expanded="false">桁</button></div>
<div data-ir-wave class="wave-area"><div class="overview"><canvas data-overview tabindex="0" role="slider" aria-label="IR全体波形"></canvas><span data-range class="wave-overview-selection" hidden></span><i data-position></i><button type="button" data-range-move role="slider" aria-label="IR範囲を幅を保って移動" hidden>↔</button></div>
<div class="control-row" data-overview-actions hidden><button type="button" data-build-overview hidden>全体波形を計算</button><small data-overview-status></small></div>
<div class="detail-wave wave-detail-wrap"><canvas data-detail tabindex="0" role="slider" aria-label="IR拡大波形"></canvas><span data-edge-a class="wave-marker wave-marker-a" hidden>A</span><span data-edge-b class="wave-marker wave-marker-b" hidden>B</span><span class="wave-data-status" role="status" aria-live="polite"></span><button type="button" class="wave-channel-toggle" aria-label="波形表示: 左右" hidden>LR</button><div class="ruler">${Array.from({length:5},()=>'<span data-ruler-tick></span>').join("")}</div></div>
<div class="control-row"><button data-action="viewport" aria-pressed="false">表示移動</button><button data-zoom-out aria-label="縮小">−</button><output data-zoom-label>—</output><button data-zoom-in aria-label="拡大">＋</button><span class="grow"></span><label class="compact">A <input data-start type="number" step="any" min="0"> s</label><button data-digit-for="start" type="button" aria-label="Aの桁入力" aria-haspopup="dialog" aria-expanded="false">桁</button><label class="compact">B <input data-end type="number" step="any" min="0"> s</label><button data-digit-for="end" type="button" aria-label="Bの桁入力" aria-haspopup="dialog" aria-expanded="false">桁</button></div></div>
<div class="control-row"><small data-capability>発生済み残響のFreezeは未接続</small><span class="grow"></span><button data-action="recall-a" disabled>A</button><button data-action="recall-b" disabled>B</button></div></section>
<section class="mix"><label>Wet <input data-wet type="range" min="0" max="100" step=".1" value="50"><output data-wet-value>50%</output><small data-wet-mode></small></label><label>出力 <input data-gain type="range" min="0" max="100" step="1" value="100"><output data-gain-value>100%</output></label><div class="control-row" aria-label="保護後出力ピーク"><small>出力ピーク L/R</small><output data-output-level>—</output></div></section>
<details class="analysis"><summary>スペクトラム</summary><label>計測対象 <select data-analysis-target><option value="material">Dry / Wet 素材</option><option value="branches">Dry / Wet 実分岐</option><option value="output" selected>保護後出力</option></select></label><small data-analysis-basis>保護後の実出力</small><div class="legend" hidden><span>Dry</span><span>Wet</span></div><canvas data-spectrum tabindex="0" aria-label="Dry Wet 周波数測定"></canvas><output data-measure>—</output></details>
<details class="comparison-wave"><summary>比較波形</summary><div class="control-row"><label>素材 <select data-comparison-series><option value="wet">Wet</option><option value="reconstructed-ir">再合成IR</option></select></label><button data-action="comparison-here">現在位置へ</button><small data-comparison-basis></small></div><div data-comparison-wave class="wave-area"><div class="overview"><canvas data-overview tabindex="0" role="slider" aria-label="比較素材全体波形"></canvas><span data-range class="wave-overview-selection" hidden></span><i data-position></i></div><div class="control-row" data-overview-actions hidden><button type="button" data-build-overview hidden>全体波形を計算</button><small data-overview-status></small></div><div class="detail-wave wave-detail-wrap"><canvas data-detail tabindex="0" role="slider" aria-label="比較素材拡大波形"></canvas><span data-edge-a class="wave-marker wave-marker-a" hidden>A</span><span data-edge-b class="wave-marker wave-marker-b" hidden>B</span><span class="wave-data-status" role="status" aria-live="polite"></span><button type="button" class="wave-channel-toggle" aria-label="波形表示: 左右" hidden>LR</button><div class="ruler">${Array.from({length:5},()=>'<span data-ruler-tick></span>').join("")}</div></div><div class="control-row"><button data-zoom-out aria-label="比較波形縮小">−</button><output data-zoom-label>—</output><button data-zoom-in aria-label="比較波形拡大">＋</button></div></div></details>
<details class="spectrogram"><summary>スペクトログラム</summary><label>分析対象 <select data-spectrogram-series><option value="ir">IR</option><option value="reconstructed-ir">再合成IR</option><option value="source">原音</option><option value="wet">Wet素材</option></select></label><label>操作 <select data-spectrogram-operation aria-label="スペクトログラム操作"><option value="measure">計測</option><option value="position">位置</option><option value="range">範囲</option></select></label><button type="button" data-spectrogram-here hidden>現在位置周辺</button><small data-spectrogram-status></small><canvas data-spectrogram tabindex="0" aria-label="時刻・周波数・レベルの測定" style="display:block;width:100%;height:180px;touch-action:none"></canvas><output data-spectrogram-measure></output></details>
<section class="experiment" hidden><div class="control-row"><label>処理戦略<select data-strategy><option value="normal">通常畳み込み</option><option value="reverse">逆配置畳み込み</option><option value="ir-window">IR範囲</option><option value="ir-spectral">有限IR再合成</option><option value="wet-spectral">合成済みWet・位相再合成</option><option value="wet-buffer">合成済みWet・raw比較</option><option value="integrated-live">寄与別実時間（疎入力）</option><option value="integrated-reference" disabled>有限寄与別参照</option></select></label><label>配置(ms)<input data-placement type="number" step="1" value="0"></label></div><div class="control-row"><label>試聴<select data-solo><option value="mix">Mix</option><option value="dry">Dry</option><option value="wet">Wet</option></select></label><label>比較音量<select data-calibration><option value="natural">自然</option><option value="compensated">補正</option></select></label></div>
<details class="contribution-experiment"><summary>T3 有限寄与別試聴（事前計算）</summary>
<small>インパルス等の疎な入力向け。励振終了後も保持済み寄与を再進行。実時間操作ではありません。</small>
<div class="control-row"><label>固定開始 <input data-t3-hold-start type="number" min="0" step=".01" value=".1"> s</label><label>固定終了 <input data-t3-hold-end type="number" min="0" step=".01" value=".5"> s</label><label>再進行速度 <input data-t3-resume type="number" step=".1" value="1"> ×</label></div>
<div class="control-row"><label>励振終了 <input data-t3-excitation type="number" min="0" step=".01" value=".1"> s</label><label>出力長 <input data-t3-output type="number" min="0" step=".01" value="1"> s</label><button data-action="t3-reference">有限試聴を準備</button><output data-t3-status></output></div></details></section>
</main>`;
  const $=selector=>root.querySelector(selector),action=name=>$('[data-action="'+name+'"]');
  let state=engine.getState(),rangeDraft=null,dead=false,lastAnalysis=0,measuring=false,analysisResults=null,selectedHz=null,raf=0;
  let operationSequence=0,operationReason="";
  function paintStatus(){
    const a=state.applied,pending=state.pending.includes("preparation"),permission=state.pending.includes("playback-permission");
    const el=$("[data-status]");
    const text=pending?(a?"素材準備中 · 適用中の音を維持":"素材準備中"):permission?"再生許可待ち · 素材の選択は可能":state.error?.reason??(operationReason||(a?(state.transport.running?"再生中":"準備済み"):"未準備"));
    if(el.textContent!==text){el.textContent=text;el.title=text;}
  }
  function operationStatus(reason=""){operationReason=reason;paintStatus();}
  const call=async promise=>{
    const id=++operationSequence;
    try{
      const r=await promise;
      if(id===operationSequence&&r.status!=="superseded")
        operationStatus(r.status==="accepted"?"":r.reason??r.status);
    }catch(e){if(id===operationSequence)operationStatus(e.message);}
  };
  let viewOnly=false,sourceViewOnly=false;
  const wetMode=()=>["wet-buffer","wet-spectral"].includes(state.applied?.materials.strategy);
  const targetAxis=()=>wetMode()?"wet":"ir";
  const targetMaterial=()=>wetMode()?engine.analysis.describe("wet"):state.applied?.ir;
  const editable=()=>engine.capabilities().ordinaryWet||engine.capabilities().ordinaryIR;
  const timeEditable=()=>engine.capabilities().ordinaryWet||engine.capabilities().ordinaryIRTime;
  const reversedIR=()=>state.requested.materials.strategy==="reverse";
  const rate=()=>state.transport.integrated?.rate??(wetMode()?state.transport.wet?.speed??1:reversedIR()?-1:state.requested.materials.strategy==="ir-spectral"?state.requested.materials.spectral.rate:1);
  const currentRange=()=>{
    const a=state.applied,w=state.transport.wet;if(!a||!editable())return null;
    if(wetMode())return rangeDraft??(w?{axis:"wet",start:w.rangeStartFrame,end:w.rangeEndFrame,sampleRate:a.timeline.sampleRate}:null);
    return rangeDraft??(["ir-window","ir-spectral","reverse"].includes(a.materials.strategy)?a.irRange:{axis:"ir",start:0,end:a.ir.frames,sampleRate:a.ir.sampleRate});
  };
  const editTarget=engine.reverb.editTargetTime;
  const applyEdit=patch=>call(editTarget(patch));
  // One display-only projection for every waveform and marker; commands
  // still use the engine's accepted frames, never the extrapolation.
  let displayFrames=engine.transport.displayFrames();
  const commonFrame=()=>displayFrames.position;
  const wetFrame=()=>displayFrames.wet??commonFrame();
  const sourceFrame=()=>{const t=state.applied?.timeline,s=state.applied?.source;
    return t&&s?Math.max(0,Math.min(s.frames-1,Math.round((t.start+commonFrame())/t.sampleRate*s.sampleRate))):0;};
  // Normal transport is a shared comparison coordinate, not a source-only edit.
  const seekCommon=p=>call(engine.transport.seekCommon(p));
  let sourceRangeDraft=null;
  const sourceRange=()=>{
    const a=state.transport.source;
    if(!a||!engine.capabilities().sourceLoop)return null;
    return sourceRangeDraft??{start:a.start,end:a.end,sampleRate:a.sampleRate,boundary:a.boundary};
  };
  function sourceEdge(edge,frame,r){
    const bounds=editAxisRange({rangeStartFrame:r.start,rangeEndFrame:r.end},edge,frame,state.transport.source.frames);
    return {...r,start:bounds.rangeStartFrame,end:bounds.rangeEndFrame};
  }
  function commitSourceRange(r){
    sourceRangeDraft=null;
    const a=state.transport.source;
    if(!r||!a||!engine.capabilities().sourceLoop||r.sampleRate!==a.sampleRate)return;
    return call(engine.transport.setLoop({domain:"source",sampleRate:r.sampleRate,start:r.start,end:r.end,boundary:r.boundary})).then(refreshSourceDraft);
  }
  function startSourceScrub(p){
    const seek=engine.transport.seekCommon({domain:"source",sampleRate:p.sampleRate,frame:p.frame});
    const play=engine.transport.play();
    return Promise.all([seek,play]).then(results=>results.every(r=>r.status==="accepted"));
  }
  function startWetScrub(p){
    const seek=editTarget({reference:{axis:"wet",sampleRate:p.sampleRate,frame:p.frame}});
    const play=engine.transport.play();
    return Promise.all([seek,play]).then(results=>results.every(r=>r.status==="accepted"));
  }
  const sourceWave=createWorkspaceWave({root:$("[data-source-wave]"),engine,onViewportChange:viewportChanged,series:"source",detail:true,getFrame:sourceFrame,getViewOnly:()=>sourceViewOnly||!!state.transport.integrated,onSeek:seekCommon,getRange:sourceRange,canLiveScrub:()=>engine.capabilities().liveSourceScrub,canStartLiveScrub:()=>engine.capabilities().sourceSpeed,onStartLiveScrub:startSourceScrub,onLiveScrub:p=>void call(engine.transport.scrubSource(p)),
    onRangeDraft:(edge,frame,r)=>sourceRangeDraft=sourceEdge(edge,frame,r),
    onRangeMoveDraft:(delta,r)=>{
      const a=state.transport.source;if(!a)return r;
      const next=editSharedIRSelection(spectralSelection({frames:a.frames,start:r.start,end:r.end,reference:a.frame,looping:a.repeat}),{delta});
      return sourceRangeDraft={...r,start:next.start,end:next.end};
    },
    onRangeCommit:commitSourceRange,onRangeCancel:()=>{sourceRangeDraft=null;}});
  const comparisonName=()=>$("[data-comparison-series]").value;
  // A reference belongs to its own material coordinate. Reconstructed IR
  // is a static output kernel, and T3 has no selected reference excitation.
  function seriesFrame(name){
    const a=state.applied;if(!a)return null;
    if(name==="source")return sourceFrame();
    if(name==="wet")return wetFrame();
    if(name==="ir"&&["normal","reverse","ir-window","ir-spectral"].includes(a.materials.strategy))
      return a.spectral?.startFrame??(a.materials.strategy==="normal"?0:a.irRange?.start??0);
    return null;
  }
  const comparisonFrame=()=>seriesFrame(comparisonName());
  const comparisonSeekable=()=>!state.transport.integrated&&comparisonName()!=="reconstructed-ir"&&engine.analysis.describe(comparisonName())?.domain==="comparison";
  const comparisonWave=createWorkspaceWave({root:$("[data-comparison-wave]"),engine,onViewportChange:viewportChanged,series:"wet",detail:true,getFrame:comparisonFrame,getViewOnly:()=>!comparisonSeekable(),onSeek:seekCommon});
  function updateComparisonWave(){
    if(!$(".comparison-wave").open)return;
    const name=comparisonName(),m=engine.analysis.describe(name);
    comparisonWave.setSeries(m,name);comparisonWave.refresh();
    $("[data-comparison-basis]").textContent=!m?"現在の経路では取得不可":m.basis==="material-reference"?"素材参照計算 · 実出力ではない":m.basis==="constructed-wet"?"再生用合成素材 · 実出力ではない":"準備済み素材 · 実出力ではない";
    action("comparison-here").disabled=!m||!Number.isFinite(comparisonFrame());
    for(const canvas of $("[data-comparison-wave]").querySelectorAll("canvas"))canvas.setAttribute("aria-label",comparisonSeekable()?"比較波形・共通再生位置":"比較波形・参照表示");
  }
  $(".comparison-wave").ontoggle=()=>{if($(".comparison-wave").open){updateComparisonWave();comparisonWave.centerAtFrame(comparisonFrame());}else comparisonWave.setSeries(null);};
  $("[data-comparison-series]").onchange=()=>{updateComparisonWave();comparisonWave.centerAtFrame(comparisonFrame());};
  action("comparison-here").onclick=()=>comparisonWave.centerAtFrame(comparisonFrame());
  action("source-here").onclick=()=>sourceWave.centerAtFrame(sourceFrame());
  action("source-view").onclick=()=>{sourceViewOnly=!sourceViewOnly;action("source-view").setAttribute("aria-pressed",String(sourceViewOnly));sourceWave.refresh();};
  $("[data-source-detail]").ontoggle=()=>{if($("[data-source-detail]").open)sourceWave.centerAtFrame(sourceFrame());};
  const irWave=createWorkspaceWave({root:$("[data-ir-wave]"),engine,onViewportChange:viewportChanged,series:"ir",detail:true,getRange:currentRange,
    getFrame:()=>seriesFrame(targetAxis()),
    getViewOnly:()=>viewOnly||!editable(),canSeek:timeEditable,canLiveScrub:()=>wetMode()&&engine.capabilities().liveWetScrub,canStartLiveScrub:()=>wetMode()&&engine.capabilities().ordinaryWet,onStartLiveScrub:startWetScrub,onLiveScrub:p=>void call(engine.reverb.scrubWet(p)),
    onSeek:p=>applyEdit({reference:{axis:targetAxis(),frame:p.frame,sampleRate:p.sampleRate}}),
    onRangeDraft:(edge,frame,r)=>{
      const result=editAxisRange({rangeStartFrame:r.start,rangeEndFrame:r.end},edge,frame,targetMaterial().frames);
      rangeDraft={...r,start:result.rangeStartFrame,end:result.rangeEndFrame};return rangeDraft;
    },
    onRangeMoveDraft:(delta,r)=>{
      const a=state.applied;if(!a)return r;
      const w=wetMode()?state.transport.wet:null,spectral=state.requested.materials.strategy==="ir-spectral"&&a.spectral;
      const selection=spectralSelection({frames:targetMaterial().frames,start:r.start,end:r.end,reference:w?Math.round(w.frame):spectral?a.spectral.startFrame:r.start,looping:w?w.repeat:spectral&&state.requested.materials.spectral.boundary!=="zero"});
      const next=editSharedIRSelection(selection,{delta});
      rangeDraft={...r,start:next.start,end:next.end,...(w||spectral?{reference:next.reference}:{})};
      return rangeDraft;
    },
    onRangeCommit:r=>{
      rangeDraft=null;
      const {reference,...range}=r;
      applyEdit({range,...(reference===undefined?{}:{reference:{axis:range.axis,frame:reference,sampleRate:range.sampleRate}})});
    },onRangeCancel:()=>{rangeDraft=null;}});
  const specOperation=$("[data-spectrogram-operation]");
  const specName=()=>$("[data-spectrogram-series]").value;
  const spectrogram=createMaterialSpectrogramView({canvas:$("[data-spectrogram]"),summary:$("[data-spectrogram-status]"),measurement:$("[data-spectrogram-measure]"),details:$(".spectrogram"),
    getOperation:()=>specOperation.value,onTimeEdit:p=>{
      const name=specName(),m=engine.analysis.describe(name);
      if(!m||m.seriesRevision!==p.series.seriesRevision||m.domain!==p.series.domain||state.pending.includes("preparation"))return;
      if(name==="source"){
        if(p.mode==="position")void seekCommon({domain:"source",sampleRate:m.sampleRate,frame:p.frame});
        else if(p.mode==="range"){const r=sourceRange();if(r)void commitSourceRange({...r,start:p.start,end:p.end});}
        return;
      }
      if(name!==targetAxis()||!editable())return;
      if(p.mode==="position"&&timeEditable())applyEdit({reference:{axis:name,sampleRate:m.sampleRate,frame:p.frame}});
      else if(p.mode==="range")applyEdit({range:{axis:name,sampleRate:m.sampleRate,start:p.start,end:p.end}});
    }});
  let spectrogramWindow=null;
  function updateSpectrogram(recenter=false){
    if(dead)return;
    const select=$("[data-spectrogram-series]"),name=select.value,m=engine.analysis.describe(name);
    const canReverb=!!m&&name===targetAxis()&&editable();
    const canPosition=!!m&&(name==="source"||canReverb&&timeEditable());
    specOperation.querySelector('[value="position"]').disabled=!canPosition;
    specOperation.querySelector('[value="range"]').disabled=!(canReverb||(name==="source"&&!!sourceRange()));
    if(specOperation.selectedOptions[0]?.disabled)specOperation.value="measure";
    const local=!!m?.bounded&&m.basis!=="prepared-material"&&m.frames>m.sampleRate*4;
    if(!m){spectrogramWindow=null;spectrogram.setMarkers(null,null);spectrogram.update({reason:"この分析対象は現在の経路では取得不可"});$("[data-spectrogram-here]").hidden=true;return;}
    const linked=name==="source"?sourceWave:name===targetAxis()?irWave:name===comparisonName()&&$(".comparison-wave").open?comparisonWave:null;
    const viewport=linked?.viewport();
    const sameView=viewport?.series===name&&viewport.seriesRevision===m.seriesRevision;
    const key=name+":"+m.seriesRevision;
    const frame=seriesFrame(name);
    $("[data-spectrogram-here]").hidden=!Number.isFinite(frame)||!local&&!sameView;
    if(recenter&&sameView&&Number.isFinite(frame))linked.centerAtFrame(frame);
    const actual=linked?.viewport();
    // Keep a pointer gesture on the same analysis window until it commits.
    if(sameView&&actual&&actual.end>actual.start&&!spectrogram.interacting)
      spectrogramWindow={key,start:actual.start,end:actual.end};
    else if(!spectrogramWindow||spectrogramWindow.key!==key||recenter||local&&!sameView&&!spectrogram.interacting&&Number.isFinite(frame)&&Math.abs(frame-(spectrogramWindow.start+spectrogramWindow.end)/2)>(spectrogramWindow.end-spectrogramWindow.start)/4){
      const length=local?Math.min(m.frames,Math.round(m.sampleRate*4)):m.frames;
      const center=Math.round(frame??0);
      const start=local?Math.max(0,Math.min(m.frames-length,center-Math.floor(length/2))):0;
      spectrogramWindow={key,start,end:start+length};
    }
    const {start,end}=spectrogramWindow;
    const label=select.selectedOptions[0].textContent+(m.basis==="material-reference"?"（参照計算）":m.basis==="constructed-wet"?"（再生用合成素材）":"");
    spectrogram.update({series:m,origin:m.origin,start,end,label,readSpectrogram:r=>engine.analysis.readSpectrogram({series:name,...r})});
    paintSpectrogramMarkers();
  }
  function paintSpectrogramMarkers(){
    const name=specName();
    // Range overlays are typed by their material, not by the selected UI target.
    const range=name==="source"?sourceRange():name===targetAxis()?currentRange():null;
    spectrogram.setMarkers(seriesFrame(name),range);
  }
  $("[data-spectrogram-series]").onchange=()=>updateSpectrogram();
  $("[data-spectrogram-here]").onclick=()=>updateSpectrogram(true);
  $(".spectrogram").addEventListener("toggle",()=>{if($(".spectrogram").open)updateSpectrogram();});
  const spectrumCanvas=$("[data-spectrum]"),plot=createSpectrumPlot(spectrumCanvas,{topDb:0});
  function clearSpectrum(reason="分析窓未取得"){
    analysisResults=null;plot.paint();spectrumCanvas.dataset.analysis="unavailable";
    for(const k of ["basis","dryFrame","wetFrame","binHz","measureHz","measureDryDb","measureWetDb","measureDb"])delete spectrumCanvas.dataset[k];
    $("[data-measure]").textContent=reason;
  }
  function drawSpectrum(){
    if(!analysisResults)return;
    const ds=spectrumCanvas.dataset;
    ds.analysis="ready";ds.basis=analysisResults.basis??"output";
    for(const k of ["dryFrame","wetFrame","measureHz","measureDryDb","measureWetDb","measureDb"])delete ds[k];
    if(analysisResults.output){
      const {output,maxHz}=analysisResults,bin=Math.min(output.db.length-1,Math.max(1,Math.round((selectedHz??1000)/output.binHz)));
      const hz=bin*output.binHz,db=output.db[bin];
      ds.binHz=String(output.binHz);if(selectedHz!==null){ds.measureHz=String(hz);ds.measureDb=String(db);}
      plot.paint({maxHz,series:[{data:[output.db],binHz:output.binHz,color:"#8ce4a4"}],markerHz:selectedHz===null?null:hz});
      $("[data-measure]").textContent=selectedHz===null?"周波数を指定して測定":hz.toFixed(1)+" Hz · "+(Number.isFinite(db)?db.toFixed(1):"−∞")+" dBFS";
      return;
    }
    const {dry,wet,maxHz}=analysisResults,bin=Math.min(dry.db.length-1,Math.max(1,Math.round((selectedHz??1000)/dry.binHz)));
    const hz=bin*dry.binHz,fmt=v=>Number.isFinite(v)?v.toFixed(1):"−∞";
    plot.paint({maxHz,series:[{data:[dry.db],binHz:dry.binHz,color:"#70baff"},{data:[wet.db],binHz:wet.binHz,color:"#ffbd70"}],markerHz:selectedHz===null?null:hz});
    ds.binHz=String(dry.binHz);
    if(analysisResults.basis==="material"){ds.dryFrame=String(dry.centerFrame);ds.wetFrame=String(wet.centerFrame);}
    if(selectedHz!==null){
      ds.measureHz=String(hz);ds.measureDryDb=String(dry.db[bin]);ds.measureWetDb=String(wet.db[bin]);
      $("[data-measure]").textContent=hz.toFixed(1)+" Hz · Dry "+fmt(dry.db[bin])+" / Wet "+fmt(wet.db[bin])+" dBFS";
    }else $("[data-measure]").textContent="周波数を指定して測定";
  }
  async function analyze(){
    if(dead||measuring||document.hidden||!$(".analysis").open||!state.applied)return;
    const target=$("[data-analysis-target]").value;
    if(target==="output")return;
    if(target==="branches"){
      const r=engine.analysis.readBranches({spectrum:true});
      $("[data-analysis-basis]").textContent="実Dry/Wet分岐 · Mix/Solo後・出力Gain/保護前 · 左右最大スペクトル";
      if(r.status==="accepted"){
        const {dry,wet,sampleRate}=r.data;
        analysisResults={basis:"branches",dry:dry.spectrum,wet:wet.spectrum,maxHz:Math.min(20000,sampleRate/2)};drawSpectrum();
      }else{
        clearSpectrum(r.status==="pending"?"実PCM窓を取得中":!engine.capabilities().liveBranches?"分離された実分岐がない経路":"再生中のみ計測");
      }
      return;
    }
    const d=engine.analysis.describe("dry"),w=engine.analysis.describe("wet");
    if(!d||!w){clearSpectrum("この経路の素材分析は未対応");return;}
    $("[data-analysis-basis]").textContent=state.transport.wet?"原音・Wet各参照位置の素材 · 実出力ではない":w.basis==="material-reference"?"長尺参照計算 · 実出力ではない":"準備済み素材 · 実出力ではない";
    const frame=Math.min(d.frames-1,Math.max(0,Math.round(state.transport.position.frame)));
    const wetFrame=Math.min(w.frames-1,Math.max(0,Math.round(state.transport.wet?.frame??frame)));
    const key=d.seriesRevision+":"+w.seriesRevision+":"+frame+":"+wetFrame;if(key===lastAnalysis)return;lastAnalysis=key;measuring=true;
    const cached=analysisResults?.basis==="material"?analysisResults:null;
    try{
      const [dry,wet]=await Promise.all([
        cached?.dryRevision===d.seriesRevision&&cached.dry.centerFrame===frame?{status:"accepted",data:cached.dry}:engine.analysis.readSpectrum({series:"dry",centerFrame:frame}),
        cached?.wetRevision===w.seriesRevision&&cached.wet.centerFrame===wetFrame?{status:"accepted",data:cached.wet}:engine.analysis.readSpectrum({series:"wet",centerFrame:wetFrame})]);
      if(!dead&&$("[data-analysis-target]").value==="material"&&dry.status==="accepted"&&wet.status==="accepted"&&dry.data&&wet.data&&engine.analysis.describe("dry")?.seriesRevision===d.seriesRevision&&engine.analysis.describe("wet")?.seriesRevision===w.seriesRevision){
        analysisResults={basis:"material",dryRevision:d.seriesRevision,wetRevision:w.seriesRevision,dry:dry.data,wet:wet.data,maxHz:Math.min(20000,d.sampleRate/2)};drawSpectrum();
      }else if(!dead&&$("[data-analysis-target]").value==="material"&&engine.analysis.describe("wet")?.seriesRevision===w.seriesRevision){
        clearSpectrum();lastAnalysis=0;
      }
    }finally{
      measuring=false;
      if(!dead&&(!state.transport.running)&&((engine.analysis.describe("dry")?.seriesRevision!==d.seriesRevision)||(engine.analysis.describe("wet")?.seriesRevision!==w.seriesRevision)||Math.min(d.frames-1,Math.max(0,Math.round(state.transport.position.frame)))!==frame||Math.min(w.frames-1,Math.max(0,Math.round(state.transport.wet?.frame??frame)))!==wetFrame))scheduleFrame();
    }
  }
  const setField=(el,value)=>{const text=String(value);if(document.activeElement!==el&&el.value!==text)el.value=text;};
  const timePrecision=sr=>Math.max(3,Math.ceil(Math.log10(sr)));
  // Display milliseconds; preserve sample precision in the model and deliberate digit wheel.
  const frameSeconds=(frame,sr)=>String(Number((frame/sr).toFixed(3)));
  // The shared wheel reports digit changes. Keep them as a local draft
  // until Done, rather than generating a convolution for every wheel tick.
  let digitDraft=null;
  const digitFields={rate:"速度 (×)",reference:"位置 (s)",start:"A (s)",end:"B (s)"};
  const wheel=createDigitWheelPicker({document:root.ownerDocument,root,onValue:(key,value)=>{
    if(!digitDraft||digitDraft.key!==key||!Number.isFinite(value))return false;
    const coordinate=digitDraft.key==="rate"?value:Math.round(value*digitDraft.sr);
    if(coordinate<digitDraft.min||coordinate>digitDraft.max)return false;
    digitDraft.value=value;digitDraft.changed=value!==digitDraft.original;return true;
  }});
  for(const button of root.querySelectorAll("[data-digit-for]"))button.onclick=()=>{
    const key=button.dataset.digitFor,m=targetMaterial(),r=currentRange();
    if(!m||(!editable()&&!(key==="rate"&&engine.capabilities().integrated))||((key==="start"||key==="end")&&!r))return;
    const sr=m.sampleRate,limit=engine.capabilities().rateLimit;
    const signed=key==="rate",max=signed?limit:(key==="reference"?m.frames-1:m.frames)/sr;
    const min=signed?-limit:0,precision=signed?3:timePrecision(sr);
    const value=signed?rate():key==="start"?r.start/sr:key==="end"?r.end/sr:
      wetMode()?(state.transport.wet?.frame??0)/sr:(state.requested.materials.spectral.reference??state.applied?.spectral?.startFrame??r?.start??0)/sr;
    const highest=Math.max(0,Math.floor(Math.log10(Math.max(1,max))));
    const places=Array.from({length:highest+precision+1},(_,i)=>highest-i);
    const rounded=Number(value.toFixed(precision));
    digitDraft={key,value:rounded,original:rounded,min,max:signed?max:key==="reference"?m.frames-1:m.frames,sr,axis:targetAxis(),revision:engine.analysis.describe(targetAxis())?.seriesRevision,settings:state.requested.materials.strategy,changed:false};
    wheel.open({key,label:digitFields[key],value:rounded,places,signed,trigger:button});
  };
  const overlay=root.querySelector("#vr-wheel-overlay");
  overlay.querySelector("[data-wheel-done]").addEventListener("click",()=>{
    if(wheel.isOpen()||!digitDraft)return;
    const draft=digitDraft;digitDraft=null;
    if(!draft.changed||(!editable()&&!(draft.key==="rate"&&engine.capabilities().integrated))||draft.axis!==targetAxis()||draft.revision!==engine.analysis.describe(targetAxis())?.seriesRevision||draft.settings!==state.requested.materials.strategy)return;
    const el=$("[data-"+draft.key+"]");
    el.value=String(draft.value);el.dispatchEvent(new Event("change"));
  });
  function renderGeneratedParameters(){
    for(const [which,key,name] of [["source","seconds","source-duration"],["source","frequency","source-frequency"],["ir","seconds","ir-duration"]]){
      const spec=engine.materials.describeParameters(which)?.[key],el=$("[data-"+name+"]");
      $("[data-"+name+"-row]").hidden=!spec;el.disabled=!spec;
      if(spec){
        el.min=spec.min??"";el.max=spec.max??"";
        setField(el,spec.value);
      }
    }
  }
  // ATF-style event-driven display: viewport edits also invalidate a paused spectrogram.
  function viewportChanged(){if(!state.transport.running&&$(".spectrogram").open)scheduleFrame();}
  function paintTransport(){
    displayFrames=engine.transport.displayFrames();
    const a=state.applied,common=$("[data-common-position]");
    if(a)setField(common,frameSeconds(a.timeline.start+commonFrame(),a.timeline.sampleRate));
    if(wetMode()&&state.transport.wet&&a)setField($("[data-reference]"),frameSeconds(wetFrame(),a.timeline.sampleRate));
    const t3=state.transport.integrated;
    if(a&&t3){
      const label="寄与 "+t3.retainedEvents+"/"+t3.maxEvents+" · 出力 "+(t3.outputFrames/a.timeline.sampleRate).toFixed(2)+" s · 時計 "+(t3.age/a.timeline.sampleRate).toFixed(3)+" s · 停止で履歴初期化"+(t3.fault?" · "+t3.fault:"");
      const el=$("[data-capability]");if(el.textContent!==label)el.textContent=label;
    }
    sourceWave.refresh();if(wetMode())irWave.refresh();if($(".comparison-wave").open&&comparisonName()==="wet")comparisonWave.refresh();
    if($(".spectrogram").open)paintSpectrogramMarkers();
  }
  function paintSourceFields(caps=engine.capabilities()){
    const sourceAxis=state.transport.source,limit=caps.rateLimit;
    $("[data-source-controls]").hidden=!caps.sourceSpeed;
    if(sourceAxis&&caps.sourceSpeed){
      $("[data-source-speed]").min=-limit;$("[data-source-speed]").max=limit;
      setField($("[data-source-speed]"),sourceAxis.speed);setField($("[data-source-boundary]"),sourceAxis.boundary);
      setField($("[data-source-start]"),frameSeconds(sourceAxis.start,sourceAxis.sampleRate));
      setField($("[data-source-end]"),frameSeconds(sourceAxis.end,sourceAxis.sampleRate));
    }
  }
  // A rejected or unchanged local draft may produce no structural event.
  // Restore only the affected fields/overlay, never the whole workspace.
  function refreshSourceDraft(){
    if(dead)return;
    paintSourceFields();sourceWave.refresh();
  }
  function render(next){
    if(dead)return;state=next;displayFrames=engine.transport.displayFrames();
    const a=state.applied,m=state.requested.mix,s=state.requested.materials;
    const materialName=key=>{
      const selected=s[key].name,applied=a?.materials[key].name;
      return applied&&selected!==applied?selected+"（適用中: "+applied+"）":selected;
    };
    for(const name of ["source","ir"]){const el=$("[data-"+name+"-name]");el.textContent=materialName(name);el.title=el.textContent;}
    const common=$("[data-common-position]");common.disabled=!a||!!state.transport.integrated;
    if(a){common.min=String(a.timeline.start/a.timeline.sampleRate);common.max=String(a.timeline.end/a.timeline.sampleRate);setField(common,frameSeconds(a.timeline.start+state.transport.position.frame,a.timeline.sampleRate));}
    $("[data-common-end]").textContent=a?" / "+(a.timeline.end/a.timeline.sampleRate).toFixed(2)+" s":" / —";
    const route=state.transport.output;
    $("[data-output-route]").textContent=route?.playing?(route.route==="media"?"背景出力":"直接出力"):"停止中";
    $("[data-output-route]").title=route?.reason??"";
    $("[data-source-params]").hidden=!s.source.kind;$("[data-ir-params]").hidden=!s.ir.kind;
    action("play").setAttribute("aria-pressed",String(state.transport.running));action("bypass").setAttribute("aria-pressed",String(m.bypass));
    const spectral=s.strategy==="ir-spectral";
    const caps=engine.capabilities(),limit=caps.rateLimit;
    const excitation=state.transport.excitation;
    action("excitation").hidden=!caps.excitation;
    action("trigger-impulse").hidden=!caps.impulseTrigger;
    action("trigger-impulse").disabled=!state.transport.running||!state.transport.excitation?.enabled;
    action("excitation").setAttribute("aria-pressed",String(excitation?.enabled===false));
    action("excitation").textContent=excitation?.enabled===false?"入力再開":"入力停止";
    const excitationStatus=$("[data-excitation-status]");
    excitationStatus.hidden=!excitation?.diverged;
    excitationStatus.textContent=excitation?.history==="retained-contributions"?"入力停止 · 実寄与履歴を保持":excitation?.history==="reset-after-discontinuity"?"実履歴未保持のため残響を再初期化（推定復元なし）":"入力停止後の実残響は進行 · シーク/再開時の履歴保持は未対応";
    paintSourceFields(caps);
    action("full-range").disabled=!editable();action("freeze").disabled=!timeEditable()&&!caps.integrated;
    for(const name of ["reverse","forward","unit-rate"])action(name).disabled=!editable()&&!caps.ordinaryDirection&&!caps.integrated;
    action("reverse").setAttribute("aria-label",caps.ordinaryDirection?"逆残響（原音方向維持）":"参照逆行");
    action("forward").setAttribute("aria-label",caps.ordinaryDirection?"通常残響":"参照順行");
    action("reverse").setAttribute("aria-pressed",String(caps.ordinaryDirection&&reversedIR()));
    for(const name of ["boundary","reference"])$("[data-"+name+"]").disabled=!timeEditable();
    $("[data-rate]").disabled=!timeEditable()&&!caps.ordinaryDirection&&!caps.integrated;
    const target=$("[data-reverb-target]"),wetRequested=["wet-buffer","wet-spectral"].includes(s.strategy);
    target.querySelector('[value="wet"]').disabled=!caps.targets.includes("wet")||m.calibration!=="natural";
    target.querySelector('[value="contribution"]').disabled=!caps.integratedAvailable;
    target.value=["integrated-reference","integrated-live"].includes(s.strategy)?"contribution":wetRequested?"wet":"ir";
    $("[data-target]").textContent=({normal:"通常のIR",reverse:"逆残響","ir-window":"IR範囲","ir-spectral":"有限IR再合成","integrated-reference":"発生済み寄与（有限参照）","integrated-live":"発生済み寄与（実時間・疎入力）","wet-buffer":"合成済みWet（raw）","wet-spectral":"合成済みWet（位相再合成）"})[a?.materials.strategy]??"現在入力へのIR";
    $("[data-wet-mode]").textContent=caps.liveWet?"連続適用":"確定時に適用";$("[data-rate]").min=-limit;$("[data-rate]").max=limit;
    const w=state.transport.wet;
    setField($("[data-rate]"),rate());setField($("[data-boundary]"),wetMode()?(w?.repeat?w.loopStyle:"zero"):spectral?s.spectral.boundary:"zero");
    action("freeze").setAttribute("aria-pressed",String(rate()===0));
    if(a){
      const frame=wetMode()?w?.frame:spectral?s.spectral.reference??seriesFrame("ir"):seriesFrame("ir");
      setField($("[data-reference]"),Number.isFinite(frame)?frameSeconds(frame,wetMode()?a.timeline.sampleRate:a.ir.sampleRate):"");
    }
    $("[data-capability]").textContent=wetMode()?(targetMaterial()?.basis==="constructed-wet"?"長尺Wetの局所合成・独立参照 · T3ではない":"合成済み残響の独立参照 · T3ではない")+(caps.liveWetScrub?" · 再生中ドラッグ試聴":""):s.strategy==="integrated-live"?"疎入力・実時間寄与別操作":s.strategy==="integrated-reference"?"有限スケジュールの事前計算":s.strategy==="reverse"?"原音方向維持 · 選択IRの逆残響 · 非等速/参照/反復は未対応":"IR位置・範囲は確定時に適用 · 発生済み残響の固定は未接続";
    setField($("[data-wet]"),m.wet*100);setField($("[data-gain]"),m.gain*100);
    $("[data-wet-value]").textContent=(m.wet*100).toFixed(1)+"%";$("[data-gain-value]").textContent=Math.round(m.gain*100)+"%";
    setField($("[data-source]"),s.source.kind??"");setField($("[data-ir]"),s.ir.kind??"");setField($("[data-strategy]"),s.strategy);renderGeneratedParameters();
    setField($("[data-placement]"),1000*s.placement.frames/s.placement.sampleRate);setField($("[data-solo]"),m.solo);setField($("[data-calibration]"),m.calibration);
    action("t3-reference").disabled=!caps.integratedReference||m.calibration!=="natural";
    $("[data-calibration]").disabled=["integrated-reference","integrated-live"].includes(s.strategy)||wetRequested;
    $("[data-placement]").disabled=!!state.transport.integrated;
    for(const slot of ["a","b"])action("save-"+slot).disabled=!a||!!state.transport.integrated;
    const tr=a?.contribution;
    $("[data-t3-status]").textContent=tr?"適用済み: "+tr.history.excitations+" 寄与 · "+tr.algorithm:!caps.integratedReference?"有限素材が必要":m.calibration!=="natural"?"自然音量を選択":"未適用";
    const range=currentRange();
    for(const el of [$("[data-start]"),$("[data-end]")])el.disabled=!range;
    if(range){setField($("[data-start]"),frameSeconds(range.start,range.sampleRate));setField($("[data-end]"),frameSeconds(range.end,range.sampleRate));}
    for(const el of root.querySelectorAll("[data-digit-for]"))el.disabled=$("[data-"+el.dataset.digitFor+"]").disabled||(["start","end"].includes(el.dataset.digitFor)&&!currentRange());
    $("[data-range-label]").textContent=range?((range.end-range.start)/range.sampleRate).toFixed(3)+" s":wetMode()?"全Wet":"全IR";
    const pending=state.pending.includes("preparation");
    paintStatus();
    action("retry").hidden=pending||state.error?.scope!=="preparation";
    action("cancel-preparation").hidden=!pending&&!(a&&state.error?.scope==="preparation");
    for(const slot of ["a","b"])action("recall-"+slot).disabled=!state.comparisonSlots[slot.toUpperCase()];
    if(analysisResults?.basis==="material"&&(engine.analysis.describe("dry")?.seriesRevision!==analysisResults.dryRevision||
      engine.analysis.describe("wet")?.seriesRevision!==analysisResults.wetRevision)){clearSpectrum("素材変更 · 分析窓未取得");lastAnalysis=0;}
    const sd=engine.analysis.describe("source"),name=targetAxis(),id=engine.analysis.describe(name);
    if(sd)sourceWave.setSeries(sd);if(id)irWave.setSeries(id,name);irWave.refresh();
    $("[data-ir-wave] [data-overview]").setAttribute("aria-label",name==="wet"?"合成済みWet全体波形":"IR全体波形");
    $("[data-ir-wave] [data-detail]").setAttribute("aria-label",name==="wet"?"合成済みWet拡大波形":"IR拡大波形");
    updateComparisonWave();
  }
  const commonInput=$("[data-common-position]");
  commonInput.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();commonInput.blur();}};
  commonInput.onchange=()=>{const v=commonInput.valueAsNumber,entered=commonInput.value;
    if(!Number.isFinite(v)){const s=engine.getState(),t=s.applied?.timeline;if(t)commonInput.value=frameSeconds(t.start+s.transport.position.frame,t.sampleRate);return;}
    void seekCommon({domain:"comparison-time",seconds:v}).then(()=>{
      const s=engine.getState(),t=s.applied?.timeline;
      if(t&&commonInput.value===entered)commonInput.value=frameSeconds(t.start+s.transport.position.frame,t.sampleRate);
    });};
  $("[data-source-boundary]").onchange=e=>{const r=sourceRange();if(r)void commitSourceRange({...r,boundary:e.target.value});};
  $("[data-source-speed]").onchange=()=>void call(engine.transport.setSpeed($("[data-source-speed]").valueAsNumber)).then(refreshSourceDraft);
  for(const [name,edge] of [["start","a"],["end","b"]])$("[data-source-"+name+"]").onchange=e=>{
    const r=sourceRange(),v=e.target.valueAsNumber;
    if(!r)return;
    if(!Number.isFinite(v)){e.target.value=frameSeconds(r[name],r.sampleRate);return;}
    void commitSourceRange(sourceEdge(edge,v*r.sampleRate,r));
  };
  for(const [name,edge] of [["start","a"],["end","b"]])action("source-"+name+"-here").onclick=()=>{
    const r=sourceRange(),a=state.transport.source;if(r&&a)void commitSourceRange(sourceEdge(edge,a.frame,r));
  };
  action("source-full-range").onclick=()=>{
    const r=sourceRange(),a=state.transport.source;if(r&&a)void commitSourceRange({...r,start:0,end:a.frames});
  };
  const handlers={"trigger-impulse":()=>engine.transport.triggerImpulse(),excitation:()=>engine.transport.setExcitation(!state.transport.excitation?.enabled),"source-unit":()=>engine.transport.setSpeed(1),play:()=>engine.transport.play(),pause:()=>engine.transport.pause(),stop:()=>engine.transport.stop(),
    bypass:()=>engine.mix.setBypass(!state.requested.mix.bypass),
    "full-range":()=>{const m=targetMaterial();return editTarget({range:{axis:targetAxis(),start:0,end:m.frames,sampleRate:m.sampleRate}});},
    reverse:()=>editTarget({direction:-1}),
    forward:()=>editTarget({direction:1}),
    freeze:()=>editTarget({freeze:rate()!==0}),
    "unit-rate":()=>editTarget({rate:1}),
    retry:()=>engine.retry(),"cancel-preparation":()=>engine.cancel("preparation"),"save-a":()=>engine.compare.save("A"),"save-b":()=>engine.compare.save("B"),
    "recall-a":()=>engine.compare.recall("A"),"recall-b":()=>engine.compare.recall("B")};
  for(const [name,fn] of Object.entries(handlers))action(name).onclick=()=>{void call(fn());};
  action("t3-reference").onclick=()=>{
    const sr=state.applied?.source.sampleRate;if(!sr)return;
    const frames=name=>Math.round(Number($("[data-t3-"+name+"]").value)*sr);
    void call(engine.reverb.setContributionReference({sampleRate:sr,outputFrames:frames("output"),
      holdStart:frames("hold-start"),holdEnd:frames("hold-end"),excitationFrames:frames("excitation"),
      resumeRate:Number($("[data-t3-resume]").value)}));
  };
  action("viewport").onclick=()=>{viewOnly=!viewOnly;action("viewport").setAttribute("aria-pressed",String(viewOnly));irWave.refresh();};
  action("detail").onclick=()=>{const p=$(".experiment");p.hidden=!p.hidden;action("detail").setAttribute("aria-expanded",String(!p.hidden));};
  for(const [which,key,name] of [["source","seconds","source-duration"],["source","frequency","source-frequency"],["ir","seconds","ir-duration"]]){
    const el=$("[data-"+name+"]");
    el.onchange=()=>{
      const v=el.valueAsNumber,spec=engine.materials.describeParameters(which)?.[key];
      if(!spec||!Number.isFinite(v)||v<(spec.min??-Infinity)||v>(spec.max??Infinity)||v<=(spec.minExclusive??-Infinity)||v>=(spec.maxExclusive??Infinity)){
        if(spec)el.value=String(spec.value);
        ++operationSequence;operationStatus("生成素材の値が範囲外");return;
      }
      const set=which==="source"?engine.materials.setSourceParams:engine.materials.setIRParams;
      void call(set({[key]:v}));
    };
  }
  $("[data-source]").onchange=e=>call(engine.materials.selectSource({kind:e.target.value}));
  $("[data-ir]").onchange=e=>call(engine.materials.selectIR({kind:e.target.value}));
  action("choose-source").onclick=()=>$("[data-source-file]").click();
  action("choose-ir").onclick=()=>$("[data-ir-file]").click();
  $("[data-source-file]").onchange=e=>{if(e.target.files[0])call(engine.materials.selectSource({file:e.target.files[0]}));e.target.value="";};
  $("[data-ir-file]").onchange=e=>{if(e.target.files[0])call(engine.materials.selectIR({file:e.target.files[0]}));e.target.value="";};
  $("[data-wet]").oninput=e=>{const v=Number(e.target.value)/100;$("[data-wet-value]").textContent=e.target.value+"%";if(engine.capabilities().liveWet)void call(engine.mix.setWetLive(v));};
  $("[data-wet]").onchange=e=>{const v=Number(e.target.value)/100;if(engine.getState().requested.mix.wet!==v)void call(engine.mix.setWet(v));};
  $("[data-gain]").oninput=e=>call(engine.mix.setOutputGain(Number(e.target.value)/100));
  $("[data-strategy]").onchange=e=>call(engine.reverb.setStrategy(e.target.value));
  $("[data-reverb-target]").onchange=e=>call(engine.reverb.setTarget(e.target.value));
  $("[data-rate]").onchange=e=>{const v=e.target.valueAsNumber;if(!Number.isFinite(v)){e.target.value=String(rate());return;}
    applyEdit({rate:v});};
  $("[data-boundary]").onchange=e=>applyEdit({boundary:e.target.value});
  $("[data-reference]").onchange=e=>{const sr=targetMaterial()?.sampleRate;if(sr)applyEdit({reference:{axis:targetAxis(),sampleRate:sr,frame:Math.round(Number(e.target.value)*sr)}});};
  $("[data-placement]").onchange=e=>{const rate=state.applied?.ir.sampleRate??48000;call(engine.reverb.setPlacement({frames:Math.round(Number(e.target.value)*rate/1000),sampleRate:rate}));};
  $("[data-solo]").onchange=e=>call(engine.mix.setSolo(e.target.value));
  $("[data-calibration]").onchange=e=>call(engine.mix.setCalibration(e.target.value));
  for(const edge of ["start","end"])$("[data-"+edge+"]").onchange=e=>{
    const r=currentRange();if(!r)return;const value=e.target.valueAsNumber;
    if(!Number.isFinite(value)){e.target.value=frameSeconds(r[edge],r.sampleRate);return;}
    const frame=Math.round(value*r.sampleRate);
    const result=editAxisRange({rangeStartFrame:r.start,rangeEndFrame:r.end},edge==="start"?"a":"b",frame,targetMaterial().frames);
    applyEdit({range:{...r,start:result.rangeStartFrame,end:result.rangeEndFrame}});
  };
  spectrumCanvas.onpointerdown=e=>{if(analysisResults){selectedHz=plot.frequencyAt(e.clientX,analysisResults.maxHz);drawSpectrum();}};
  spectrumCanvas.onkeydown=e=>{
    if(!analysisResults||!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
    e.preventDefault();
    const spec=analysisResults.output??analysisResults.dry,step=spec.binHz;
    selectedHz=e.key==="Home"?step:e.key==="End"?analysisResults.maxHz:
      Math.max(step,Math.min(analysisResults.maxHz,(selectedHz??1000)+(e.key==="ArrowLeft"?-step:step)));
    drawSpectrum();
  };
  $(".analysis").ontoggle=()=>{if($(".analysis").open){lastAnalysis=0;}else engine.analysis.releaseBranches();scheduleFrame();};
  const onVisibility=()=>{if(document.hidden){engine.analysis.releaseBranches();if(raf)cancelAnimationFrame(raf);raf=0;}else scheduleFrame();};
  document.addEventListener("visibilitychange",onVisibility);
  function observeOutput(){
    if(dead||document.hidden)return;
    const showSpectrum=$(".analysis").open&&$("[data-analysis-target]").value==="output";
    const result=engine.analysis.readOutput({spectrum:showSpectrum});
    const fmt=v=>v>0?(20*Math.log10(v)).toFixed(1):"−∞";
    const level=$("[data-output-level]"),text=result.status==="accepted"?result.data.levels.map(c=>fmt(c.peak)).join(" / ")+" dBFS":"—";
    if(level.textContent!==text)level.textContent=text;
    if(showSpectrum){
      $(".legend").hidden=true;
      $("[data-analysis-basis]").textContent="保護後WebAudio出力 · 左右各チャンネルの最大スペクトル";
      if(result.status==="accepted"&&result.data.spectrum){
        analysisResults={basis:"output",output:result.data.spectrum,maxHz:Math.min(20000,result.data.sampleRate/2)};drawSpectrum();
      }else clearSpectrum("出力計測未取得");
    }
  }
  $("[data-analysis-target]").onchange=()=>{
    clearSpectrum();lastAnalysis=0;
    if($("[data-analysis-target]").value!=="branches")engine.analysis.releaseBranches();
    $(".legend").hidden=$("[data-analysis-target]").value==="output";
    if($("[data-analysis-target]").value==="output")observeOutput();else void analyze();
  };
  // One display owner like ATF: ordinary progress must not rerender controls.
  let lastSlow=0,lastMeter=0,renderKey=null,lastTransportStructure=null,drainUntil=0;
  // Pause/Stop mute the native route with a short gain ramp; retain a
  // final measured analyser window (2048 frames at 48 kHz) after that ramp.
  const OUTPUT_DRAIN_MS=150;
  function scheduleFrame(){if(!dead&&!document.hidden&&!raf)raf=requestAnimationFrame(frame);}
  // Compare only settings that change the controls, not the clock or
  // integrated history counters that paintTransport draws every frame.
  function transportStructure(t){
    const a=t.source,w=t.wet,o=t.output,e=t.excitation,i=t.integrated;
    const axis=x=>[!!x,x?.speed,x?.repeat,x?.start??x?.rangeStartFrame,x?.end??x?.rangeEndFrame,x?.boundary??x?.loopStyle,x?.lastNonzero];
    return [t.intent,t.running,!!o,o?.playing,o?.route,o?.reason,o?.mediaAvailable,
      !!e,e?.enabled,e?.diverged,e?.history,...axis(a),...axis(w),i?.rate,i?.lastNonzero,i?.fault];
  }
  function acceptState(next,structure=transportStructure(next.transport)){
    if(state.transport.running&&!next.transport.running)drainUntil=performance.now()+OUTPUT_DRAIN_MS;
    state=next;lastTransportStructure=structure;
    const key=JSON.stringify([next.requested,next.applied?.revision,next.applied?.seriesRevision,next.comparisonSlots,next.pending,next.error,structure]);
    if(key!==renderKey){renderKey=key;render(next);}
    scheduleFrame();
  }
  function acceptProgress(transport){
    const structure=transportStructure(transport);
    const next={...state,transport};
    if(lastTransportStructure&&structure.every((value,index)=>Object.is(value,lastTransportStructure[index]))){
      if(transport.running||transport.position.frame!==state.transport.position.frame||transport.wet?.frame!==state.transport.wet?.frame){state=next;scheduleFrame();}else state=next;
      return;
    }
    acceptState(next,structure);
  }
  function frame(now){
    raf=0;
    if(dead||document.hidden)return;
    const running=state.transport.running,draining=now<drainUntil;
    paintTransport();
    const target=$("[data-analysis-target]").value,shown=$(".analysis").open;
    if(!running||shown&&target==="output"||now-lastMeter>=33){lastMeter=now;observeOutput();}
    if(shown&&target==="branches")void analyze();
    if(!running||now-lastSlow>=150){
      lastSlow=now;if(shown&&target==="material")void analyze();if($(".spectrogram").open)updateSpectrogram();
    }
    if(running||draining)scheduleFrame();
  }
  const unsubscribe=engine.subscribe(acceptState,{onProgress:acceptProgress});
  return {dispose(){dead=true;document.removeEventListener("visibilitychange",onVisibility);engine.analysis.releaseBranches();wheel.close();digitDraft=null;cancelAnimationFrame(raf);unsubscribe();sourceWave.dispose();irWave.dispose();comparisonWave.dispose();spectrogram.dispose();root.replaceChildren();}};
}
