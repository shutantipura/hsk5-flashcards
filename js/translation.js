// English -> Chinese production. Reference matching is not semantic grading.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { profileName } from './api.js';

export const normalizeChinese=s=>String(s||'').normalize('NFKC').replace(/[\p{P}\s]/gu,'');
const promptKey=s=>String(s).trim().toLowerCase().replace(/\s+/g,' ').replace(/[.!?]+$/,'');
export function translationBank(vocab,examples,level){
  const result=[],seen=new Set();
  for(const w of vocab){
    if(w.l!==level)continue;
    for(const e of examples.get(w.i)||[]){
      if(!e.en?.trim()||!e.zh?.trim()||!e.tokens?.includes(w.h)||e.maxLevel>level)continue;
      const prompt=e.en.trim(),key=w.h+'\u0000'+promptKey(prompt);
      if(seen.has(key))continue;
      seen.add(key);
      result.push({id:level+':'+w.i+':'+e.zh,level,target:w.h,pinyin:w.p,meaning:(w.m||[]).join('; '),english:prompt,reference:e.zh});
    }
  }
  return result;
}
// Production is distinct from recognition. Use the last attempt at each written
// form, and prefer a new context rather than repeating a memorised sentence.
export function translationQueue(bank,progress={},size=10,context={}){
  const {settings={},library=[],now=Date.now(),random=Math.random,mode='smart'}=context;
  const day=86400000, groups=new Map(),seen=new Map();
  for(const q of bank){const k=q.level+':'+q.target;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(q);}
  for(const p of library){
    const visit=settings.readerVisits?.[p.id],t=Date.parse(visit?.updated_at||'');
    if(!visit)continue;
    const targets=new Set([...(p.targets||[]),...(p.learnerTargets||[]),...(p.challengeTargets||[])]);
    for(const h of new Set(p.tokens||[])){
      const k=p.level+':'+h,old=seen.get(k)||{last:0,count:0,target:false};
      seen.set(k,{last:Math.max(old.last,Number.isFinite(t)?t:0),count:old.count+1,target:old.target||targets.has(h)});
    }
  }
  const ranked=[];
  for(const [key,items] of groups){
    const attempts=items.filter(q=>progress[q.id]).map(q=>({q,p:progress[q.id]})).sort((a,b)=>(Date.parse(b.p.updated_at)||0)-(Date.parse(a.p.updated_at)||0));
    const last=attempts[0],rating=settings.flashcardRatings?.[key],mark=settings.readerWords?.[items[0].target];
    // Exposure at higher levels also counts, but never changes recognition mastery.
    const exposure=[1,2,3,4,5].filter(l=>l>=items[0].level).map(l=>seen.get(l+':'+items[0].target)).filter(Boolean).sort((a,b)=>b.last-a.last)[0];
    const lastTime=Date.parse(last?.p.updated_at||'')||0;
    const weak=last&&(last.p.rating==='again'||last.p.targetStatus==='misused'||last.p.targetStatus==='absent'||last.p.aiRecommendation==='again');
    const streak=last?.p.streak??(last?.p.rating==='good'?1:0);
    const due=last&&(Date.parse(last.p.due||'')||lastTime+(weak?0:day*Math.min(30,2**Math.max(0,streak-1))));
    let priority,reason;
    if(weak&&due<=now){priority=0;reason='Reinforce a difficult translation';}
    else if(last&&due<=now){priority=1;reason='Translation review due';}
    else if(!last&&(mark?.status==='learning'||['unknown','unsure'].includes(rating?.rating))){priority=2;reason='Build confidence in a difficult word';}
    else if(!last&&exposure&&exposure.target&&now-exposure.last<=14*day){priority=3;reason='Recently studied passage vocabulary';}
    else if(!last&&(rating||exposure||mark)){priority=4;reason='Turn familiar vocabulary into active recall';}
    else if(!last){priority=5;reason='New vocabulary';}
    else {priority=6;reason='Extra production practice';}
    const choices=[...items].map(q=>({q,repeat:q.id===last?.q.id,stamp:Date.parse(progress[q.id]?.updated_at||'')||0,tie:random()})).sort((a,b)=>Number(a.repeat)-Number(b.repeat)||a.stamp-b.stamp||a.tie-b.tie).map(x=>({...x.q,reason}));
    if(mode==='due'&&priority>1)continue;
    if(mode==='new'&&last)continue;
    ranked.push({choices,priority,due:due||0,recent:exposure?.last||0,tie:random()});
  }
  const prompts=new Set(),out=[];
  for(const row of ranked.sort((a,b)=>a.priority-b.priority||(a.priority<=1?a.due-b.due:0)||b.recent-a.recent||a.tie-b.tie)){
    if(out.length>=size)break;
    const q=row.choices.find(x=>!prompts.has(promptKey(x.english)));
    if(q){prompts.add(promptKey(q.english));out.push(q);}
  }
  return out;
}
export function nextTranslationProgress(q,bank,progress,rating,feedback,now=Date.now(),attempt={}){
  const previous=bank.filter(x=>x.target===q.target&&x.level===q.level&&progress[x.id]).map(x=>progress[x.id]).sort((a,b)=>(Date.parse(b.updated_at)||0)-(Date.parse(a.updated_at)||0))[0];
  const targetStatus=feedback?.targetStatus||(attempt.skipped?'absent':attempt.answer!=null&&!referenceCheck(q,attempt.answer).containsTarget?'absent':null);
  const weak=rating==='again'||attempt.skipped||targetStatus==='misused'||targetStatus==='absent'||feedback?.recommendation==='again';
  const streak=weak?0:(previous?.streak??(previous?.rating==='good'?1:0))+1;
  const interval=weak?10*60000:86400000*Math.min(30,2**Math.max(0,streak-1));
  return {rating:attempt.skipped?'again':rating,streak,targetStatus,rewritten:!!attempt.rewritten,updated_at:new Date(now).toISOString(),due:new Date(now+interval).toISOString(),...(feedback?{scores:feedback.scores,issues:feedback.issues?.map(x=>x.type).slice(0,8)||[],aiRecommendation:feedback.recommendation}:{})};
}
export function translationStats(bank,progress={},now=Date.now()){
  const latest=new Map(),targets=new Set();
  for(const q of bank){
    const key=q.level+':'+q.target;targets.add(key);
    const p=progress[q.id];if(!p)continue;
    const old=latest.get(key);
    if(!old||Date.parse(p.updated_at)>=Date.parse(old.updated_at))latest.set(key,p);
  }
  const out={total:targets.size,practised:latest.size,due:0,reinforce:0,confident:0,assessed:0,issues:{}};
  for(const p of latest.values()){
    const weak=p.rating==='again'||p.targetStatus==='absent'||p.targetStatus==='misused'||p.aiRecommendation==='again';
    if(weak)out.reinforce++;
    if((p.streak??0)>=3&&!weak)out.confident++;
    const when=Date.parse(p.due||'')||((Date.parse(p.updated_at)||0)+(weak?0:86400000*Math.min(30,2**Math.max(0,(p.streak??1)-1))));
    if(when<=now)out.due++;
    if(p.scores)out.assessed++;
    for(const issue of new Set(p.issues||[]))out.issues[issue]=(out.issues[issue]||0)+1;
  }
  return out;
}
export function referenceCheck(q,answer){
  return {exact:normalizeChinese(answer)===normalizeChinese(q.reference),containsTarget:normalizeChinese(answer).includes(q.target)};
}
export function aiPrompt(q,answer){
  return 'Act as a Mandarin Chinese tutor. Assess the learner translation for meaning, grammar, and naturalness separately (0–5 each). Accept correct alternatives, including synonyms; do not deduct for missing the hidden target word. Independently assess whether the target word is used appropriately, absent, or misused. For each actual error, quote the problematic Chinese fragment, classify it (word choice, grammar, word order, omitted/changed meaning, or naturalness), explain why it is wrong or awkward, give the corrected fragment, and recommend a reusable rule or collocation plus a short example. Separate errors from optional stylistic improvements. Give a minimally corrected sentence, a natural target-word model answer, and one concrete practice recommendation. Do not invent errors. Input data: '+JSON.stringify({level:q.level,english:q.english,reference:q.reference,target:q.target,answer});
}
export function createTranslation({S,shell,saveSettings,esc,getLibrary=()=>[]}){
  const $=s=>document.querySelector(s);
  let level=5,queue=[],index=0,answer='',revealed=false,run=0,busy=false,code='',feedback=null,counts={again:0,good:0},mode='smart',size=10,rewritten=false;
  const progress=()=>S.settings.translationProgress||{};
  const bank=()=>translationBank(S.vocab,S.examples||new Map(),level);
  const nav='<div class="flash-subnav"><a class="btn" href="#/flashcards">Flashcards</a><a class="btn primary" href="#/translation" aria-current="page">Translation</a></div>';
  const wrap=html=>shell('flashcards',html);
  function open(){
    run++;busy=false;level=profileName()==='Girlfriend'?4:5;
    menu();
  }
  function menu(){
    run++;busy=false;
    const items=bank();
    const stats=translationStats(items,progress());
    const selected=translationQueue(items,progress(),size,{settings:S.settings,library:getLibrary(),mode});
    wrap('<header class="hdr"><div><p class="read-eyebrow">ACTIVE RECALL</p><h1>Sentence translation</h1><p class="muted">Translate English into Chinese. Discover the target word only after you answer.</p></div></header>'+nav+'<section class="card"><label>HSK level<select id="translation-level">'+[1,2,3,4,5].map(l=>'<option value="'+l+'" '+(l===level?'selected':'')+'>HSK '+l+'</option>').join('')+'</select></label><label>Study mode<select id="translation-mode">'+[['smart','Smart selection'],['due','Due reviews only'],['new','New target words only']].map(([k,v])=>'<option value="'+k+'" '+(k===mode?'selected':'')+'>'+v+'</option>').join('')+'</select></label><label>Session length<select id="translation-size">'+[5,10,20,30].map(n=>'<option value="'+n+'" '+(n===size?'selected':'')+'>'+n+' sentences</option>').join('')+'</select></label><div class="kv"><span>Target words practised</span><b>'+stats.practised+' / '+stats.total+'</b></div><div class="kv"><span>Due for review</span><b>'+stats.due+'</b></div><div class="kv"><span>Need reinforcement</span><b>'+stats.reinforce+'</b></div><div class="kv"><span>3+ successful self-reviews</span><b>'+stats.confident+'</b></div><p class="muted small">'+items.length+' level-checked example prompts · '+items.filter(q=>progress()[q.id]).length+' practised</p><button type="button" class="btn primary" id="translation-start" '+(!selected.length?'disabled':'')+'>Start '+selected.length+' sentences</button>'+(selected.length?'':'<p class="muted small">No matching targets. Change study mode or return when reviews are due.</p>')+'</section><section class="card"><h3>How feedback works</h3><p>Compare with a model translation. AI feedback, when configured, evaluates meaning, grammar and naturalness and accepts valid alternatives. Target-word use is a separate observation.</p><p class="muted small">Your translation is sent to the AI provider only if you request AI feedback. Smart selection uses completed passages, flashcard familiarity, and separate translation review intervals. Difficult words return in a different sentence when available.</p></section>');
    $('#translation-level').onchange=e=>{level=+e.target.value;menu();};
    $('#translation-mode').onchange=e=>{mode=e.target.value;menu();};
    $('#translation-size').onchange=e=>{size=+e.target.value;menu();};
    $('#translation-start').onclick=()=>{queue=selected;index=0;counts={again:0,good:0};answer='';revealed=false;render();};
  }
  function render(){
    run++;busy=false;feedback=null;rewritten=false;
    if(index>=queue.length){wrap('<header class="hdr"><h1>Translation complete</h1></header><section class="card"><div class="kv"><span>Ready to review again</span><b>'+counts.again+'</b></div><div class="kv"><span>Understood</span><b>'+counts.good+'</b></div></section><button class="btn primary" id="translation-menu">Another session</button>');$('#translation-menu').onclick=menu;return;}
    const q=queue[index],check=referenceCheck(q,answer);
    wrap('<button type="button" class="link" id="translation-back">‹ Translation menu</button><div class="flash-counter"><span>HSK '+q.level+' · English → Chinese</span><span>'+(index+1)+' / '+queue.length+'</span></div><div class="flash-track"><div style="width:'+((index+(revealed?1:0))/queue.length*100)+'%"></div></div><section class="card"><p class="read-eyebrow">TRANSLATE THIS SENTENCE</p><h2>'+esc(q.english)+'</h2>'+(revealed?'<div id="translation-first-answer"><h3>Your answer</h3><p lang="zh-CN" class="example-zh">'+esc(answer||'Not attempted')+'</p></div>':'<form id="translation-form"><label>Your Chinese translation<textarea id="translation-answer" rows="4" maxlength="500" lang="zh-CN" placeholder="请输入中文…" required></textarea></label><button class="btn primary">Check translation</button></form><button type="button" class="btn ghost" id="translation-skip">I don’t know · reveal</button>')+'</section>'+(revealed?'<section class="card" id="translation-model"><h3>Model translation</h3><p class="example-zh" lang="zh-CN">'+esc(q.reference)+' <button class="link" data-say="'+esc(q.reference)+'" aria-label="Listen to model translation">🔊</button></p><h3>Hidden target word</h3><p><b lang="zh-CN">'+esc(q.target)+'</b> · '+esc(q.pinyin)+'</p><p>'+esc(q.meaning)+'</p><p class="muted small">'+(check.exact?'Exact reference match (ignoring punctuation and spaces).':answer?'Different from the reference. This may still be a correct translation.':'No answer submitted.')+' '+(check.containsTarget?'Target text appears in your answer; appropriate use requires contextual evaluation.':'Target word not detected; a synonym may be valid.')+'</p></section>'+(answer?'<section class="card"><h3>AI feedback</h3><p class="muted small">Optional online assessment. Requires a configured AI service and access code; your answer and exercise are sent to the provider.</p><details><summary>AI access code</summary><label>Access code<input id="translation-code" type="password" autocomplete="off" maxlength="256"></label></details><button type="button" class="btn primary" id="translation-ai">Analyse with AI</button><button type="button" class="btn" id="translation-copy">Copy evaluation prompt for ChatGPT</button><div id="translation-feedback" aria-live="polite"></div></section>':'')+'<section class="card" id="translation-rewrite-card"><h3>Learn from your mistake</h3><p class="muted small">Hide the model and try writing it again from memory. This is guided practice, not another scored review.</p><button type="button" class="btn" id="translation-rewrite">Rewrite from memory</button><div id="translation-rewrite-area" hidden></div></section><section class="card" id="translation-rating-card"><h3>How did you do on the first attempt?</h3><div class="row2"><button class="btn bad" data-translation-rate="again">Practise again</button><button class="btn good" data-translation-rate="good">Understood</button></div><p id="translation-error" class="muted small" role="status"></p></section>':''));
    $('#translation-back').onclick=menu;
    if(!revealed){
      $('#translation-answer').value=answer;
      $('#translation-form').onsubmit=e=>{e.preventDefault();const v=$('#translation-answer').value.trim();if(!v)return;answer=v;revealed=true;render();};
      $('#translation-skip').onclick=()=>{answer='';revealed=true;render();};
      return;
    }
    if(answer){
      $('#translation-code').value=code;
      $('#translation-code').oninput=e=>{code=e.target.value;};
      $('#translation-copy').onclick=async()=>{const out=$('#translation-feedback');try{await navigator.clipboard.writeText(aiPrompt(q,answer));out.textContent='Copied. Paste into ChatGPT to get feedback.';}catch{const t=document.createElement('textarea');t.value=aiPrompt(q,answer);t.readOnly=true;t.rows=7;out.replaceChildren(t);t.select();}};
      $('#translation-ai').onclick=()=>evaluate(q);
    }
    $('#translation-rewrite').onclick=()=>rewrite(q);
    if(!answer){const good=document.querySelector('[data-translation-rate="good"]');if(good)good.disabled=true;}
    document.querySelectorAll('[data-translation-rate]').forEach(b=>b.onclick=()=>rate(q,b.dataset.translationRate));
  }
  function rewrite(q){
    const area=$('#translation-rewrite-area'),model=$('#translation-model'),rating=$('#translation-rating-card'),ai=$('#translation-ai')?.closest('section.card');
    const original=$('#translation-rewrite');
    original.hidden=true;$('#translation-first-answer').hidden=true;model.hidden=true;rating.hidden=true;if(ai)ai.hidden=true;area.hidden=false;
    area.innerHTML='<p><b>'+esc(q.english)+'</b></p><form id="translation-rewrite-form"><label>Try again without looking<textarea id="translation-rewrite-answer" rows="3" maxlength="500" lang="zh-CN" required></textarea></label><button class="btn primary">Compare rewrite</button></form><button type="button" class="btn ghost" id="translation-rewrite-cancel">Cancel rewrite</button><div id="translation-rewrite-result" role="status"></div>';
    const restore=()=>{$('#translation-first-answer').hidden=false;model.hidden=false;rating.hidden=false;if(ai)ai.hidden=false;original.hidden=false;};
    $('#translation-rewrite-cancel').onclick=()=>{area.hidden=true;restore();};
    $('#translation-rewrite-form').onsubmit=e=>{
      e.preventDefault();const value=$('#translation-rewrite-answer').value.trim();if(!value)return;
      rewritten=true;const check=referenceCheck(q,value);
      $('#translation-rewrite-result').textContent=check.exact?'Matches the reference. Well done practising.':'Different from the reference; compare your wording. Other correct translations are possible.';
      restore();$('#translation-rewrite-form').hidden=true;$('#translation-rewrite-result').insertAdjacentHTML('beforebegin','<p lang="zh-CN" class="example-zh">'+esc(value)+'</p>');$('#translation-rewrite-cancel').textContent='Close rewrite';
    };
    $('#translation-rewrite-answer').focus();
  }
  async function evaluate(q){
    const out=$('#translation-feedback'),btn=$('#translation-ai'),g=run,submitted=answer;
    if(!code.trim()){out.textContent='Enter the AI access code first, or copy the evaluation prompt into ChatGPT.';return;}
    btn.disabled=true;out.textContent='Analysing…';
    try{
      const r=await fetch(SUPABASE_URL+'/functions/v1/translation-feedback',{method:'POST',headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json','x-hsk-access':code.trim()},body:JSON.stringify({level:q.level,english:q.english,reference:q.reference,target:q.target,answer:submitted}),signal:AbortSignal.timeout(25000)});
      if(!r.ok)throw Error(r.status===401||r.status===403?'Access code rejected.':r.status===503?'AI service is not configured yet.':'AI service unavailable.');
      const d=await r.json();
      if(g!==run||$('#translation-feedback')!==out)return;
      if(d.assessment&&typeof d.assessment==='object'){
        feedback=d.assessment;
        const a=feedback, scores=a.scores||{};
        out.innerHTML='<section class="card"><h3>Translation quality</h3><div class="kv"><span>Meaning</span><b>'+esc(scores.meaning)+'/5</b></div><div class="kv"><span>Grammar</span><b>'+esc(scores.grammar)+'/5</b></div><div class="kv"><span>Naturalness</span><b>'+esc(scores.naturalness)+'/5</b></div><p>'+esc(a.summary)+'</p><p><b>Target word:</b> '+esc(a.targetStatus)+' — '+esc(a.targetExplanation)+'</p><h3>Corrected sentence</h3><p class="example-zh" lang="zh-CN">'+esc(a.corrected)+' <button class="link" data-say="'+esc(a.corrected)+'">🔊</button></p><h3>Why / how to improve</h3>'+((a.issues||[]).length?(a.issues||[]).map(x=>'<div class="example"><div class="example-body"><b>'+esc(x.type)+' · '+esc(x.severity)+'</b><p lang="zh-CN">'+esc(x.original)+' → '+esc(x.correction)+'</p><p>'+esc(x.explanation)+'</p><p class="muted small">'+esc(x.rule)+'</p></div></div>').join(''):'<p>No specific errors identified.</p>')+'<h3>Target-word model</h3><p class="example-zh" lang="zh-CN">'+esc(a.model)+' <button class="link" data-say="'+esc(a.model)+'">🔊</button></p><h3>Recommended practice</h3><p>'+esc(a.practice)+'</p><p class="muted small">Suggested review: '+(a.recommendation==='again'?'Practise again':'Understood')+'. Your own rating remains separate.</p></section>';
      }else if(typeof d.feedback==='string'&&d.feedback.trim()){
        out.innerHTML='<div style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(d.feedback)+'</div>';
      }else throw Error('No feedback received.');
    }catch(e){if(g===run&&$('#translation-feedback')===out)out.textContent=(e.message||'AI service unavailable.')+' You can still copy the evaluation prompt.';}
    finally{if(g===run&&$('#translation-ai')===btn)btn.disabled=false;}
  }
  async function rate(q,rating){
    if(busy||(!answer&&rating==='good'))return;busy=true;const g=run,anchor=$('#translation-error');
    document.querySelectorAll('[data-translation-rate]').forEach(b=>b.disabled=true);
    try{await saveSettings({translationProgress:{...progress(),[q.id]:nextTranslationProgress(q,bank(),progress(),rating,feedback,Date.now(),{answer,skipped:!answer,rewritten})}});if(g!==run||$('#translation-error')!==anchor)return;counts[rating]++;index++;answer='';revealed=false;render();}
    catch{if(g===run&&$('#translation-error')===anchor){anchor.textContent='Could not save. Try again.';document.querySelectorAll('[data-translation-rate]').forEach(b=>b.disabled=false);}}
    finally{if(g===run)busy=false;}
  }
  return {open};
}
