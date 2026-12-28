import test from "node:test";
import assert from "node:assert/strict";
import {gameError} from "./onlyfans.mjs";

test("the game sends only public stack locations and no arbitrary error or player data",()=>{
  const filename="https://assets-onlyfans.tsilva.eu/site-assets/bundle/"+"a".repeat(64)+"/play.js";
  const privateData="private fixture";
  const error=file=>({user:privateData,request:privateData,extra:privateData,exception:{values:[
    {type:privateData,value:privateData,stacktrace:{frames:[{filename:file,vars:privateData,lineno:20,colno:10}]}}
  ]}});
  const report=gameError(error(filename));
  assert.equal(report.exception.values[0].stacktrace.frames[0].filename,filename);
  assert(!JSON.stringify(report).includes(privateData));
  for (const url of [filename+"?data=1",filename+"#face",filename.replace("play.js","neoprint.js"),"https://other.invalid/app.js"])
    assert.equal(gameError(error(url)),null);
});
