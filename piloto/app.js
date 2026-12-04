const el = id => document.getElementById(id);
const collator = new Intl.Collator('es-AR',{sensitivity:'base'});

let selected;
const trabajo = new URLSearchParams(location.search).get("vista")==="trabajo";
if(trabajo){document.querySelector("h1").textContent="Busco trabajo";el("privado").hidden=true;el("vistaMapa").open=true;}
const directory = await fetch('./directorio.json').then(response => response.json());
directory.sort((a,b) => collator.compare(a.name,b.name));
const first = name => name.trim()[0].toLocaleUpperCase('es-AR').replace(/[ÁÉÍÓÚ]/g,c=>c.normalize('NFD')[0]);
function button(label,action) {
  const b=document.createElement('button');
  b.textContent=label;
  b.onclick=action;
  return b;
}
function selectCompany(company) {
  selected=company;
  el('nombre').textContent=company.name;
  el('indice').hidden=true;
  el('ficha').hidden=false;
  el('ubicacion').textContent=[company.address,company.barrio,company.locality].filter(Boolean).join(' · ');
  el('mapa').hidden=!Number.isFinite(company.lat);
  if(!el('mapa').hidden) el('mapa').href='https://www.openstreetmap.org/?mlat='+company.lat+'&mlon='+company.lng+'#map=17/'+company.lat+'/'+company.lng;
  else el('ubicacion').textContent+=' · Ubicación en el mapa pendiente de verificación.';
  el('rubro').textContent='Rubro relevado · '+company.trade;
  el('volver').focus();
  document.dispatchEvent(new CustomEvent('hag:ficha',{detail:company}));
}
function showLetter(letter) {
  const companies=directory.filter(c=>first(c.name)===letter);
  el('lista').replaceChildren();
  el('conteo').textContent=companies.length+' comercios';
  for(const c of companies){
    const row=document.createElement('li');
    row.append(button(c.name,()=>selectCompany(c)));
    el('lista').append(row);
  }
  for(const item of el('letras').children) item.setAttribute('aria-pressed',String(item.textContent===letter));
}
const letters=[...new Set(directory.map(c=>first(c.name)))];
for(const letter of letters) el('letras').append(button(letter,()=>showLetter(letter)));
showLetter(letters.includes('A')?'A':letters[0]);
el('volver').onclick=()=>{selected=null;el('ficha').hidden=true;el('indice').hidden=false;el('letras').querySelector('[aria-pressed=true]').focus();};

const svg=el('puntos');
const located=directory.filter(c=>Number.isFinite(c.lat)&&Number.isFinite(c.lng));
function project(c){
  const n=2**10*256;
  const phi=c.lat*Math.PI/180;
  return [(c.lng+180)/360*n,(1-Math.asinh(Math.tan(phi))/Math.PI)/2*n];
}
const positions=located.map(project);
const xs=positions.map(p=>p[0]), ys=positions.map(p=>p[1]);
const left=Math.min(...xs)-16, top=Math.min(...ys)-16;
const width=Math.max(...xs)-left+16, height=Math.max(...ys)-top+16;
svg.setAttribute('viewBox',[left,top,width,height].join(' '));
function add(tag,attrs,parent=svg){
  const n=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [k,v] of Object.entries(attrs)) n.setAttribute(k,v);
  parent.append(n);return n;
}
for(let x=Math.floor(left/256);x<=Math.floor((left+width)/256);x++){
  for(let y=Math.floor(top/256);y<=Math.floor((top+height)/256);y++){
    add('image',{x:x*256,y:y*256,width:256,height:256,href:'https://tile.openstreetmap.org/10/'+x+'/'+y+'.png'});
  }
}
located.forEach((company,i)=>{
  const [cx,cy]=positions[i];
  const marker=add('circle',{cx,cy,r:3,role:'button',tabindex:'0','aria-label':company.name});
  add('title',{},marker).textContent=company.name;
  marker.onclick=()=>selectCompany(company);
  marker.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();selectCompany(company);}};
});

const fichaId = new URLSearchParams(location.search).get('comercio');
const fichaInicial = directory.find(company => company.id === fichaId);
if (fichaInicial) selectCompany(fichaInicial);
