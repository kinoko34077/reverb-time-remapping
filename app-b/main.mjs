import {createAuditionEngine} from "../src/audition/engine.mjs";
import {mountAuditionWorkspace} from "./workspace.mjs";

// This is the application composition root, not a second controller.
// The engine is the sole owner of material, transport and output state.
export const engine=createAuditionEngine();
export const view=mountAuditionWorkspace(document.querySelector("#root"),engine);
let disposed=false;
window.addEventListener("pagehide",event=>{
  if(event.persisted||disposed)return;
  disposed=true;view.dispose();void engine.dispose();
});
