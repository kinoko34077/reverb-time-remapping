import test from "node:test";
import assert from "node:assert/strict";
import {routeFactors,routeFromFactors,restoreWetRoute} from "../app/operation-route.mjs";
test("distinct acoustic routes round-trip through their experiment factors",()=>{
  for(const r of ["normal","reverse","ir-window","ir-spectral","wet-buffer","wet-spectral"])
    assert.equal(routeFromFactors(routeFactors(r)),r);
  assert.equal(routeFromFactors({target:"wet",strategy:"identity",placement:"forward"}),null);
  assert.equal(routeFromFactors({target:"input",strategy:"spectral",placement:"reverse"}),null);
});
test("bypass restores last available wet route rather than resetting the experiment",()=>{
  assert.equal(restoreWetRoute("ir-spectral",["normal","ir-spectral"]),"ir-spectral");
  assert.equal(restoreWetRoute("ir-spectral",["normal"]),"normal");
  assert.equal(restoreWetRoute("dry",["dry"]),null);
});
