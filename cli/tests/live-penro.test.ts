import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { LiveContext, liveTool } from "../../shared/live-compact/engine.js";
import { projectResponses } from "../src/live-responses.js";
import { liveCommand } from "../src/live-context.js";
import { toolRequestsFromCollectedCalls } from "../src/code-tool-protocol.js";

const dirs: string[] = [];
const context = () => {
  dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), "lynn-cli-live-")));
  return new LiveContext(dirs.at(-1)!);
};
afterEach(() => { vi.unstubAllEnvs(); dirs.splice(0).forEach(d => fs.rmSync(d, {recursive:true,force:true})); });
describe("CLI session controls and Responses projection", () => {
  it("preserves tool arguments, including null, and switches presets", () => {
    const live = context();
    const args = {action:"replace",changes:[{start_id:"a",text:null}]};
    expect(toolRequestsFromCollectedCalls([{name:liveTool.name,arguments:JSON.stringify(args)}],1)[0].args).toEqual(args);
    expect(liveCommand("/live-compact freeze",live)).toContain("frozen");
    expect(liveCommand("/live-compact preset paper-v1",live)).toContain("paper-v1");
    expect(liveCommand("/live-compact unfreeze",live)).toContain("active");
    expect(liveCommand("/live-compact preset bad",live)).toContain("Unknown preset");
  });
  it("preserves wire IDs, skips incremental/unregistered paths and retrieves the original", () => {
    const live = context();
    const payload = {
      model:"step-5", tools:[{type:"function",name:liveTool.name}], input:[
        {type:"message",role:"user",content:"test"},
        {type:"function_call",id:"fc_1",call_id:"c1",name:"mcp_test",arguments:"{}"},
        {type:"function_call_output",call_id:"c1",output:"x".repeat(45000)+"needle1234"+"z".repeat(45000)},
      ],
    };
    for (const body of [{...payload,tools:[]},{...payload,previous_response_id:"prev"}]) {
      expect(projectResponses(JSON.stringify(body),live)).toEqual(JSON.stringify(body));
    }
    const body = JSON.parse(projectResponses(JSON.stringify(payload),live));
    expect(body.input[1]).toEqual(payload.input[1]);
    expect(body.input[2].call_id).toBe("c1");
    expect(body.input[2].output.length).toBeLessThan(4100);
    const target = body.input[2].output.match(/shadow:(ingress:\w+)/)[1];
    expect(JSON.stringify(live.execute({action:"read",target,column:45000}))).toContain("needle1234");
  });
});
