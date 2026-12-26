// One language at a time. English is the default; the choice is remembered on this device.
let lang='en';try{if(localStorage.getItem('rhq-lang')==='id')lang='id'}catch{}
const t=()=>T[lang];
const put=(n,s)=>{n.textContent=s};
function drawLang(){document.documentElement.lang=lang;document.querySelectorAll('[data-lang]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.lang===lang)))}
function setLang(v){lang=v;try{localStorage.setItem('rhq-lang',v)}catch{}onLang()}
document.querySelectorAll('[data-lang]').forEach(b=>b.onclick=()=>setLang(b.dataset.lang));
