// One language at a time. English is the default; the choice is remembered on this device.
let lang='en';try{if(localStorage.getItem('rhq-lang')==='id')lang='id'}catch{}
const t=()=>T[lang];
const put=(n,s)=>{n.textContent=s};
function drawLang(){document.documentElement.lang=lang;document.querySelectorAll('[data-lang]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.lang===lang)))}
function setLang(v){lang=v;try{localStorage.setItem('rhq-lang',v)}catch{}onLang()}
document.querySelectorAll('[data-lang]').forEach(b=>b.onclick=()=>setLang(b.dataset.lang));
// Phone boxes: digits only, 13 at most. +62 8… and 62 8… become 08…; other countries keep their +.
const tidyPhone=s=>{s=String(s).trim();s=((s[0]==='+'?'+':'')+s.replace(/\D/g,'')).replace(/^\+?620?(?=8)/,'0');return s.slice(0,s[0]==='+'?14:13)};
document.querySelectorAll('input[type=tel]').forEach(n=>n.addEventListener('input',()=>{const v=tidyPhone(n.value);if(v!==n.value)n.value=v}));
