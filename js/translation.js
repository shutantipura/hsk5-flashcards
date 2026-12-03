// English -> Chinese production. Reference matching is not semantic grading.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { profileName } from './api.js';

export const normalizeChinese=s=>String(s||'').normalize('NFKC').replace(/[\p{P}\s]/gu,'');
export function translationBank(vocab,examples,level){
  const result=[],seen=new Set();
  for(const w of vocab){
    if(w.l!==level)continue;
    for(const e of examples.get(w.i)||[]){
      if(!e.en?.trim()||!e.zh?.trim()||!e.tokens?.includes(w.h)||e.maxLevel>level)continue;
      const prompt=e.en.trim(),key=prompt.toLowerCase().replace(/\s+/g,' ').replace(/[.!?]+$/,'');
      if(seen.has(key))continue;
      seen.add(key);
      result.push({id:level+':'+w.i+':'+e.zh,level,target:w.h,pinyin:w.p,meaning:(w.m||[]).join('; '),english:prompt,reference:e.zh});
    }
  }
  return result;
}
export function translationQueue(bank,progress={},size=10){
  // Revisit missed or self-rated uncertain prompts, then new prompts, then mastered ones.
  const rank=q=>{const p=progress[q.id];return !p?1:p.rating==='again'?0:2;};
  const order=[...bank].map(q=>({q,tie:Math.random()})).sort((a,b)=>rank(a.q)-rank(b.q)||a.tie-b.tie);
  const used=new Set(),out=[];
  for(const {q} of order)if(!used.has(q.target)){out.push(q);used.add(q.target);if(out.length>=size)return out;}
  for(const {q} of order)if(!out.includes(q)){out.push(q);if(out.length>=size)break;}
  return out;
}
export function referenceCheck(q,answer){
  return {exact:normalizeChinese(answer)===normalizeChinese(q.reference),containsTarget:normalizeChinese(answer).includes(q.target)};
}
export function aiPrompt(q,answer){
  return 'Act as a Mandarin Chinese tutor. Assess the learner translation for meaning, grammar, and naturalness separately (0–5 each). Accept correct alternatives, including synonyms; do not deduct for missing the hidden target word. Independently assess whether the target word is used appropriately, absent, or misused. Give a natural corrected Chinese sentence (preserve a valid alternative), a target-word model answer, and concise explanations in English. Do not invent errors. Input data: '+JSON.stringify({level:q.level,english:q.english,reference:q.reference,target:q.target,answer});
}
export function createTranslation({S,shell,saveSettings,esc}){
  const $=s=>document.querySelector(s);
  let level=5,queue=[],index=0,answer='',revealed=false,run=0,busy=false,code='',counts={again:0,good:0};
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
    wrap('<header class="hdr"><div><p class="read-eyebrow">ACTIVE RECALL</p><h1>Sentence translation</h1><p class="muted">Translate English into Chinese. Discover the target word only after you answer.</p></div></header>'+nav+'<section class="card"><label>HSK level<select id="translation-level">'+[1,2,3,4,5].map(l=>'<option value="'+l+'" '+(l===level?'selected':'')+'>HSK '+l+'</option>').join('')+'</select></label><p class="muted small">'+items.length+' level-checked example prompts · '+items.filter(q=>progress()[q.id]).length+' practised</p><button type="button" class="btn primary" id="translation-start" '+(!items.length?'disabled':'')+'>Start · 10 sentences</button></section><section class="card"><h3>How feedback works</h3><p>Compare with a model translation. AI feedback, when configured, evaluates meaning, grammar and naturalness and accepts valid alternatives. Target-word use is a separate observation.</p><p class="muted small">Your translation is sent to the AI provider only if you request AI feedback. Review ratings are separate from flashcard mastery.</p></section>');
    $('#translation-level').onchange=e=>{level=+e.target.value;menu();};
    $('#translation-start').onclick=()=>{queue=translationQueue(items,progress());index=0;counts={again:0,good:0};answer='';revealed=false;render();};
  }
  function render(){
    run++;busy=false;
    if(index>=queue.length){wrap('<header class="hdr"><h1>Translation complete</h1></header><section class="card"><div class="kv"><span>Ready to review again</span><b>'+counts.again+'</b></div><div class="kv"><span>Understood</span><b>'+counts.good+'</b></div></section><button class="btn primary" id="translation-menu">Another session</button>');$('#translation-menu').onclick=menu;return;}
    const q=queue[index],check=referenceCheck(q,answer);
    wrap('<button type="button" class="link" id="translation-back">‹ Translation menu</button><div class="flash-counter"><span>HSK '+q.level+' · English → Chinese</span><span>'+(index+1)+' / '+queue.length+'</span></div><div class="flash-track"><div style="width:'+((index+(revealed?1:0))/queue.length*100)+'%"></div></div><section class="card"><p class="read-eyebrow">TRANSLATE THIS SENTENCE</p><h2>'+esc(q.english)+'</h2>'+(revealed?'<h3>Your answer</h3><p lang="zh-CN" class="example-zh">'+esc(answer||'Not attempted')+'</p>':'<form id="translation-form"><label>Your Chinese translation<textarea id="translation-answer" rows="4" maxlength="500" lang="zh-CN" placeholder="请输入中文…" required></textarea></label><button class="btn primary">Check translation</button></form><button type="button" class="btn ghost" id="translation-skip">I don’t know · reveal</button>')+'</section>'+(revealed?'<section class="card"><h3>Model translation</h3><p class="example-zh" lang="zh-CN">'+esc(q.reference)+' <button class="link" data-say="'+esc(q.reference)+'" aria-label="Listen to model translation">🔊</button></p><h3>Hidden target word</h3><p><b lang="zh-CN">'+esc(q.target)+'</b> · '+esc(q.pinyin)+'</p><p>'+esc(q.meaning)+'</p><p class="muted small">'+(check.exact?'Exact reference match (ignoring punctuation and spaces).':answer?'Different from the reference. This may still be a correct translation.':'No answer submitted.')+' '+(check.containsTarget?'Target text appears in your answer; appropriate use requires contextual evaluation.':'Target word not detected; a synonym may be valid.')+'</p></section>'+(answer?'<section class="card"><h3>AI feedback</h3><p class="muted small">Optional online assessment. Requires a configured AI service and access code; your answer and exercise are sent to the provider.</p><details><summary>AI access code</summary><label>Access code<input id="translation-code" type="password" autocomplete="off" maxlength="256"></label></details><button type="button" class="btn primary" id="translation-ai">Analyse with AI</button><button type="button" class="btn" id="translation-copy">Copy evaluation prompt for ChatGPT</button><div id="translation-feedback" aria-live="polite"></div></section>':'')+'<section class="card"><h3>How did you do?</h3><div class="row2"><button class="btn bad" data-translation-rate="again">Practise again</button><button class="btn good" data-translation-rate="good">Understood</button></div><p id="translation-error" class="muted small" role="status"></p></section>':''));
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
    document.querySelectorAll('[data-translation-rate]').forEach(b=>b.onclick=()=>rate(q,b.dataset.translationRate));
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
      if(typeof d.feedback!=='string'||!d.feedback.trim())throw Error('No feedback received.');
      out.innerHTML='<div style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(d.feedback)+'</div>';
    }catch(e){if(g===run&&$('#translation-feedback')===out)out.textContent=(e.message||'AI service unavailable.')+' You can still copy the evaluation prompt.';}
    finally{if(g===run&&$('#translation-ai')===btn)btn.disabled=false;}
  }
  async function rate(q,rating){
    if(busy)return;busy=true;const g=run,anchor=$('#translation-error');
    document.querySelectorAll('[data-translation-rate]').forEach(b=>b.disabled=true);
    try{await saveSettings({translationProgress:{...progress(),[q.id]:{rating,updated_at:new Date().toISOString()}}});if(g!==run||$('#translation-error')!==anchor)return;counts[rating]++;index++;answer='';revealed=false;render();}
    catch{if(g===run&&$('#translation-error')===anchor){anchor.textContent='Could not save. Try again.';document.querySelectorAll('[data-translation-rate]').forEach(b=>b.disabled=false);}}
    finally{if(g===run)busy=false;}
  }
  return {open};
}
