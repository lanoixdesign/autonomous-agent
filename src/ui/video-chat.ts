/**
 * Chat page add-on for the optional video module (phase 1): install card, video drop, project card (transcript,
 * plan + "Valider", subtitle style + preview, export). Injected by renderPage (not part of the generated assets.json).
 * It uses the chat page's globals (api, cur, tok, CSRF, LANG, el, toast, pick, tasks, poll, addFiles, workBusy).
 * Kept as String.raw so the browser code reads as is (no ${...} and no backtick inside).
 */

const CSS = String.raw`#videodock{display:grid;gap:10px;padding:10px 16px;border-bottom:1px solid var(--line);background:var(--bg);max-height:58vh;overflow:auto;flex-shrink:0}
#videodock[hidden]{display:none}
#videodock .vcard{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;color:var(--text);font:14px/1.5 var(--font,system-ui)}
#videodock h3{margin:0 0 6px;font-size:16px;color:var(--strong)} #videodock h4{margin:10px 0 6px;font-size:14px;color:var(--strong)}
#videodock p{margin:4px 0} #videodock .vmuted{color:var(--muted);font-size:13px} #videodock .vnote{color:var(--soft)}
#videodock .verr{color:#C0564B} #videodock .vok{color:#4E8B5F;font-weight:600}
#videodock .vrow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}
#videodock .vbtn{background:var(--accent);color:var(--on-accent);border:0;border-radius:10px;padding:9px 14px;font:600 14px var(--font,system-ui);cursor:pointer}
#videodock .vbtn.ghost{background:transparent;color:var(--text);border:1px solid var(--line2)} #videodock .vbtn:disabled{opacity:.6;cursor:default}
#videodock .vlink{background:none;border:0;color:var(--accent-text);cursor:pointer;font:13px var(--font,system-ui);padding:0 4px}
#videodock .vbar{height:6px;border-radius:4px;background:var(--chip);overflow:hidden;margin:6px 0} #videodock .vbar>div{height:100%;background:var(--accent)}
#videodock .vjob{display:grid;gap:2px;margin:6px 0}
#videodock details summary{cursor:pointer;color:var(--soft)} #videodock .vquote{color:var(--soft);font-style:italic}
#videodock ol{margin:4px 0 4px 20px;padding:0} #videodock li{margin:2px 0}
#videodock .vchips{display:flex;flex-wrap:wrap;gap:6px}
#videodock .vchip{border:1px solid var(--line2);background:var(--chip);color:var(--text);border-radius:999px;padding:6px 12px;font:13px var(--font,system-ui);cursor:pointer}
#videodock .vchip.on{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}
#videodock .vprev,#videodock .vvideo{display:block;width:100%;max-width:560px;border-radius:10px;margin-top:8px;border:1px solid var(--line)}
#videodock .vwhat ul{margin:6px 0 0 18px;padding:0;color:var(--soft);font-size:13px}`;

const JS = String.raw`(()=>{
"use strict";
const VT={
fr:{
 "inst.title":"Monter ta vidéo, c'est possible 🎬",
 "inst.p1":"Pour ça, j'ai besoin d'un petit module qui reste sur ton ordinateur. Il sert à couper la vidéo et à écrire ce qui est dit.",
 "inst.p2":"Il pèse environ {mb} Mo. Tu ne le télécharges qu'une fois, et tu peux le supprimer quand tu veux. Ta vidéo ne quitte pas ton ordinateur.",
 "inst.waiting":"Ta vidéo « {name} » attend : je la prends dès que le module est prêt.",
 "inst.go":"Télécharger le module (≈ {mb} Mo)","inst.later":"Plus tard","inst.what":"Voir ce qui est téléchargé",
 "inst.fonts":"Polices pour les sous-titres (Noto Sans, Anton) — OFL","inst.model":"Modèle de voix « base » (Whisper) — MIT",
 "inst.progress":"Je télécharge le module… {pc} % ({got} Mo sur {mb} Mo). Tu peux continuer à discuter.","inst.stop":"Arrêter",
 "inst.done":"C'est prêt ✓ Je peux maintenant écouter ta vidéo et te proposer un montage.",
 "inst.err.cancelled":"Le téléchargement a été arrêté. Je peux reprendre là où il s'est arrêté.","inst.resume":"Reprendre le téléchargement",
 "inst.err.disk_full":"Il n'y a pas assez de place sur ton disque pour le module.",
 "inst.err.checksum_mismatch":"Le fichier téléchargé ne correspond pas à ce qui était attendu, je l'ai supprimé par sécurité. Réessaie.",
 "inst.err.macos_too_old":"Ce module ne peut pas tourner sur cet ordinateur : il faut macOS 13.3 ou plus récent.",
 "inst.err.platform":"Ce module ne peut pas tourner sur cet ordinateur (il faut un Mac récent ou Windows 64 bits).",
 "inst.err.pending_release":"Le module n'est pas encore disponible pour ce Mac. Il arrive bientôt.",
 "inst.err.other":"Le téléchargement n'a pas marché. Réessaie dans un moment.","inst.retry":"Réessayer",
 "up.sending":"J'envoie ta vidéo… {pc} %","up.tooBig":"Cette vidéo est trop lourde : 4 Go au maximum.","up.fail":"L'envoi de la vidéo n'a pas marché : {msg}",
 "msg.dropped":"🎬 J'ai déposé la vidéo « {name} » ({dur}, projet {id}). Écoute-la et propose-moi un plan de montage.",
 "job.probe":"Je regarde ta vidéo…","job.transcribe":"J'écoute ta vidéo… {pc} %","job.preview":"Je prépare l'aperçu…","job.render":"Je fabrique ta vidéo… {pc} %",
 "job.error":"Ça n'a pas marché : {msg}","job.cancel":"Arrêter",
 "tr.title":"Ce qui est dit","tr.none":"Pas encore écoutée.","tr.words":"{n} mots",
 "plan.title":"Plan de montage","plan.dur":"Durée : {a} → {b}","plan.go":"Valider et lancer le rendu","plan.note":"Rien n'est fabriqué avant ton clic.",
 "plan.ok":"Validé ✓","plan.changed":"Le plan a changé : regarde-le à nouveau puis valide.",
 "st.title":"Style des sous-titres","st.hint":"Tu peux aussi me dire : « plus gros », « en jaune », « plus haut »…",
 "st.classique":"Classique","st.tiktok":"TikTok surligné","st.bandeau":"Bandeau","st.minimal":"Minimal",
 "out.title":"Ta vidéo est prête ✓","out.video":"Télécharger la vidéo","out.srt":"Télécharger les sous-titres (.srt)","out.where":"Enregistrée dans Montage/{id}/{file}",
 "noaudio":"Cette vidéo n'a pas de son : je ne peux pas l'écouter.","unit.mb":"{n} Mo"
},
en:{
 "inst.title":"Editing your video is possible 🎬",
 "inst.p1":"For that I need a small module that stays on your computer. It cuts the video and writes down what is said.",
 "inst.p2":"It is about {mb} MB. You download it once, and you can remove it anytime. Your video never leaves your computer.",
 "inst.waiting":"Your video \"{name}\" is waiting: I'll take it as soon as the module is ready.",
 "inst.go":"Download the module (≈ {mb} MB)","inst.later":"Later","inst.what":"See what is downloaded",
 "inst.fonts":"Subtitle fonts (Noto Sans, Anton) — OFL","inst.model":"\"base\" voice model (Whisper) — MIT",
 "inst.progress":"Downloading the module… {pc}% ({got} MB of {mb} MB). You can keep chatting.","inst.stop":"Stop",
 "inst.done":"Ready ✓ I can now listen to your video and suggest an edit.",
 "inst.err.cancelled":"The download was stopped. I can resume where it stopped.","inst.resume":"Resume the download",
 "inst.err.disk_full":"There is not enough space on your disk for the module.",
 "inst.err.checksum_mismatch":"The downloaded file was not the expected one, so I removed it. Try again.",
 "inst.err.macos_too_old":"This module cannot run on this computer: it needs macOS 13.3 or later.",
 "inst.err.platform":"This module cannot run on this computer (it needs a recent Mac or 64-bit Windows).",
 "inst.err.pending_release":"The module is not available for this Mac yet. It is coming soon.",
 "inst.err.other":"The download did not work. Try again in a moment.","inst.retry":"Try again",
 "up.sending":"Sending your video… {pc}%","up.tooBig":"This video is too big: 4 GB at most.","up.fail":"The video could not be sent: {msg}",
 "msg.dropped":"🎬 I dropped the video \"{name}\" ({dur}, project {id}). Listen to it and suggest an edit plan.",
 "job.probe":"Looking at your video…","job.transcribe":"Listening to your video… {pc}%","job.preview":"Preparing the preview…","job.render":"Making your video… {pc}%",
 "job.error":"That did not work: {msg}","job.cancel":"Stop",
 "tr.title":"What is said","tr.none":"Not listened to yet.","tr.words":"{n} words",
 "plan.title":"Edit plan","plan.dur":"Length: {a} → {b}","plan.go":"Validate and render","plan.note":"Nothing is made before you click.",
 "plan.ok":"Validated ✓","plan.changed":"The plan changed: look at it again, then validate.",
 "st.title":"Subtitle style","st.hint":"You can also tell me: \"bigger\", \"in yellow\", \"higher\"…",
 "st.classique":"Classic","st.tiktok":"TikTok highlight","st.bandeau":"Banner","st.minimal":"Minimal",
 "out.title":"Your video is ready ✓","out.video":"Download the video","out.srt":"Download the subtitles (.srt)","out.where":"Saved in Montage/{id}/{file}",
 "noaudio":"This video has no sound: I cannot listen to it.","unit.mb":"{n} MB"
}};
const L=()=> (typeof LANG!=="undefined" && LANG==="fr") ? "fr" : "en";
const vt=(k,v)=>{ let s=VT[L()][k]||VT.en[k]||k; for(const a in (v||{})) s=s.split("{"+a+"}").join(String(v[a])); return s; };
const VEXT=/\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const MAX=4*1024*1024*1024;
const mb=n=>Math.round((n||0)/1048576);
const mmss=t=>{ const s=Math.max(0,Math.round(t||0)); return Math.floor(s/60)+":"+String(s%60).padStart(2,"0"); };
let mod=null, projs=[], waiting=null, upl=null, upErr="", justInstalled=false, dismissed={}, lastSig="", blobs={};
const dock=document.createElement("div"); dock.id="videodock"; dock.hidden=true;
const anchor=document.getElementById("bricksdock")||document.getElementById("composer"); anchor.parentNode.insertBefore(dock, anchor);
function auth(){ const h={}; if(tok.value) h.Authorization="Bearer "+tok.value; return h; }
async function csrf(){ if(!CSRF){ const r=await fetch("/conv/csrf",{headers:auth()}); CSRF=((await r.json().catch(()=>({}))).csrf)||""; } return CSRF; }
function btn(cls,text,fn){ const b=el("button",cls,text); b.type="button"; b.onclick=fn; return b; }
function bar(pc){ const o=el("div","vbar"); const i=el("div"); i.style.width=Math.max(2,Math.min(100,pc||0))+"%"; o.append(i); return o; }
async function blobUrl(id,p){ const k=id+"|"+p; if(blobs[k]) return blobs[k]; const r=await fetch("/video/projects/"+encodeURIComponent(id)+"/file?path="+encodeURIComponent(p),{headers:auth()}); if(!r.ok) throw new Error("HTTP "+r.status); blobs[k]=URL.createObjectURL(await r.blob()); return blobs[k]; }
async function download(id,p){ try{ const u=await blobUrl(id,p); const a=document.createElement("a"); a.href=u; a.download=p.split("/").pop(); document.body.append(a); a.click(); a.remove(); }catch(e){ toast(vt("job.error",{msg:e.message})); } }
async function refresh(){
  try{
    mod=await api("GET","/app/video"+(cur?"?task="+encodeURIComponent(cur):""));
    if(mod.state==="installing") justInstalled=true;
    if(mod.state==="ready" && waiting && !upl){ const f=waiting; waiting=null; upload(f); }
    projs=cur ? (await api("GET","/video/projects?task="+encodeURIComponent(cur))).projects : [];
  }catch(e){}
  render();
}
function installCard(){
  const c=el("section","vcard"); const st=mod.state;
  c.append(el("h3",null,vt("inst.title")));
  if(st==="installing"){
    const pc=Math.round(100*(mod.received||0)/Math.max(1,mod.total||1));
    c.append(el("p",null,vt("inst.progress",{pc, got:mb(mod.received), mb:mb(mod.total)})), bar(pc));
    const row=el("div","vrow"); row.append(btn("vbtn ghost",vt("inst.stop"),async()=>{ await api("POST","/app/video/cancel",{}); refresh(); })); c.append(row); return c;
  }
  if(st==="unsupported"){ c.append(el("p",null,vt("inst.err."+(mod.reason||"platform")))); const row=el("div","vrow"); row.append(btn("vbtn ghost",vt("inst.later"),dismiss)); c.append(row); return c; }
  c.append(el("p",null,vt("inst.p1")), el("p",null,vt("inst.p2",{mb:mb(mod.download_bytes)})));
  if(waiting) c.append(el("p","vnote",vt("inst.waiting",{name:waiting.name})));
  if(st==="error"){ const k="inst.err."+(mod.code||"other"); c.append(el("p","verr",VT[L()][k]?vt(k):vt("inst.err.other"))); }
  const row=el("div","vrow");
  const go=btn("vbtn",st==="error" && mod.code==="cancelled" ? vt("inst.resume") : st==="error" ? vt("inst.retry") : vt("inst.go",{mb:mb(mod.download_bytes)}),async()=>{ go.disabled=true; try{ await api("POST","/app/video/install",{}); }catch(e){ toast(vt("job.error",{msg:e.message})); } refresh(); });
  go.id="vinstall"; row.append(go, btn("vbtn ghost",vt("inst.later"),dismiss)); c.append(row);
  const d=el("details","vwhat"); d.append(el("summary",null,vt("inst.what"))); const ul=el("ul");
  (mod.components||[]).forEach(x=>ul.append(el("li",null,x.id+" — "+x.license+(x.size?" · "+vt("unit.mb",{n:mb(x.size)}):""))));
  ul.append(el("li",null,vt("inst.fonts")), el("li",null,vt("inst.model"))); d.append(ul); c.append(d);
  return c;
}
async function dismiss(){ dismissed[cur||""]=true; waiting=null; try{ await api("POST","/app/video/dismiss",{task:cur}); }catch(e){} render(true); }
function jobLine(p){
  const j=p.job; if(!j) return null;
  if(j.state==="running") { const w=el("div","vjob"); w.append(el("span",null,vt("job."+j.kind,{pc:j.percent||0}))); if(j.kind!=="probe"&&j.kind!=="preview") w.append(bar(j.percent)); w.append(btn("vlink",vt("job.cancel"),async()=>{ await api("POST","/video/projects/"+p.id+"/cancel",{}); refresh(); })); return w; }
  if(j.state==="error") return el("p","verr",vt("job.error",{msg:j.message||""}));
  return null;
}
function projectCard(p){
  const c=el("section","vcard"); c.dataset.project=p.id;
  const h=el("h3",null,"🎬 "+p.name+(p.probe?" · "+mmss(p.probe.duration):"")); c.append(h);
  if(p.probe && !p.probe.has_audio) c.append(el("p","verr",vt("noaudio")));
  const jl=jobLine(p); if(jl) c.append(jl);
  if(p.transcript){ const d=el("details","vtr"); d.open=!p.plan; d.append(el("summary",null,vt("tr.title")+" · "+vt("tr.words",{n:p.transcript.words})));
    d.append(el("p","vquote","« "+p.transcript.excerpt+(p.transcript.more?" …":"")+" »")); c.append(d); }
  if(p.plan){
    const s=el("div","vplan"); s.append(el("h4",null,vt("plan.title")+(p.plan.title&&!/^(plan de montage|edit plan)\b/i.test(p.plan.title)?" — "+p.plan.title:"")));
    const ol=el("ol"); p.plan.segments.forEach(x=>ol.append(el("li",null,mmss(x.start)+" → "+mmss(x.end)+(x.label?" · "+x.label:"")))); s.append(ol);
    s.append(el("p","vmuted",vt("plan.dur",{a:mmss(p.probe?p.probe.duration:0),b:mmss(p.plan.kept_seconds)})));
    const rendering=p.job && p.job.kind==="render" && p.job.state==="running";
    if(p.plan.validated) s.append(el("p","vok",vt("plan.ok")));
    else if(!rendering){ const row=el("div","vrow"); const v=btn("vbtn",vt("plan.go"),async()=>{ v.disabled=true; try{ await api("POST","/video/projects/"+p.id+"/validate",{sha:p.plan.sha}); }catch(e){ toast(e.body&&e.body.code==="plan_changed"?vt("plan.changed"):vt("job.error",{msg:e.message})); } refresh(); });
      v.id="vvalidate"; row.append(v, el("span","vmuted",vt("plan.note"))); s.append(row); }
    c.append(s);
  }
  if(p.transcript || p.plan){
    const s=el("div","vstyle"); s.append(el("h4",null,vt("st.title")));
    const row=el("div","vchips");
    ["classique","tiktok","bandeau","minimal"].forEach(k=>{ const b=btn("vchip"+(p.style.preset===k?" on":""),vt("st."+k),async()=>{ row.querySelectorAll("button").forEach(x=>x.disabled=true); try{ await api("POST","/video/projects/"+p.id+"/style",{preset:k}); }catch(e){ toast(vt("job.error",{msg:e.message})); } refresh(); }); b.dataset.preset=k; row.append(b); });
    s.append(row);
    if(p.preview){ const img=el("img","vprev"); img.alt=vt("st.title"); blobUrl(p.id,p.preview.file).then(u=>img.src=u).catch(()=>{}); s.append(img); }
    s.append(el("p","vmuted",vt("st.hint"))); c.append(s);
  }
  const o=p.outputs && p.outputs[p.outputs.length-1];
  if(o){ const s=el("div","vout"); s.append(el("h4",null,vt("out.title")));
    const v=document.createElement("video"); v.controls=true; v.preload="metadata"; v.className="vvideo"; blobUrl(p.id,o.file).then(u=>v.src=u).catch(()=>{}); s.append(v);
    const row=el("div","vrow"); row.append(btn("vbtn",vt("out.video"),()=>download(p.id,o.file))); if(o.srt) row.append(btn("vbtn ghost",vt("out.srt"),()=>download(p.id,o.srt))); s.append(row);
    s.append(el("p","vmuted",vt("out.where",{id:p.id,file:o.file}))); c.append(s); }
  return c;
}
function render(force){
  if(!mod){ dock.hidden=true; return; }
  const showInstall = mod.state!=="ready" && !dismissed[cur||""] && (mod.offered || waiting || mod.state==="installing" || (mod.state==="error"&&mod.code));
  const sig=JSON.stringify([showInstall, mod.state, mod.received, mod.code, !!waiting, upl, upErr, justInstalled&&mod.state==="ready", projs, cur]);
  if(sig===lastSig && !force) return; lastSig=sig;
  const open=[...dock.querySelectorAll("details[open]")].map(d=>d.className);
  dock.replaceChildren();
  if(showInstall) dock.append(installCard());
  if(justInstalled && mod.state==="ready"){ const c=el("section","vcard"); c.append(el("p","vok",vt("inst.done"))); dock.append(c); setTimeout(()=>{ justInstalled=false; render(true); }, 8000); }
  if(upl){ const c=el("section","vcard"); c.append(el("h3",null,"🎬 "+upl.name), el("p",null,vt("up.sending",{pc:upl.pct})), bar(upl.pct)); dock.append(c); }
  if(upErr){ const c=el("section","vcard"); c.append(el("p","verr",upErr)); dock.append(c); }
  if(projs.length) dock.append(projectCard(projs[0]));
  dock.querySelectorAll("details").forEach(d=>{ if(open.includes(d.className)) d.open=true; });
  dock.hidden=!dock.children.length;
}
function upload(file){
  upErr=""; upl={name:file.name,pct:0}; render(true);
  csrf().then(token=>{
    const x=new XMLHttpRequest();
    x.open("POST","/video/upload?name="+encodeURIComponent(file.name)+"&task="+encodeURIComponent(cur||"")+"&agent="+encodeURIComponent((typeof curAgent!=="undefined"&&curAgent)||""));
    x.setRequestHeader("Content-Type","application/octet-stream"); x.setRequestHeader("X-CSRF-Token",token); const a=auth(); if(a.Authorization) x.setRequestHeader("Authorization",a.Authorization);
    x.upload.onprogress=e=>{ if(e.lengthComputable){ upl.pct=Math.round(100*e.loaded/e.total); render(); } };
    x.onerror=()=>{ upl=null; upErr=vt("up.fail",{msg:"réseau"}); render(true); };
    x.onload=async()=>{ let j={}; try{ j=JSON.parse(x.responseText||"{}"); }catch(e){}
      upl=null;
      if(x.status===403 && j.code==="csrf"){ CSRF=null; upload(file); return; }
      if(x.status!==201){ upErr=vt("up.fail",{msg:j.error||("HTTP "+x.status)}); render(true); return; }
      const v=j.view||{}; const text=vt("msg.dropped",{name:file.name,dur:mmss(v.probe?v.probe.duration:0),id:j.project});
      try{
        if(!cur){ const r=await api("POST","/tasks",{task:text,lang:LANG,agent_id:(typeof curAgent!=="undefined"?curAgent:null)}); tasks.push(r); pick(r.id); await api("POST","/video/projects/"+j.project+"/claim",{task:r.id}); }
        else if(typeof workBusy==="function" && workBusy()){ $("input").value=text; }
        else await api("POST","/tasks/"+cur+"/messages",{text,lang:LANG});
        if(typeof poll==="function") poll();
      }catch(e){ upErr=vt("up.fail",{msg:e.message}); }
      refresh();
    };
    x.send(file);
  });
}
function takeVideos(list){
  const files=[...list]; const vids=files.filter(f=>VEXT.test(f.name)); const rest=files.filter(f=>!VEXT.test(f.name));
  if(!vids.length) return false;
  const f=vids[0];
  if(f.size>MAX){ upErr=vt("up.tooBig"); render(true); }
  else if(!mod || mod.state!=="ready"){ waiting=f; dismissed[cur||""]=false; render(true); refresh(); }
  else upload(f);
  if(rest.length && typeof addFiles==="function") addFiles(rest);
  return true;
}
const mainEl=document.querySelector("main");
mainEl.addEventListener("drop",e=>{ const dt=e.dataTransfer; if(!dt||!dt.files.length) return; if([...dt.files].some(f=>VEXT.test(f.name))){ e.preventDefault(); e.stopImmediatePropagation(); try{ depthDrag=0; }catch(_){} mainEl.classList.remove("dragging"); takeVideos(dt.files); } }, true);
const fi=document.getElementById("files");
if(fi) fi.addEventListener("change",e=>{ if([...(fi.files||[])].some(f=>VEXT.test(f.name))){ e.stopImmediatePropagation(); takeVideos(fi.files); fi.value=""; } }, true);
window.addEventListener("hashchange",()=>setTimeout(refresh,50));
let lastCur=cur; setInterval(()=>{ if(cur!==lastCur){ lastCur=cur; refresh(); } }, 500);
setInterval(()=>{ if(!document.hidden) refresh(); }, 2000);
refresh();
})();`;

export function videoChatSnippet(): string {
  return '<style>' + CSS + '</style>\n<script>' + JS + '</' + 'script>';
}

/** For the check script. */
export const VIDEO_CHAT_JS = JS;
