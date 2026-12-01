import {createAuditionEngine} from "../src/audition/engine.mjs";
import {mountAuditionWorkspace} from "./workspace.mjs";

// This is the application composition root, not a second controller.
// The engine is the sole owner of material, transport and output state.
export const engine=createAuditionEngine();
export const view=mountAuditionWorkspace(document.querySelector("#root"),engine);
let disposal=null;
export function dispose(){
  if(disposal)return disposal;
  view.dispose();disposal=engine.dispose();return disposal;
}
window.addEventListener("pagehide",event=>{if(!event.persisted)void dispose();});
