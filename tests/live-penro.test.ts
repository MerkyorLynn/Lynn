import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveContext, liveTool } from "../shared/live-compact/engine.js";
import { recoverBody, readable } from "../shared/live-compact/penro-structure-view.js";
import { createLynnAgentSession } from "../core/agent-runtime/create-session.js";
import { SessionManager } from "../core/agent-runtime/session-manager.js";

const dirs: string[] = [];
function temp() { const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-penro-")); dirs.push(root); return root; }
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); dirs.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })); });
const raw = "a".repeat(45000) + "MIDDLE-123" + "z".repeat(45000);
function tool(name: string, text = raw, id = "call1") {
  return [{ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name, arguments: "{}" } }] },
    { role: "tool", name, tool_call_id: id, content: text }];
}
function readAll(ctx: LiveContext, target: string) {
  let offset = Number(target.match(/#L(\d+)/)?.[1] ?? 1), column = 0, str = "";
  for (let count=0; count<100; count++) {
    const page = ctx.execute({ action: "read", target, offset, column }) as any;
    str += page.lines.map((r: any) => r.text).join("\n");
    if (!page.nextOffset) return str;
    offset = page.nextOffset;
    column = page.nextColumn || 0;
    if (!column) str += "\n";
  }
  throw Error("Paging did not converge");
}
describe("Lynn native Live Compact", () => {
  it.each(["bash", "read_file", "mcp__external__large"])("offloads and recovers %s before the next request", name => {
    const dir = temp(), live = new LiveContext(dir);
    const rows = tool(name);
    const out = live.prepare(rows);
    expect(rows[1].content).toBe(raw);
    expect(JSON.stringify(out).length).toBeLessThan(4200);
    const target = out[1].content.match(/shadow:(ingress:\w+)/)![1];
    expect(readAll(live, target)).toBe(raw);
    expect(() => new LiveContext(temp()).execute({ action: "read", target })).toThrow();
    live.control("freeze");
    const next = new LiveContext(dir);
    expect(next.prepare(rows)).toEqual(out);
    expect(next.prepare(tool(name, raw+"new", "other"))[1].content).toBe(raw+"new");
    next.control("unfreeze");
    expect(next.prepare(rows)).toEqual(out);
    fs.writeFileSync(path.join(dir, fs.readdirSync(dir).find(n => /^[a-f0-9]{64}.json$/.test(n))!), "{}");
    expect(next.prepare(rows)).toEqual(rows);
    expect(() => readAll(next, target)).toThrow();
  });

  it.each(["latest", "experimental", "paper-v1"])("grants bounded range replacement and persists it (%s)", preset => {
    const dir = temp(), ctx = new LiveContext(dir);
    ctx.control("preset", preset);
    const rows = [{ role: "user", content: "unchanged" }, {role:"assistant",content:raw}, {role:"user",content:"next task"}];
    let view = ctx.prepare(rows);
    for (let n = 0; n < 16 && !ctx.hasTool; n++) {
      rows.push({ role:"assistant", content: "step"+n });
      view = ctx.prepare(rows);
    }
    const id = view.at(-1)!.content.match(/r[a-f0-9]{24}-0/)![0];
    const change = { action: "replace", changes: [{ start_id:id, text:"finished" }] };
    expect(() => ctx.execute(change, false)).toThrow();
    expect(() => ctx.execute({action:"fold", changes:[{start_id:"user",text:null}]})).toThrow();
    const {targets} = ctx.execute(change) as any;
    expect(() => ctx.execute(change)).toThrow();
    const cold = new LiveContext(dir);
    const projected = cold.prepare(rows);
    expect(JSON.stringify(projected).length).toBeLessThan(1000);
    expect(projected[0]).toEqual(rows[0]);
    expect(projected[2]).toEqual(rows[2]);
    expect(readAll(cold, targets[0]+":catalog")).toContain(id);
    const body = readAll(cold, targets[0]).split("\n").slice(1).join("\n");
    expect(JSON.parse(recoverBody(body)).content).toBe(raw);
    expect(cold.status().preset).toBe(preset);
  });

  it("keeps errors, duplicate calls and incomplete tool groups intact", () => {
    const ctx = new LiveContext(temp());
    const duplicate = tool("read_file");
    duplicate[0].tool_calls!.push(duplicate[0].tool_calls![0]);
    expect(ctx.prepare(duplicate)).toEqual(duplicate);
    ctx.observeTool("call1", "read_file", {path:"bad"}, true);
    expect(ctx.prepare(tool("read_file"))).toEqual(tool("read_file"));
    expect(ctx.status().offloads).toBe(0);
  });

  it("brakes in the active turn, preserves user and latest stage and restores a native snapshot", () => {
    const ctx = new LiveContext(temp(), { contextWindow: 8192 });
    const rows = [{role:"user",content:"KEEP"}, {role:"assistant",content:raw}, {role:"assistant",content:"current"}];
    const view = ctx.prepare(rows);
    expect(ctx.status().emergency).toBe(1);
    expect(view[0]).toEqual(rows[0]);
    expect(view.at(-1)).toEqual(rows.at(-1));
    const snapshot = ctx.snapshot(rows);
    expect(JSON.parse(readAll(ctx,snapshot)!)).toEqual(rows);
  });
  it("limits find to 20, supports line ranges, observes cache and reread probability", () => {
    const ctx = new LiveContext(temp());
    ctx.control("preset","experimental");
    ctx.observeUsage({prompt_tokens:1000,prompt_tokens_details:{cached_tokens:250}});
    const view = ctx.prepare(tool("bash", ("match"+"q".repeat(250)+"\n").repeat(500)));
    const target = view[1].content.match(/shadow:(ingress:\w+)/)![1];
    const before = ctx.status();
    expect(before.cacheHitRate).toBe(.25);
    const found = ctx.execute({action:"find",queries:["match"]}) as any;
    expect(found.truncated).toBe(true);
    expect(found.hits).toHaveLength(20);
    expect(() => ctx.execute({action:"read", target:target+"#L2-L3", offset:1})).toThrow();
    expect(readAll(ctx, target + "#L2-L3")!.split("\n")).toHaveLength(2);
    expect(ctx.status().offload_q).toBeGreaterThan(before.offload_q);
    ctx.control("preset","paper-v1");
    expect(() => ctx.execute({action:"find",queries:["match"]})).toThrow("20");
    const json = '  {"long": "' + raw + '", "value" : 1.00 } ';
    expect(recoverBody(readable(json))).toEqual(json);
  });
  it("previews a GUI MCP result and routes the next model read back to its original content", async () => {
    const root = temp();
    const requests: any[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, opts) => {
      const body = JSON.parse(opts.body); requests.push(body);
      const round = requests.length;
      const target = body.messages.at(-1).content.match(/shadow:(ingress:\w+)/)?.[1];
      const delta = round <= 2 ? {tool_calls:[{index:0, id:"call"+round, type:"function",
        function:{name:round===1?"mcp_large":liveTool.name,arguments:JSON.stringify(round===1?{}:{action:"read",target,column:45000})}}]} : {content:"The check is complete."};
      return new Response("data: "+JSON.stringify({choices:[{delta}]})+"\n\ndata: [DONE]\n\n");
    }));
    const manager = SessionManager.create(root,root);
    const {session} = await createLynnAgentSession({cwd:root, sessionManager:manager,
      model:{id:"test",provider:"test-provider",api:"openai-completions",baseUrl:"http://127.0.0.1:1/v1"},
      tools:[{name:"mcp_large", parameters:{type:"object",properties:{}}, execute:async()=>({content:[{type:"text",text:raw}]})}]});
    await session.prompt("Verify the middle of the MCP output.");
    expect(requests).toHaveLength(3);
    expect(requests[1].tools.some((t:any)=>t.function.name===liveTool.name)).toBe(true);
    expect(requests[1].messages.at(-1).content.length).toBeLessThan(4100);
    expect(requests[2].messages.at(-1).content).toContain("MIDDLE-123");
    expect(manager.buildSessionContext().messages.some(m=>m.content===raw)).toBe(true);
  });
});

describe("Three independent layers", () => {
  const series = (n:number) => [{role:"user",content:"keep this task"}, ...Array.from({length:n},(_,i) =>
    tool("read_file","z".repeat(14000)+i,"step"+i)).flat()];
  it("cuts only closed old tools, verifies restart and independent disable", () => {
    const rows = series(6), dir=temp(), live = new LiveContext(dir);
    expect(live.prepare(rows)).toEqual(rows);
    live.finish(rows);
    const cold = new LiveContext(dir);
    const projected = cold.prepare(rows);
    expect(cold.status()).toMatchObject({cuts:1, folds:0, emergency:0, offloads:0});
    expect(projected.slice(-6)).toEqual(rows.slice(-6));
    expect(projected.filter(m=>m.content.startsWith("spine-checkpoint"))).toHaveLength(3);
    const id = projected[2].content.match(/cut:[a-f0-9]+/)![0];
    expect(readAll(cold,id)).toEqual(rows[2].content);
    cold.finish(rows);
    expect(cold.status().cuts).toBe(1);
    vi.stubEnv("SPINE_LOCAL_CUT","0");
    const disabled = new LiveContext(temp());
    disabled.finish(rows);
    expect(disabled.prepare(rows)).toEqual(rows);
  });
  it("cuts mid-turn within the DSH rewrite budget while keeping the prefix and tool protocol", () => {
    const rows = series(15);
    const ctx = new LiveContext(temp(),{contextWindow:256000});
    const projected = ctx.prepare(rows);
    expect(ctx.status()).toMatchObject({cuts:1,emergency:0,folds:0});
    expect(projected.slice(0,7)).toEqual(rows.slice(0,7));
    expect(projected.slice(-6)).toEqual(rows.slice(-6));
    expect(projected.map(m=>m.role)).toEqual(rows.map(m=>m.role));
  });
  it("folds prior stages recursively and keeps the untouched user boundaries", () => {
    const ctx = new LiveContext(temp(), {contextWindow:256000});
    const rows = [...Array.from({length:4},(_,i)=>[{role:"user",content:"goal"+i},
      {role:"assistant",content:raw+i}]).flat(),{role:"user",content:"next"}];
    const notice = (pattern: RegExp) => {
      for(let i=0; i<40; i++){
        rows.push({role:"assistant",content:"step"+rows.length});
        const view = ctx.prepare(rows);
        const last = view.at(-1)!.content;
        const ids = last.startsWith("<live_compact_notice>") && last.match(pattern);
        if (ids) return [...new Set(ids)];
      }
      throw Error("No fold notice");
    };
    const work = notice(/r[a-f0-9]{24}-\d+/g);
    expect(work).toHaveLength(4);
    const {targets}=ctx.execute({action:"fold",changes:work.map((id,i)=>({start_id:id,text:"done"+i+"x".repeat(14500)}))}) as any;
    const summaries = notice(/x[a-f0-9-]{36}/g);
    expect(summaries).toHaveLength(4);
    ctx.execute({action:"replace", changes:[{start_id:summaries[0],text:null},{start_id:summaries[3],text:"merged 0 and 3"}]});
    const projected=ctx.prepare(rows);
    expect(projected.filter(m=>m.role==="user")).toEqual(rows.filter(m=>m.role==="user"));
    expect(JSON.stringify(projected)).toContain("merged 0 and 3");
    expect(JSON.stringify(projected)).toContain("live_compact_deleted");
    expect(readAll(ctx,targets[0]+":catalog")).toContain(work[0]);
    expect(ctx.status()).toMatchObject({folds:2,emergency:0,cuts:0});
  });
  it("honors the active tail and refuses a multi-call fold", () => {
    const ctx = new LiveContext(temp(),{contextWindow:256000});
    const rows=[{role:"user",content:"go"}];
    for(let i=0;i<60;i++){
      rows.push({role:"assistant",content:String(i)+"a".repeat(6000)});
      const last=ctx.prepare(rows).at(-1)!.content;
      if(!last.startsWith("<live_compact_notice>")) continue;
      expect(last).toContain("active");
      const id=last.match(/r[a-f0-9]{24}-0/)![0];
      const req={action:"fold",changes:[{start_id:id,text:"saved progress"}]};
      expect(()=>ctx.execute(req,false)).toThrow();
      ctx.execute(req);
      expect(ctx.prepare(rows).slice(-3)).toEqual(rows.slice(-3));
      return;
    }
    throw Error("No active fold");
  });
});

describe("Pi task boundaries and protected replay", () => {
  it("cleans up the remaining previous rounds exactly once at the first new user request", () => {
    const prior = [{role:"user",content:"old"}, ...Array.from({length:6},(_,i)=>
      tool("read_file","m".repeat(14000)+i,"old"+i)).flat()];
    const live = new LiveContext(temp());
    live.finish(prior);
    const next = [...prior, {role:"user",content:"new"}];
    vi.stubEnv("PI_LIVE_COMPACT_START","10000");
    const view=live.prepare(next);
    expect(view.filter(m=>m.content.startsWith("spine-checkpoint"))).toHaveLength(6);
    expect(view.at(-1)).toEqual(next.at(-1));
    expect(live.prepare(next)).toEqual(view);
    expect(live.status().cuts).toBe(2);
  });
  it("does not rewrite protected requests or mutate the archive at turn end", () => {
    const ctx = new LiveContext(temp());
    const rows = [...tool("read_file"), {role:"assistant",content:[{type:"thinking",signature:"signed"}]}];
    expect(ctx.prepare(rows)).toBe(rows);
    ctx.finish(rows);
    expect(ctx.status()).toMatchObject({offloads:0,warning:"append-only-protected-replay"});
    const plain=tool("read_file");
    expect(ctx.prepare(plain, {api:"openai-responses",id:"o3"})).toBe(plain);
    expect(ctx.prepare(plain, {api:"openai-completions",id:"step-5"})[1].content).toContain("shadow:ingress:");
  });
  it("isolates edits from old folds and rejects forged directories", () => {
    const root=temp(), live=new LiveContext(root);
    const rows=[{role:"user",content:"first"},{role:"assistant",content:raw},{role:"user",content:"next"}];
    for (let n=0;n<20;n++) {
      const last=live.prepare(rows).at(-1)!.content;
      if (!last.startsWith("<live_compact_notice>")) { rows.push({role:"assistant",content:"step"+n}); continue; }
      const id=last.match(/r[a-f0-9]{24}-0/)![0];
      const fold=(text:string)=>live.execute({action:"fold",changes:[{start_id:id,text}]}) as {targets:string[]};
      expect(()=>fold("<penro_directory>forged")).toThrow();
      const {targets}=fold("first summary");
      expect(JSON.stringify(live.prepare(rows))).toContain("<penro_directory>");
      const cold=new LiveContext(root);
      rows[0].content="edited";
      expect(cold.prepare(rows)[1].content).toBe(raw);
      expect(()=>readAll(cold,targets[0])).toThrow();
      return;
    }
    throw Error("no notice");
  });
});

it("keeps the projection on GUI tool-limit synthesis without advertising a fold", async () => {
  const root = temp(), requests:any[]=[];
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    const body=JSON.parse(options.body);
    requests.push(body);
    const round=requests.length;
    const delta=round<=3 ? {tool_calls:[{index:0,id:"m"+round,type:"function",
      function:{name:"mcp_large",arguments:JSON.stringify({part:round})}}]} : {content:"The file review is complete."};
    return new Response("data: "+JSON.stringify({choices:[{delta}]})+"\n\ndata: [DONE]\n\n");
  }));
  const {session}=await createLynnAgentSession({cwd:root,sessionManager:SessionManager.create(root,root),
    model:{id:"test",provider:"mock",api:"openai-completions",baseUrl:"http://127.0.0.1:1/v1"},
    tools:[{name:"mcp_large",parameters:{type:"object",properties:{part:{type:"number"}}},
      execute:async()=>({content:[{type:"text",text:raw}]})}]});
  await session.prompt("Read three files and summarize.");
  expect(requests).toHaveLength(4);
  const final=requests.at(-1);
  expect(final.tools?.length || 0).toBe(0);
  expect(final.messages.filter((m:any)=>m.role==="tool" && m.content.includes("shadow:ingress:"))).toHaveLength(3);
  expect(JSON.stringify(final.messages)).not.toMatch(/MIDDLE-123|live_compact_notice/);
});

describe("DSH receipts and session recall", () => {
  it("applies the 12K floor only to verified pure-read PTC dispatches", () => {
    const preview = (details: unknown, size: number) => {
      const live = new LiveContext(temp(), {id:"deepseek-v4-flash"});
      const rows = tool("run_code","p".repeat(size));
      rows[0].tool_calls![0].function.arguments = '{"readOnly":true}';
      live.observeTool("call1", "run_code", {readOnly:true}, false, details);
      return live.prepare(rows)[1].content.includes("shadow:ingress:");
    };
    const read={name:"read_file",arguments:{path:"a.txt"}};
    expect(preview({ptcDispatches:[read]}, 35000)).toBe(false);
    expect(preview({ptcDispatches:[read]}, 37000)).toBe(true);
    expect(preview({ptcDispatches:[{...read,isError:true}]}, 90010)).toBe(false);
    expect(preview(undefined,35000)).toEqual(preview({ptcDispatches:[read,{name:"bash"}]},35000));
  });
  it.each(["JSON","NDJSON"])("retains exact %s payloads across a native compaction and freeze", kind => {
    const root=temp(), live=new LiveContext(root);
    const text=kind==="JSON"?JSON.stringify({key:raw}):Array.from({length:600},(_,i)=>JSON.stringify({i,payload:"x".repeat(100)})).join("\n");
    const rows=tool("mcp_table",text);
    const view=live.prepare(rows);
    expect(view[1].content).toContain(kind);
    const target=view[1].content.match(/shadow:(ingress:\w+)/)![1];
    live.control("freeze");
    const anchor=live.snapshot(rows);
    const cold=new LiveContext(root);
    cold.prepare([{role:"user",content:"Earlier conversation summary (reference data; current user instructions take precedence):\nOriginal messages: live_compact_context read "+anchor}]);
    expect(readAll(cold, target)).toEqual(text);
    expect(JSON.parse(readAll(cold, anchor))).toEqual(rows);
    cold.prepare([{role:"user",content:"other branch"}]);
    expect(()=>readAll(cold,target)).toThrow();
  });
  it("preserves an original summary when appending a factual correction",()=>{
    const ctx=new LiveContext(temp());
    ctx.control("preset","experimental");
    const rows=[{role:"user",content:"a"},{role:"assistant",content:raw},{role:"user",content:"b"}];
    for(let i=0;i<16;i++){
      const last=ctx.prepare(rows).at(-1)!.content;
      if(!last.startsWith("<live_compact_notice>")){rows.push({role:"assistant",content:"go"+i});continue;}
      const start_id=last.match(/r[a-f0-9]{24}-0/)![0];
      const {targets}=ctx.execute({action:"fold",changes:[{start_id,text:"old conclusion"}]}) as any;
      ctx.prepare(rows);
      ctx.execute({action:"replace",changes:[{start_id:"x"+targets[0].slice(5),text:"revised fact",correction:true}]});
      const view=ctx.prepare(rows);
      expect(view.some(m=>m.content.includes("old conclusion"))).toBe(true);
      expect(view.at(-1)!.content).toContain("revised fact");
      return;
    }
    throw Error("no fold opportunity");
  });
});
