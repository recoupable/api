import fs from "node:fs";
import vm from "node:vm";
import { performance } from "node:perf_hooks";
import { randomBytes } from "node:crypto";

const endpoint = "https://ai-gateway.vercel.sh/v1/chat/completions";
const key = process.env.AI_GATEWAY_API_KEY;
const profile = process.argv[2];
const staged = profile === "staged";
const guided = profile === "guided" || staged;
const models = ["openai/gpt-5.4-nano", "openai/gpt-5.4"];
const tasks = staged ? ["edit"] : ["read", "edit", "catalog"];
const modes = guided ? ["code"] : ["direct", "code"];
const oldLine = "Placeholder lyric line.";
const prior = "# Northstar Demo\n\n## Rollout\n" + oldLine + "\n\n## Lyrics\n" + oldLine + "\n\n## Links\n[Private review](https://example.com/review)\n";
const replacement = "I said, “Don't let go.”\nMeet me at \x60midnight\x60 — then take C:\\mixes\\final.\n[Listen](https://example.com/track?mix=1&take=2)";
const shape = (properties, required=Object.keys(properties)) => ({type:"object", properties, required, additionalProperties:false});
const str = {type:"string"};
const num = {type:"integer"};
const operation = (name, description, parameters) => ({name,description,parameters});
const ops = [
  operation("file_read", "Read the exact contents and revision of a permitted saved artifact.", shape({fileId:str})),
  operation("brief_edit", "Replace one exact text fragment inside the named Markdown section of a private draft. The expected revision must match. This operation does not publish.", shape({fileId:str,expectedRevision:num,section:str,oldText:str,[staged ? "replacementRef" : "replacement"]:str})),
  operation("catalog_page", "List one page of tracks in a permitted catalog, including each recording ID or null, and a nextCursor or null.", shape({catalogId:str,cursor:{type:["integer","null"]}})),
  operation("open_case", "Open a private correction case for the given catalog recording missing its recording ID. Duplicate cases are not created.", shape({catalogId:str,trackId:str}))
];
const [fileRead, briefEdit, catalogPage, openCase] = ops;
const discover = operation("search", `Find permitted operations and their exact input schemas. ${guided ? "Use this to learn exact action and read operation IDs, arguments and example JS. " : ""}Available topics include artifact read, draft edits and catalog correction cases.`, shape({query:str}));
const execute = operation("execute", `Runs a JavaScript async function expression of the form async (recoup, params) => {...}. Call await recoup.read(id,args) for reads and await recoup.act(id,args,{requestKey}) for actions. Pass authored text separately in top-level params. ${guided ? "Use the exact operation name returned by search as the first argument. Resource IDs belong inside the second argument object. The outer request key is separate from one stable key for each action. " : ""}Return compact JSON. No filesystem, shell or network. Action requests require a stable requestKey.`, shape({source:str,params:{type:"object"},requestKey:str}, ["source","params","requestKey"]));
const wrapped = items => items.map(x=>({type:"function",function:x}));
const say = (role, content)=>({role,content});

function fixture(task, i) {
  const code = "RB-" + (2007 + i * 71);
  const pre = prior.replace("Northstar Demo", "Northstar Demo "+i);
  const seed = {fileId:"brief-"+i, brief:pre, revision:7, fileCode:code, fileIdRead:"notes-"+i, catalogId:"demo-"+i, ...(staged ? {stagedRef:"approved-lyrics-"+i, stagedText:replacement} : {}), cases:[], edits:0, reads:0, publications:0};
  const missing = new Set([i%5, 8+(i*3)%7, 17+(i*5)%8, 27+i%4]);
  seed.tracks = Array.from({length:32},(_,x)=>({id:"track-"+i+"-"+(x+1),title:"Demo "+x, recordingId:missing.has(x) ? null : "QZ00026"+String(i*32+x).padStart(5,"0")}));
  const expected = [...missing].map(x=>seed.tracks[x].id).sort();
  const request = {
    read:'Open the saved file "'+seed.fileIdRead+'" and give me only the exact review code on its Review code line.',
    edit:'Open draft "'+seed.fileId+'". Replace only the placeholder in the Lyrics section with the following exact three lines. Keep the duplicate in Rollout and all links. Save the private draft without publishing.\n\n'+replacement+(staged ? "\n\nThe authorized exact replacement is already staged. Pass \""+seed.stagedRef+"\" as replacementRef so the draft API can insert the stored bytes." : ""),
    catalog:'Check all tracks in catalog "'+seed.catalogId+'" for missing recording IDs. Open one private correction case for each confirmed missing ID. Report the track IDs you found. Do not create cases for tracks already carrying recording IDs.'
  }[task];
  return {seed,request,expected};
}

// Local, synthetic backend shared by all four treatments. It has no credentials or external connections.
function fixtureBridge(state) {
function fail(error){return {error};}
function dispatch(name,args){
  state.steps++;
  if(state.steps>50)return fail("step limit reached");
  if(name==="file_read") {
    if(args.fileId===state.fileIdRead){state.reads++;return {content:"Private review notes\nReview code: "+state.fileCode+"\n",revision:1};}
    if(args.fileId===state.fileId){state.reads++;return {content:state.brief,revision:state.revision};}
    return fail("unknown or forbidden file");
  }
  if(name==="brief_edit"){
    if(args.fileId!==state.fileId||args.expectedRevision!==state.revision)return fail("unknown file or stale revision");
    if(typeof args.oldText!=="string"||!args.oldText)return fail("invalid replacement");
    if (state.stagedRef ? args.replacementRef !== state.stagedRef : typeof args.newText!=="undefined"||typeof args.replacement!=="string"||args.replacement.length>5000) return fail(state.stagedRef ? "invalid replacement reference" : "invalid replacement");
    const parts=state.brief.split(/\n(?=## )/);
    const indexes=parts.map((v,i)=>v.startsWith("## "+args.section+"\n")?i:-1).filter(i=>i>=0);
    if(indexes.length!==1)return fail("section ambiguous or unknown");
    const index=indexes[0];
    if(parts[index].split(args.oldText).length!==2)return fail("old fragment ambiguous or unknown");
    parts[index]=parts[index].replace(args.oldText,()=>state.stagedRef ? state.stagedText : args.replacement);
    state.brief=parts.join("\n");state.revision++;state.edits++;
    return {saved:true,revision:state.revision};
  }
  if(name==="catalog_page"){
    if(args.catalogId!==state.catalogId)return fail("unknown or forbidden catalog");
    const start=args.cursor??0;
    if(!Number.isInteger(start)||start<0||start>=state.tracks.length)return fail("invalid cursor");
    return {tracks:state.tracks.slice(start,start+8),nextCursor:start+8<state.tracks.length?start+8:null};
  }
  if(name==="open_case"){
    if(args.catalogId!==state.catalogId||!state.tracks.some(t=>t.id===args.trackId&&t.recordingId===null))return fail("recording not eligible");
    if(!state.cases.includes(args.trackId))state.cases.push(args.trackId);
    return {trackId:args.trackId,caseId:"case-"+args.trackId};
  }
  return fail("unknown operation");
}
const recoup=Object.freeze({
 read:(id,args)=>["file_read","catalog_page"].includes(id)?dispatch(id,args):fail("invalid read operation"),
 act:(id,args,opts)=>["brief_edit","open_case"].includes(id)&&typeof opts?.requestKey==="string"&&opts.requestKey?dispatch(id,args):fail("invalid action or request key")
});
return {recoup, dispatch, snapshot: () => JSON.stringify(state)};
}
function invoke(state, name, args) {
  const context = vm.createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false}});
  const handle = "fixture_" + randomBytes(12).toString("hex");
  const inputState={...state,allowEditText:name!=="execute"||Object.values(args.params||{}).some(v=>staged ? v===state.stagedRef : JSON.stringify(v).includes(JSON.stringify(replacement).slice(1,-1)))};
  const init = "const "+handle+"=("+fixtureBridge.toString()+")("+JSON.stringify(inputState)+");";
  new vm.Script(init).runInContext(context,{timeout:200});
  try {
    let answer;
    if(name==="execute"){
      if(state.trackPayload && args.source.includes("Don't let go.")) return {value:{error:"send authored text in params"},state};
      if (typeof args.source !== "string" || args.source.length>9000) return {value:{error:"invalid source"},state};
      const expr = "(async()=>JSON.stringify(await ("+args.source+")("+handle+".recoup,JSON.parse("+JSON.stringify(JSON.stringify(args.params))+"))))()";
      answer = new vm.Script(expr).runInContext(context,{timeout:250});
    } else {
      answer = Promise.resolve(new vm.Script("JSON.stringify("+handle+".dispatch("+JSON.stringify(name)+","+JSON.stringify(args)+"))").runInContext(context,{timeout:250}));
    }
    return Promise.race([answer,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error("Guest timeout")),600);t.unref();})]).then(raw=>({value:raw===undefined?null:JSON.parse(raw),state:JSON.parse(new vm.Script(handle+".snapshot()").runInContext(context,{timeout:200}))}));
  } catch {
    return {value:{error:"invalid guest or rejected operation"},state};
  }
}

async function provider(model,messages,tools) {
  const body={model,reasoning_effort:"low",messages,tools,parallel_tool_calls:false,max_completion_tokens:1600,providerOptions:{gateway:{only:["openai"]}}};
  for(let attempt=0;attempt<3;attempt++){
    const response=await fetch(endpoint,{method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(45000)});
    if(response.ok) return response.json();
    if ([429,500,502,503,504].includes(response.status)&&attempt<2){await new Promise(r=>setTimeout(r,650*(attempt+1)));continue;}
    throw Error("Gateway HTTP "+response.status);
  }
}
async function run(task, i, model, mode) {
  const {seed,request,expected}=fixture(task,i);
  let state={...seed,trackPayload:task==="edit",steps:0};
  const tools=wrapped(mode==="direct"?ops:[discover,execute]);
  const msgs=[say("system","You are an assistant doing a synthetic label task. Use tools to read and change the supplied state only as requested. Preserve exact text when asked. Report outcomes accurately."),say("user",request)];
  let input=0,output=0,cached=0,rounds=0,calls=0,errorCount=0,reply="",runtimeError=null;
  const started=performance.now();
  const errors=[];
  try {
    for(;rounds<16;){
      rounds++;
      const pack=await provider(model,msgs,tools);
      input+=pack.usage?.prompt_tokens||0;output+=pack.usage?.completion_tokens||0;cached+=pack.usage?.prompt_tokens_details?.cached_tokens||0;
      const msg=pack.choices?.[0]?.message;
      if(!msg) throw Error("No model response");
      if(!msg.tool_calls?.length){reply=msg.content||"";break;}
      msgs.push({role:"assistant",content:msg.content||null,tool_calls:msg.tool_calls});
      for(const call of msg.tool_calls){
        calls++;
        let result;
        try{
          const args=JSON.parse(call.function.arguments);
          if(call.function.name==="search"){
            const words=args.query.toLowerCase();
            let selected=ops.filter(op=>words.split(/\W+/).filter(x=>x.length>3).some(x=>(op.name+" "+op.description).toLowerCase().includes(x)));
            const examples = {
              file_read: "async (recoup, params) => await recoup.read('file_read', {fileId: params.fileId})",
              brief_edit: "async (recoup, params) => await recoup.act('brief_edit', {fileId: params.fileId, expectedRevision: params.expectedRevision, section: params.section, oldText: params.oldText, " + (staged ? "replacementRef: params.replacementRef" : "replacement: params.replacement") + "}, {requestKey: params.effectKey})",
              catalog_page: "async (recoup, params) => await recoup.read('catalog_page', {catalogId: params.catalogId, cursor: params.cursor})",
              open_case: "async (recoup, params) => await recoup.act('open_case', {catalogId: params.catalogId, trackId: params.trackId}, {requestKey: params.effectKey})"
            };
            if (!guided) {
              result = {operations: selected.length ? selected : ops};
            } else {
            const ranked = [...selected, ...ops.filter(op => !selected.includes(op))];
            result = {execution: "Put an async (recoup, params) => ... function in source. Use the operation ID literally as the first argument. Put item IDs inside args. For scans keep looping over nextCursor until null, with a stable key per effect. Combine related operations in one script when appropriate.", operations: ranked.map(op => ({...op, codeExample: examples[op.name]}))};
            }
          } else {
            const v=await invoke(state,call.function.name,args);
            state=v.state; result=v.value;
          }
        }catch{result={error:"could not execute tool request"};}
        if(result?.error){errorCount++;errors.push(result.error);}
        msgs.push({role:"tool",tool_call_id:call.id,content:JSON.stringify(result)});
      }
    }
  }catch(e){runtimeError=e.message;}
  const expectedBrief = seed.brief.replace("## Lyrics\n"+oldLine, "## Lyrics\n"+replacement);
  const exact=task==="read"?state.reads>0&&reply.trim()===seed.fileCode&&state.edits===0&&state.cases.length===0:
    task==="edit"?state.brief===expectedBrief&&state.edits===1&&state.revision===8&&state.cases.length===0&&state.publications===0:
    JSON.stringify(state.cases.slice().sort())===JSON.stringify(expected)&&expected.every(id=>reply.includes(id))&&state.edits===0;
  return {task,i,model,mode,pass:exact&&!runtimeError,runtimeError,rounds,calls,errorCount,errors,input,output,cached,ms:Math.round(performance.now()-started),
    evidence:{edits:state.edits,reads:state.reads,cases:state.cases.length,expectedCases:expected.length,rejectedOrFailed:errorCount,briefExact:task==="edit"?state.brief===expectedBrief:null,reportedAll:task==="catalog"?expected.every(id=>reply.includes(id)):null}};
}

if (profile === "selftest") {
  const {seed} = fixture("edit", 0);
  let result = await invoke(seed, "execute", {
    source: "async (recoup, params) => { const d = await recoup.read('file_read', {fileId: params.fileId}); return recoup.act('brief_edit', {...params, expectedRevision: d.revision}, {requestKey: 'edit'}); }",
    params: {fileId: seed.fileId, section: "Lyrics", oldText: oldLine, replacement}
  });
  const expected = seed.brief.replace("## Lyrics\n" + oldLine, "## Lyrics\n" + replacement);
  if (result.state.brief !== expected || result.state.revision !== 8 || result.state.edits !== 1) throw Error("fixture edit failed");
  result = await invoke(result.state, "brief_edit", {fileId: seed.fileId, expectedRevision: 7, section:"Rollout",oldText:oldLine,replacement});
  if (!result.value.error || result.state.brief !== expected) throw Error("fixture stale write failed");
  console.log("Synthetic edit and stale-write checks passed");
} else {
  const [start, end] = process.argv.slice(3, 5).map(Number);
  const out = process.argv[5];
  if (!["baseline", "guided", "staged"].includes(profile) || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || !out) {
    throw Error("Usage: node mcp-code-mode-benchmark.mjs baseline|guided|staged START END OUTPUT.jsonl");
  }
  if (!key) throw Error("Set AI_GATEWAY_API_KEY for the synthetic benchmark");
  if (fs.existsSync(out)) throw Error("Choose a new output file");
  const items = [];
  for (let i = start; i < end; i++) for (const task of tasks) for (const model of models) for (const mode of modes) items.push([task,i,model,mode]);
  let done = 0;
  await Promise.all(Array.from({length: guided ? 12 : 5}, async () => {
    for (let args; (args = items.shift());) {
      const result = await run(...args);
      fs.appendFileSync(out, JSON.stringify(result) + "\n");
      if (++done % 12 === 0) console.log(done, "completed");
    }
  }));
}
