/**
 * Settings → WhatsApp: a standalone page served at /whatsapp.
 *
 * Why a separate module: the other pages live in the precompiled src/ui/assets.json (≈460 KB, generated). Editing
 * that blob by hand is risky and hard to review, so this page is plain TypeScript with its own FR/EN strings. It
 * reuses the shared theme (THEME_HEAD + CALM_CSS) so it looks like the rest of the app, and the Settings page gets a
 * small card linking here (injected by renderPage, see render.ts).
 *
 * Everything here is clicked by the person. The page never sends a WhatsApp message: buttons open WhatsApp with
 * the text in the compose box, and the person presses Send (or schedules it in WhatsApp on their phone).
 */
import { whatsappLinks } from '../whatsapp-cli.js';

type Lang = 'fr' | 'en';

export const WA_STRINGS: Record<Lang, Record<string, string>> = {
  fr: {
    title: 'WhatsApp',
    back: '← Réglages',
    intro: "Je te fais un récap de tes groupes et je te propose des réponses. C'est toujours toi qui choisis et qui envoies.",
    never: "L'assistant n'envoie jamais de message WhatsApp. Il lit seulement les discussions que tu autorises ici.",
    cli: 'Programme agent-whatsapp',
    cliFound: 'Trouvé : {path}',
    cliPath: 'Chemin de agent-whatsapp (laisser vide pour le chercher tout seul)',
    save: 'Enregistrer',
    account: 'Compte',
    noAccount: "Aucun compte WhatsApp n'est relié. Dans un terminal, tape « agent-whatsapp add personal/whatsapp », puis recharge cette page.",
    chats: 'Discussions visibles par l’assistant',
    chooseHelp: "Coche les groupes et discussions que l'assistant peut lire, puis clique sur « Autoriser ». Les autres restent cachés.",
    allowBtn: 'Autoriser',
    allowedHelp: "L'assistant voit seulement ces discussions.",
    remove: 'Retirer',
    change: "Choisir d'autres discussions",
    changeConfirm: "La liste des autorisées ET des cachées va être vidée, puis WhatsApp est relu en entier (une copie locale de tes discussions est refaite, même si tu annules ensuite). Tant que tu n'as pas cliqué sur « Autoriser », l'assistant ne peut rien lire. Continuer ?",
    group: 'groupe',
    direct: 'privé',
    other: 'autre',
    hidden: 'numéro masqué',
    secGroups: 'Groupes',
    secDirect: 'Messages privés',
    secOther: 'Autres',
    selectAll: 'Tout sélectionner',
    deselectAll: 'Tout désélectionner',
    none: 'Aucune discussion trouvée. Ouvre WhatsApp sur ce Mac pour qu’il se synchronise, puis recharge.',
    replies: 'Réponses proposées',
    repliesHelp: "Demande à l'assistant « fais-moi le récap WhatsApp ». Ses propositions arrivent ici : tu peux les modifier avant de les utiliser.",
    noReplies: "Pas encore de propositions. Demande un récap à l'assistant.",
    draft: 'Déposer en brouillon',
    draftHelp: "WhatsApp s'ouvre un instant au premier plan, avec le texte dans la discussion. Rien n'est envoyé : c'est toi qui appuies sur Envoyer.",
    pick: 'Ouvrir et choisir le groupe',
    pickHelp: "WhatsApp ne permet pas de viser un groupe par lien : il s'ouvre avec le texte prêt, tu choisis le groupe puis tu appuies sur Envoyer.",
    copy: 'Copier',
    copied: 'Copié',
    copyFailed: 'Copie impossible : sélectionne le texte à la main',
    opened: 'WhatsApp est ouvert. À toi de relire et d’envoyer.',
    schedule:
      "Programmer un message : WhatsApp le permet sur téléphone (appui long sur le bouton Envoyer, depuis le 25/11/2026). " +
      "Il n'existe ni lien ni API pour ça, donc c'est toi qui le programmes dans WhatsApp.",
    error: 'Erreur : {msg}',
    loading: 'Chargement…',
    localOnly: 'Cette page ne marche que sur l’ordinateur où tourne l’application.',
  },
  en: {
    title: 'WhatsApp',
    back: '← Settings',
    intro: 'I recap your groups and suggest replies. You always choose and send.',
    never: 'The assistant never sends a WhatsApp message. It only reads the chats you allow here.',
    cli: 'agent-whatsapp program',
    cliFound: 'Found: {path}',
    cliPath: 'Path to agent-whatsapp (leave empty to look it up)',
    save: 'Save',
    account: 'Account',
    noAccount: 'No WhatsApp account is linked. In a terminal, run "agent-whatsapp add personal/whatsapp", then reload this page.',
    chats: 'Chats the assistant can see',
    chooseHelp: 'Tick the groups and chats the assistant may read, then click "Allow". The others stay hidden.',
    allowBtn: 'Allow',
    allowedHelp: 'The assistant only sees these chats.',
    remove: 'Remove',
    change: 'Choose other chats',
    changeConfirm: 'Both the allowed AND the hidden lists will be emptied, then WhatsApp is read again in full (a local copy of your chats is rebuilt, even if you cancel afterwards). Until you click "Allow", the assistant cannot read anything. Continue?',
    group: 'group',
    direct: 'private',
    other: 'other',
    hidden: 'hidden number',
    secGroups: 'Groups',
    secDirect: 'Private chats',
    secOther: 'Other',
    selectAll: 'Select all',
    deselectAll: 'Deselect all',
    none: 'No chat found. Open WhatsApp on this Mac so it syncs, then reload.',
    replies: 'Suggested replies',
    repliesHelp: 'Ask the assistant "give me my WhatsApp recap". Its suggestions show up here; edit them before using them.',
    noReplies: 'No suggestions yet. Ask the assistant for a recap.',
    draft: 'Save as draft',
    draftHelp: 'WhatsApp comes to the front for a moment, with the text in the chat. Nothing is sent: you press Send.',
    pick: 'Open and pick the group',
    pickHelp: 'WhatsApp links cannot target a group: it opens with the text ready, you pick the group and press Send.',
    copy: 'Copy',
    copied: 'Copied',
    copyFailed: 'Copy failed: select the text by hand',
    opened: 'WhatsApp is open. Read it over and send it yourself.',
    schedule:
      'Scheduling a message: WhatsApp allows it on phones (long-press the Send button, since 25 Nov 2026). ' +
      'There is no link or API for it, so you schedule it in WhatsApp yourself.',
    error: 'Error: {msg}',
    loading: 'Loading…',
    localOnly: 'This page only works on the computer running the app.',
  },
};

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Small card injected in the Settings page, before the Telegram section. */
export function whatsappSettingsCard(lang: Lang): string {
  const s = WA_STRINGS[lang];
  return (
    `<section id="whatsapp" class="card"><h2>WhatsApp</h2>` +
    `<p class="muted">${esc(s.intro)}</p>` +
    `<div class="row"><a class="btn blue" href="/whatsapp?lang=${lang}" data-wa-link="1">${esc(lang === 'fr' ? 'Ouvrir les réglages WhatsApp' : 'Open WhatsApp settings')}</a></div>` +
    `</section>\n `
  );
}

const PAGE_CSS = `
[hidden]{display:none!important}
.wa{max-width:860px;margin:0 auto;padding:18px}
.wa .chat{display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid rgba(127,127,127,.15)}
.wa .chat .nm{flex:1;overflow-wrap:anywhere}
.wa .tag{font-size:12px;opacity:.7;border:1px solid rgba(127,127,127,.4);border-radius:10px;padding:0 7px}
.wa textarea{width:100%;min-height:70px;box-sizing:border-box;font:inherit;padding:8px}
.wa .sugg{margin:12px 0;padding-top:8px;border-top:1px solid rgba(127,127,127,.2)}
.wa .rep{margin:8px 0}
.wa .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.wa .msg{min-height:1.2em}
.wa .sec{margin-top:14px}
.wa .sechead{display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(127,127,127,.35)}
.wa .sechead h3{margin:0}
.wa .secbtn{font-size:13px;padding:3px 10px}
.wa .count{font-size:12px;opacity:.7;margin-left:6px}
.wa a.btn{display:inline-block;text-decoration:none;padding:8px 14px;border-radius:8px}
`;

/** Page script. Uses textContent for every value that comes from WhatsApp (names, replies). */
function pageScript(lang: Lang): string {
  const S = JSON.stringify(WA_STRINGS[lang]).replace(/<\//g, '<\\/');
  return `
const S = ${S};
const whatsappLinks = ${whatsappLinks.toString()};
let CSRF = "";
let ACCOUNT = "";
const $ = (id) => document.getElementById(id);
function tr(k, v){ let s = S[k] || k; for (const [a,b] of Object.entries(v||{})) s = s.split("{"+a+"}").join(String(b)); return s; }
function hdr(){ const h = {"Content-Type":"application/json","X-CSRF-Token":CSRF}; try{ const k = sessionStorage.getItem("harnessToken"); if(k) h.Authorization = "Bearer " + k; }catch(e){} return h; }
async function api(method, url, body){
  const r = await fetch(url, {method, headers: hdr(), body: body ? JSON.stringify(body) : undefined});
  let j = {}; try { j = await r.json(); } catch(e) {}
  if (!r.ok) { const m = j["${lang}"] || j.error || ("HTTP " + r.status); throw new Error(m); }
  return j;
}
function el(tag, attrs, text){ const e = document.createElement(tag); for (const [k,v] of Object.entries(attrs||{})) { if (k === "class") e.className = v; else e.setAttribute(k, v); } if (text !== undefined) e.textContent = text; return e; }
function say(id, text){ $(id).textContent = text || ""; }
function kindLabel(k){ return k === "group" ? S.group : (k === "direct" ? S.direct : S.other); }

async function loadStatus(){
  say("climsg", S.loading);
  const st = await api("GET", "/whatsapp/status");
  $("clipath").value = st.cli_setting || "";
  if (!st.cli || !st.cli.path) { say("climsg", st.message || ""); $("chatsbox").hidden = true; $("repbox").hidden = true; return false; }
  say("climsg", tr("cliFound", {path: st.cli.path}));
  const sel = $("acct"); sel.textContent = "";
  for (const a of st.accounts || []) sel.appendChild(el("option", {value: a.account}, a.account));
  if (!(st.accounts || []).length) { say("chatsmsg", S.noAccount); $("chatsbox").hidden = false; $("repbox").hidden = true; return false; }
  ACCOUNT = sel.value;
  $("chatsbox").hidden = false; $("repbox").hidden = false;
  return true;
}

function sectionOf(kind){ return kind === "group" ? "group" : ((kind === "direct" || kind === "hidden-number") ? "direct" : "other"); }
function setBoxes(scope, on){
  // Only ticks or unticks boxes. Nothing is allowed until the person clicks "Autoriser".
  Array.from(scope.querySelectorAll("input[type=checkbox]")).forEach((cb) => { cb.checked = on; });
}
function selectButtons(scope){
  const row = el("span", {class: "row"});
  const a = el("button", {type: "button", class: "secbtn"}, S.selectAll); a.onclick = () => setBoxes(scope(), true);
  const d = el("button", {type: "button", class: "secbtn"}, S.deselectAll); d.onclick = () => setBoxes(scope(), false);
  row.appendChild(a); row.appendChild(d);
  return row;
}
function drawChats(j){
  const list = $("chatlist"); list.textContent = "";
  const allowed = j.allowed;
  $("allowbtn").hidden = allowed; $("changebtn").hidden = !allowed;
  say("chatshelp", allowed ? S.allowedHelp : S.chooseHelp);
  if (!(j.chats || []).length) { say("chatsmsg", S.none); return; }
  say("chatsmsg", "");
  const groups = {group: [], direct: [], other: []};
  for (const c of j.chats) groups[sectionOf(c.kind)].push(c);
  const present = ["group", "direct", "other"].filter((k) => groups[k].length);
  if (!allowed && j.chats.length > 1) {
    const top = el("div", {class: "row", id: "allbtns"});
    top.appendChild(selectButtons(() => list));
    list.appendChild(top);
  }
  const titles = {group: S.secGroups, direct: S.secDirect, other: S.secOther};
  for (const k of present) {
    const sec = el("div", {class: "sec", "data-section": k});
    const head = el("div", {class: "sechead"});
    const h = el("h3", {}, titles[k]);
    h.appendChild(el("span", {class: "count"}, "(" + groups[k].length + ")"));
    head.appendChild(h);
    if (!allowed) head.appendChild(selectButtons(() => sec));
    sec.appendChild(head);
    for (const c of groups[k]) {
      const row = el("div", {class: "chat"});
      if (!allowed) { const cb = el("input", {type: "checkbox", "data-id": c.id}); if ((j.previously || []).includes(c.id)) cb.checked = true; row.appendChild(cb); }
      row.appendChild(el("span", {class: "nm"}, c.name));
      if (k === "other" || (k === "direct" && c.kind !== "direct")) row.appendChild(el("span", {class: "tag"}, c.kind === "hidden-number" ? S.hidden : kindLabel(c.kind)));
      if (allowed) { const b = el("button", {class: "grey"}, S.remove); b.onclick = () => removeChat(c.id); row.appendChild(b); }
      sec.appendChild(row);
    }
    list.appendChild(sec);
  }
}

async function loadChats(){
  if (!ACCOUNT) return;
  say("chatsmsg", S.loading);
  try { drawChats(await api("GET", "/whatsapp/chats?account=" + encodeURIComponent(ACCOUNT))); }
  catch(e){ say("chatsmsg", tr("error", {msg: e.message})); }
}
async function allowChecked(){
  const ids = Array.from(document.querySelectorAll("#chatlist input[type=checkbox]:checked")).map((x) => x.getAttribute("data-id"));
  if (!ids.length) return;
  say("chatsmsg", S.loading);
  try { await api("POST", "/whatsapp/allow", {account: ACCOUNT, chats: ids}); await loadChats(); await loadReplies(); }
  catch(e){ say("chatsmsg", tr("error", {msg: e.message})); }
}
async function removeChat(id){
  say("chatsmsg", S.loading);
  try { await api("POST", "/whatsapp/deny", {account: ACCOUNT, chat: id}); await loadChats(); await loadReplies(); }
  catch(e){ say("chatsmsg", tr("error", {msg: e.message})); }
}
async function changeChats(){
  if (!confirm(S.changeConfirm)) return;
  say("chatsmsg", S.loading);
  try { drawChats(await api("POST", "/whatsapp/reset", {account: ACCOUNT})); }
  catch(e){ say("chatsmsg", tr("error", {msg: e.message})); }
}

async function copyText(t, btn){
  let ok = false;
  try { await navigator.clipboard.writeText(t); ok = true; }
  catch(e){ const ta = el("textarea"); ta.value = t; document.body.appendChild(ta); ta.select(); try { ok = document.execCommand("copy"); } catch(_){} ta.remove(); }
  const old = btn.textContent; btn.textContent = ok ? S.copied : S.copyFailed; setTimeout(() => { btn.textContent = old; }, 1500);
}
async function openLink(chat, text, msgEl){
  msgEl.textContent = S.loading;
  // The server checks the chat is allowed, takes its number from agent-whatsapp and builds the link.
  try { await api("POST", "/whatsapp/open", {account: ACCOUNT, chat: chat, text: text}); msgEl.textContent = S.opened; }
  catch(e){ msgEl.textContent = tr("error", {msg: e.message}); }
}

async function loadReplies(){
  if (!ACCOUNT) return;
  const box = $("replist"); box.textContent = "";
  say("repmsg", S.loading);
  let j;
  try { j = await api("GET", "/whatsapp/replies?account=" + encodeURIComponent(ACCOUNT)); }
  catch(e){ say("repmsg", tr("error", {msg: e.message})); return; }
  if (!(j.items || []).length) { say("repmsg", S.noReplies); return; }
  say("repmsg", j.created_at ? j.created_at : "");
  for (const it of j.items) {
    const card = el("div", {class: "sugg"});
    const h = el("h3"); h.appendChild(el("span", {}, it.name + " ")); h.appendChild(el("span", {class: "tag"}, kindLabel(it.kind)));
    card.appendChild(h);
    if (it.summary) card.appendChild(el("p", {class: "muted"}, it.summary));
    const draftMode = whatsappLinks(it.kind, it.phone, "").mode === "draft";
    card.appendChild(el("p", {class: "muted"}, draftMode ? S.draftHelp : S.pickHelp));
    for (const r of it.replies) {
      const wrap = el("div", {class: "rep"});
      const ta = el("textarea"); ta.value = r; wrap.appendChild(ta);
      const row = el("div", {class: "row"});
      const msg = el("span", {class: "muted msg"});
      const b1 = el("button", {class: "blue"}, draftMode ? S.draft : S.pick);
      b1.onclick = () => openLink(it.chat, ta.value, msg);
      const b2 = el("button", {}, S.copy);
      b2.onclick = () => copyText(ta.value, b2);
      row.appendChild(b1); row.appendChild(b2); row.appendChild(msg);
      wrap.appendChild(row); card.appendChild(wrap);
    }
    box.appendChild(card);
  }
}

async function saveCli(){
  try { await api("POST", "/whatsapp/cli-path", {path: $("clipath").value.trim()}); if (await loadStatus()) { await loadChats(); await loadReplies(); } }
  catch(e){ say("climsg", tr("error", {msg: e.message})); }
}

$("allowbtn").onclick = allowChecked;
$("changebtn").onclick = changeChats;
$("clisave").onclick = saveCli;
$("acct").onchange = () => { ACCOUNT = $("acct").value; loadChats(); loadReplies(); };
$("repreload").onclick = loadReplies;
fetch("/conv/csrf").then((r) => r.json()).then(async (j) => {
  CSRF = j.csrf || "";
  try { if (await loadStatus()) { await loadChats(); await loadReplies(); } }
  catch(e){ say("climsg", tr("error", {msg: e.message})); }
}).catch((e) => say("climsg", tr("error", {msg: e.message})));
`;
}

export function renderWhatsappPage(lang: Lang, themeHead: string, css: string): string {
  const s = WA_STRINGS[lang];
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(s.title)}</title>
${themeHead}
<style>${css}${PAGE_CSS}</style></head>
<body><main class="wa">
<p><a href="/settings?lang=${lang}">${esc(s.back)}</a></p>
<h1>${esc(s.title)}</h1>
<p>${esc(s.intro)}</p>
<p class="muted">${esc(s.never)}</p>

<section class="card" id="clibox"><h2>${esc(s.cli)}</h2>
<p id="climsg" class="muted msg"></p>
<label class="f" for="clipath">${esc(s.cliPath)}</label>
<div class="row"><input id="clipath" type="text" placeholder="/Users/…/.nvm/versions/node/v22…/bin/agent-whatsapp" style="flex:1"><button id="clisave" class="blue">${esc(s.save)}</button></div>
<div class="row" style="margin-top:8px"><label for="acct">${esc(s.account)}</label><select id="acct"></select></div>
</section>

<section class="card" id="chatsbox" hidden><h2>${esc(s.chats)}</h2>
<p id="chatshelp" class="muted"></p>
<div id="chatlist"></div>
<p id="chatsmsg" class="muted msg"></p>
<div class="row"><button id="allowbtn" class="blue" hidden>${esc(s.allowBtn)}</button><button id="changebtn" hidden>${esc(s.change)}</button></div>
</section>

<section class="card" id="repbox" hidden><h2>${esc(s.replies)}</h2>
<p class="muted">${esc(s.repliesHelp)}</p>
<div class="row"><button id="repreload">↻</button><span id="repmsg" class="muted msg"></span></div>
<div id="replist"></div>
<p class="muted">${esc(s.schedule)}</p>
</section>
</main>
<script>${pageScript(lang)}</script></body></html>`;
}
