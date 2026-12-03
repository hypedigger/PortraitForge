let S=null, mode='matrix', style=null, popCtx=null;
let todoOnly=false, genOnly=false, curStem=null, hoverCell=null, sexFilter='';
let kindFilter='', nameFilter='';
function effSexOf(stem){return (S.meta[stem]&&S.meta[stem].sex)||'male';}
/* filtres type (sprite / portrait / illustration) et nom : communs a toutes
   les vues, et transmis a "Generer les manquants" / "Generer X de chaque" */
function kindOf(stem){return (S.kinds&&S.kinds[stem])||'';}
function passesNameKind(stem){
  if(kindFilter&&kindOf(stem)!==kindFilter) return false;
  if(nameFilter&&!stem.toLowerCase().includes(nameFilter)) return false;
  return true;
}
function setKindFilter(v){
  kindFilter=v;
  for(const b of document.querySelectorAll('#kindFilterWrap .sfb')) b.classList.toggle('on',b.dataset.k===v);
  render();
  if(mode==='prog'){_progWallKey='';progUpdate();}
}
let _nameT=null;
function setNameFilter(v){
  nameFilter=(v||'').trim().toLowerCase();
  document.getElementById('nameFilter').classList.toggle('on',!!nameFilter);
  clearTimeout(_nameT);
  _nameT=setTimeout(()=>{render();if(mode==='prog'){_progWallKey='';progUpdate();}},200);
}
/* le filtre par type n'apparait que si le jeu distingue plusieurs types */
function syncKindFilterUi(){
  const kinds=new Set(Object.values(S.kinds||{}));
  const w=document.getElementById('kindFilterWrap');
  w.classList.toggle('show',kinds.size>1);
  for(const b of w.querySelectorAll('.sfb.k')) b.style.display=kinds.has(b.dataset.k)?'':'none';
  if(kindFilter&&!kinds.has(kindFilter)) kindFilter='';
  for(const b of w.querySelectorAll('.sfb')) b.classList.toggle('on',b.dataset.k===kindFilter);
}
function setSexFilter(v){
  sexFilter=v;
  for(const b of document.querySelectorAll('.sfb[data-v]'))
    b.classList.toggle('on',b.dataset.v===v);
  render();
  if(mode==='prog'){_progWallKey='';progUpdate();}
}

async function refresh(){ S = await (await fetch('/api/state')).json(); }

/* ordre des artistes (Options > Artistes) : alphabetique, ou custom
   (styles_order, les artistes absents de la liste a la fin par nom) */
function sortedStyles(){
  const s=S.settings||{};
  const byName=(a,b)=>a.label.localeCompare(b.label,'fr',{sensitivity:'base'});
  const list=S.styles.slice();
  if(s.styles_sort==='custom'&&(s.styles_order||[]).length){
    const pos={};
    s.styles_order.forEach((k,i)=>{pos[k]=i;});
    const p=st=>(st.key in pos)?pos[st.key]:1e6;
    return list.sort((a,b)=>(p(a)-p(b))||byName(a,b));
  }
  return list.sort(byName);
}
function visStyles(){
  const hid=(S.settings&&S.settings.hidden_styles)||[];
  return sortedStyles().filter(st=>!hid.includes(st.key));
}
let styleFilter='';
function buildStyleSel(){
  const sel=document.getElementById('styleSel');
  const prev=style;
  const vs=colStyles().filter(st=>st.label.toLowerCase().includes(styleFilter));
  sel.innerHTML='';
  for(const st of vs){const o=document.createElement('option');o.value=st.key;
    o.textContent=st.label;sel.appendChild(o);}
  style=vs.some(st=>st.key===prev)?prev:(vs[0]?vs[0].key:null);
  if(style) sel.value=style;
}
async function load(){
  await refresh();
  i18nInit((S.settings&&S.settings.lang)||'fr');
  applyThumbSize();
  buildStyleSel();
  document.getElementById('styleSel').onchange=async(e)=>{style=e.target.value;popSyncStyle();const y=window.scrollY;await refresh();render();window.scrollTo(0,y);};
  document.getElementById('styleFilter').oninput=async(e)=>{
    styleFilter=e.target.value.toLowerCase();
    const prev=style;
    buildStyleSel(); updateProgress();
    if(style!==prev){popSyncStyle();await refresh();}
    render();
  };
  document.getElementById('btnGame').textContent='🎮 '+(S.game?S.game.name:'?');syncKindFilterUi();
  syncKindFilterUi();
  /* F5 : restaurer l'onglet, le style, les filtres et le defilement */
  let ui=null;
  try{ui=JSON.parse(localStorage.getItem('pf_ui')||'null');}catch(e){}
  if(ui&&ui.game===_uiGameKey()){
    sexFilter=ui.sexFilter||'';
    for(const b of document.querySelectorAll('.sfb[data-v]')) b.classList.toggle('on',b.dataset.v===sexFilter);
    todoOnly=!!ui.todoOnly;
    document.getElementById('todoChk').checked=todoOnly;
    genOnly=!!ui.genOnly;
    document.getElementById('genChk').checked=genOnly;
    kindFilter=ui.kindFilter||'';
    nameFilter=ui.nameFilter||'';
    document.getElementById('nameFilter').value=nameFilter;
    document.getElementById('nameFilter').classList.toggle('on',!!nameFilter);
    if(ui.style&&colStyles().some(st=>st.key===ui.style)){
      style=ui.style;
      document.getElementById('styleSel').value=ui.style;
    }
    await setMode(['matrix','detail','mix','prog','tri'].includes(ui.mode)?ui.mode:'matrix');
    setTimeout(()=>{
      window.scrollTo(0,ui.y||0);
      const mw=document.querySelector('.mwrap');
      if(mw){mw.scrollLeft=ui.mx||0;mw.scrollTop=ui.my||0;}
    },250);
  }else{
    setMode('matrix');
  }
  startQueueFeed();
  /* le dernier jeu utilise est reouvert automatiquement ; le choix ne
     s'affiche au demarrage que s'il n'y a aucun jeu configure */
  if(!S.games||!S.games.length){gameOpen();gameAddToggle(true);}
  if(S.support_due) setTimeout(supOpen,2500);
}
function _uiGameKey(){return S&&S.game?(S.game.id||S.game.name||''):'';}
function saveUiState(){
  try{
    const mw=document.querySelector('.mwrap');
    localStorage.setItem('pf_ui',JSON.stringify({
      game:_uiGameKey(), mode:mode, style:style,
      sexFilter:sexFilter, todoOnly:todoOnly, genOnly:genOnly,
      kindFilter:kindFilter, nameFilter:nameFilter,
      y:window.scrollY, mx:mw?mw.scrollLeft:0, my:mw?mw.scrollTop:0}));
  }catch(e){}
}
window.addEventListener('beforeunload',saveUiState);

/* ---------- jeux ---------- */
function gameOpen(){
  const list=document.getElementById('gameList');
  list.innerHTML='';
  if(!S.games.length){
    list.innerHTML='<div style="color:#9ab;font-size:13px;padding:8px 0">Aucun jeu configuré — ajoute ton premier jeu ci-dessous.</div>';
  }
  for(const g of S.games){
    const cur=S.game&&g.id===S.game.id;
    const d=document.createElement('div');
    d.className='gamecard'+(cur?' cur':'');
    d.title=cur?'jeu actuellement ouvert':'ouvrir ce jeu';
    d.innerHTML='<div class="gtitle"><span class="gname">'+g.name+'</span>'+
      (cur?'<span class="gcur">jeu actuel</span>':'')+'</div>'+
      '<div class="gpath"><span class="gk">travail</span>'+g.work_dir+'</div>'+
      ((g.destination||g.pack_dir)?('<div class="gpath"><span class="gk">destination</span>'+(g.destination||g.pack_dir)+'</div>'):
       '<div class="gpath"><span class="gk">destination</span><i>non définie</i></div>');
    d.onclick=()=>gameSelect(g.id);
    list.appendChild(d);
  }
  document.getElementById('gaErr').textContent='';
  gameAddToggle(false);
  document.getElementById('gamepop').style.display='block';
  document.getElementById('gamepopbg').style.display='block';
}
function gameAddToggle(force){
  const f=document.getElementById('gameAddForm');
  const show=(typeof force==='boolean')?force:(f.style.display==='none');
  f.style.display=show?'flex':'none';
  document.getElementById('btnGameAdd').style.display=show?'none':'';
}
async function pickDir(inputId){
  const r=await (await fetch('/api/pick_dir',{method:'POST',body:'{}'})).json();
  if(r.path) document.getElementById(inputId).value=r.path;
}
function gameClose(){
  document.getElementById('gamepop').style.display='none';
  document.getElementById('gamepopbg').style.display='none';
}
async function gameSelect(id){
  if(S.game&&id===S.game.id){gameClose();return;}
  await fetch('/api/games_select',{method:'POST',body:JSON.stringify({id:id})});
  gameClose();
  await refresh();
  applyThumbSize(); buildStyleSel();
  document.getElementById('btnGame').textContent='🎮 '+(S.game?S.game.name:'?');syncKindFilterUi();
  _taggerAsked=false;
  setMode('tri'); /* premier ecran d'un jeu : trier les textures */
  toast('Jeu : '+(S.game?S.game.name:''));
}
async function gameAdd(){
  const r=await (await fetch('/api/games_add',{method:'POST',body:JSON.stringify({
    name:document.getElementById('gaName').value,
    work_dir:document.getElementById('gaWork').value,
    pack_dir:document.getElementById('gaPack').value})})).json();
  if(!r.ok){document.getElementById('gaErr').textContent=r.error||'erreur';return;}
  gameClose();
  await refresh();
  applyThumbSize(); buildStyleSel();
  document.getElementById('btnGame').textContent='🎮 '+(S.game?S.game.name:'?');syncKindFilterUi();
  _taggerAsked=false;
  setMode('tri'); /* premier ecran d'un nouveau jeu : trier les textures */
  toast('Jeu ajouté : '+(S.game?S.game.name:''));
}

let _taggerAsked=false;
/* position de defilement memorisee par onglet (fenetre + matrice interne) */
let _scrollByMode={};
function _saveScroll(m){
  const mw=document.querySelector('.mwrap');
  _scrollByMode[m]={y:window.scrollY,mx:mw?mw.scrollLeft:0,my:mw?mw.scrollTop:0};
}
function _restoreScroll(m){
  const s=_scrollByMode[m];
  if(!s) return;
  window.scrollTo(0,s.y);
  const mw=document.querySelector('.mwrap');
  if(mw){mw.scrollLeft=s.mx;mw.scrollTop=s.my;}
}
async function setMode(m){
  const prev=mode;
  _saveScroll(prev);
  mode=m; render();
  _restoreScroll(m);
  if(prev==='tri'&&m!=='tri'&&S&&!S.tags_done&&!_taggerAsked){
    _taggerAsked=true;
    if(confirm(T('Les portraits de ce jeu n\'ont jamais été analysés (tags auto : couleurs de cheveux, yeux, accessoires — améliore la fidélité des générations).\n\nLancer l\'analyse maintenant ? (~1-2 min, en arrière-plan)'))){
      runTagger();
    }
  }
  await refresh(); render();
  _restoreScroll(m);
}

async function navStyle(d){
  const sel=document.getElementById('styleSel');
  const n=sel.options.length;
  sel.selectedIndex=(sel.selectedIndex+d+n)%n;
  style=sel.value;
  popSyncStyle();
  const y=window.scrollY;
  await refresh(); render();
  window.scrollTo(0,y); /* rester au meme niveau de scroll */
}

function visiblePortraits(){
  let ps=S.portraits.filter(p=>!S.excluded.includes(p.stem));
  if(sexFilter) ps=ps.filter(p=>effSexOf(p.stem)===sexFilter);
  if(kindFilter||nameFilter) ps=ps.filter(p=>passesNameKind(p.stem));
  /* "avec images" : au moins une image generee (style courant en vue detail) */
  if(genOnly&&mode!=='tri'&&mode!=='prog')
    ps=ps.filter(p=>(mode==='detail')?!!(S.variants[style+'/'+p.stem]||[]).length
                                     :hasAnyVariant(p.stem));
  if(todoOnly&&mode==='detail') ps=ps.filter(p=>!S.selections[style+'/'+p.stem]);
  else if(todoOnly&&mode==='matrix')
    ps=ps.filter(p=>!visStyles().some(st=>S.selections[st.key+'/'+p.stem]));
  /* "a traiter" en Selection globale : aucune image exportable du tout
     (ni choix explicite ni choix auto) — coherent avec la colonne Choix */
  else if(todoOnly&&mode==='mix') ps=ps.filter(p=>!finalChoice(p.stem));
  return ps;
}
/* le perso a-t-il au moins une image generee (tous styles + Custom) ? */
function hasAnyVariant(stem){
  for(const k in S.variants)
    if(k.endsWith('/'+stem)&&(S.variants[k]||[]).length) return true;
  return false;
}
/* message quand les filtres "a traiter" / "avec images" vident la vue */
function todoEmptyHtml(){
  const names=[todoOnly?'« à traiter »':'',genOnly?'« avec images »':''].filter(Boolean).join(' + ');
  return '<div class="hint" style="margin:40px auto;max-width:520px;text-align:center;font-size:15px;line-height:1.7">'+
    '✅ <b>Aucun personnage à afficher</b> — le filtre <b>'+names+'</b> est actif'+
    (sexFilter?' (et un filtre de sexe aussi)':'')+'.'+
    '<br><button class="primary" style="margin-top:12px" '+
    'onclick="document.getElementById(\'todoChk\').checked=false;todoOnly=false;'+
    'document.getElementById(\'genChk\').checked=false;genOnly=false;render()">Afficher tous les personnages</button></div>';
}

/* selection explicite uniquement (pas de defaut) */
function effSel(key){
  const files=S.variants[key]||[];
  const ex=S.selections[key];
  return (ex&&files.includes(ex))?ex:null;
}
/* image a AFFICHER pour une cellule : selection explicite sinon la 1ere */
function dispSel(key){
  return effSel(key)||((S.variants[key]||[])[0]||null);
}
/* variante pour la Selection globale : selection explicite sinon la plus recente */
function dispSelMix(key){
  const files=S.variants[key]||[];
  return effSel(key)||(files[files.length-1]||null);
}
/* choix final pour un perso : final explicite, sinon 1er style avec une
   selection explicite */
function finalChoice(stem){
  const ref=S.final[stem];
  if(ref==='__none__') /* choix explicite "aucun envoi" : rien n'est exporte */
    return {style:'__none__',file:null,explicit:true,none:true};
  if(ref==='__original__')
    return {style:'__original__',file:null,explicit:true,original:true};
  if(ref){
    const [sk,f]=ref.split(/\/(.+)/);
    if((S.variants[sk+'/'+stem]||[]).includes(f)) return {style:sk,file:f,explicit:true};
  }
  for(const st of colStyles()){
    const f=effSel(st.key+'/'+stem);
    if(f) return {style:st.key,file:f,explicit:false};
  }
  return null;
}
function countVersions(stem){
  let n=0;
  for(const st of visStyles()) n+=(S.variants[st.key+'/'+stem]||[]).length;
  return n;
}

function updateProgress(){
  const ps=S.portraits.filter(p=>!S.excluded.includes(p.stem));
  const total=ps.length; let overall=0;
  const sel=document.getElementById('styleSel');
  for(const o of sel.options){
    const n=ps.filter(p=>S.variants[o.value+'/'+p.stem]).length;
    overall+=n;
    o.textContent=styleLabel(o.value)+' — '+n+'/'+total;
  }
  /* le % global de la file est gere par pollStatus (batch en cours) */
}

function selCountUpd(){
  const ps=S.portraits.filter(p=>!S.excluded.includes(p.stem));
  let n=0;
  if(mode==='detail'){
    for(const p of ps) if(effSel(style+'/'+p.stem)) n++;
  }else{
    for(const p of ps){const fc=finalChoice(p.stem);if(fc&&!fc.none) n++;}
  }
  document.getElementById('selCount').textContent=n;
}

function render(){
  document.getElementById('tabM').className=(mode==='matrix')?'on':'';
  document.getElementById('tabD').className=(mode==='detail')?'on':'';
  document.getElementById('tabX').className=(mode==='mix')?'on':'';
  document.getElementById('tabP').className=(mode==='prog')?'on':'';
  document.getElementById('tabT').className=(mode==='tri')?'on':'';
  document.getElementById('styleWrap').style.display=(mode==='detail')?'':'none';
  document.getElementById('btnMissing').style.display=(mode==='detail')?'':'none';
  document.getElementById('btnAutoSel').style.display=(mode==='detail')?'':'none';
  document.getElementById('btnGenAll').style.display=(mode==='detail')?'':'none';
  document.getElementById('btnDelUnsel').style.display=(mode==='detail')?'':'none';
  document.getElementById('btnDelStyle').style.display=(mode==='detail')?'':'none';
  document.getElementById('genAllN').textContent=(S.settings&&S.settings.gen_all_count)||2;
  document.getElementById('todoWrap').style.display=(mode==='tri'||mode==='prog')?'none':'flex';
  document.getElementById('genWrap').style.display=(mode==='tri'||mode==='prog')?'none':'flex';
  document.getElementById('subbar').style.display='flex'; /* filtre sexe dispo partout */
  document.getElementById('btnExport').style.display=(mode==='detail'||mode==='mix')?'':'none';
  document.getElementById('expLabel').textContent=(mode==='detail')?'Exporter ce style':'Exporter la sélection';
  const sl=document.getElementById('searchLinks');
  sl.style.display=(mode==='detail')?'':'none';
  if(mode==='detail'&&style){
    const q=encodeURIComponent(styleLabel(style)+' artwork');
    document.getElementById('lnkG').href='https://www.google.com/search?tbm=isch&q='+q;
    document.getElementById('lnkY').href='https://yandex.com/images/search?text='+q;
  }
  const hints={
    matrix:"aperçu de tous les styles — clic sur une image ou un nom d'artiste pour ouvrir sa fiche",
    mix:"une image par personnage, tous artistes confondus : clic gauche = choisir l'image exportée pour ce perso (cellule verte), clic droit = menu, badge bleu = versions perso/artiste",
    detail:""};
  document.getElementById('tabHint').textContent=hints[mode]||'';
  selCountUpd(); updateProgress();
  hideCtx();
  const hh=document.querySelector('header').offsetHeight;
  document.documentElement.style.setProperty('--headh',(hh+8)+'px');
  const oldMw=document.querySelector('.mwrap');
  const scroll=oldMw?{t:oldMw.scrollTop,l:oldMw.scrollLeft}:null;
  if(mode==='matrix') renderMatrix();
  else if(mode==='detail') renderDetail();
  else if(mode==='mix') renderMix();
  else if(mode==='prog') renderProg();
  else renderTri();
  if(scroll){
    const mw=document.querySelector('.mwrap');
    if(mw){mw.scrollTop=scroll.t;mw.scrollLeft=scroll.l;}
  }
}

/* ---------- vue d'ensemble (matrice) ---------- */
function cellImage(key){ return dispSel(key); }
/* synchronise la barre horizontale du haut avec le conteneur du tableau */
function setupMwrap(){
  const mw=document.querySelector('.mwrap');
  const hs=document.getElementById('hscroll');
  if(!mw||!hs) return;
  const t=mw.querySelector('table');
  if(t) hs.firstElementChild.style.width=t.scrollWidth+'px';
  hs.onscroll=()=>{mw.scrollLeft=hs.scrollLeft;};
  mw.addEventListener('scroll',()=>{hs.scrollLeft=mw.scrollLeft;});
  hs.scrollLeft=mw.scrollLeft;
  /* garantir que la barre du bas reste dans l'ecran (stats/marges comprises) */
  mw.style.maxHeight=Math.max(200,window.innerHeight-mw.getBoundingClientRect().top-6)+'px';
}
function measureMixSticky(){
  const t=document.querySelector('.mixtbl');
  const mw=document.querySelector('.mwrap');
  if(!t||!t.rows.length) return;
  if(mw&&mw.scrollLeft>0) return; /* offsets faux si les colonnes sont deja epinglees */
  const cells=t.rows[0].cells;
  /* remettre les offsets a 0 avant mesure : sticky + left decale la cellule
     meme sans defilement (sinon on mesure la position deja epinglee) */
  const de=document.documentElement.style;
  de.setProperty('--mixl2','0px');
  de.setProperty('--mixl3','0px');
  void t.offsetWidth; /* reflow */
  de.setProperty('--mixl2',cells[1].offsetLeft+'px');
  de.setProperty('--mixl3',cells[2].offsetLeft+'px');
}
function renderMatrix(){
  const c=document.getElementById('content');
  if((todoOnly||genOnly)&&!visiblePortraits().length){c.innerHTML=todoEmptyHtml();return;}
  /* en Vue d'ensemble la colonne Custom est TOUJOURS presente : c'est le
     point d'entree de l'upload d'images perso */
  const cols=[{key:'_custom',label:'✨ Custom'}].concat(visStyles());
  const stemCol=(S.settings&&S.settings.show_stem_col)?'':' nostem';
  let h='<div id="hscroll" class="hscroll"><div></div></div><div class="mwrap"><table class="matrix mixtbl'+stemCol+'"><tr><th>Perso</th><th>Original</th><th data-tip="image qui sera exportée pour ce personnage">Choix</th>';
  for(const st of cols) h+='<th class="mstyle" onclick="gotoStyle(\''+st.key+'\')" data-tip="clic gauche : ouvrir la vue Par style pour cet artiste">'+st.label+
    (st.key==='_custom'?'':'<span class="mmenu" onclick="styleCtx(event,\''+st.key+'\')" data-tip="menu de l\'artiste : recherche d\'images, masquer">⋯</span>')+'</th>';
  h+='</tr>';
  for(const p of visiblePortraits()){
    h+='<tr><td class="mstem" onclick="verOpenAll(event,\''+p.stem+'\')" data-tip="clic gauche : toutes les versions de ce portrait (tous styles)">'+p.stem+'</td>';
    h+='<td><img class="oimg thumb" loading="lazy" src="/thumb/original/'+p.stem+'" '+
      'style="cursor:pointer" data-tip="'+p.stem+' — clic gauche : toutes les versions de ce portrait (tous styles) · clic droit : zoom" '+
      'onclick="verOpenAll(event,\''+p.stem+'\')"></td>';
    h+=choiceCell(p.stem,finalChoice(p.stem));
    for(const st of cols){
      const key=st.key+'/'+p.stem;
      const f=cellImage(key);
      const isSel=!!(f&&S.selections[key]===f);
      const isCust=(st.key==='_custom');
      const tip=isCust?'clic gauche : uploader des images dans la catégorie ✨ Custom de ce portrait · clic droit : zoom'
                      :'clic gauche : fiche de l\'artiste sur ce personnage · clic droit : zoom';
      const act=isCust?('uploadFor(\''+p.stem+'\')'):('gotoDetail(\''+st.key+'\',\''+p.stem+'\')');
      if(f){
        const n=(S.variants[key]||[]).length;
        h+='<td class="'+(isSel?'msel':'')+'"><div style="position:relative;display:inline-block">'+
          (n>1?('<span class="vbadge '+badgeClass(n)+'" onclick="verOpen(event,\''+p.stem+'\',\''+st.key+'\')" data-tip="clic gauche : choisir la version pour ce style">'+n+'</span>'):'')+
          '<img class="thumb" loading="lazy" src="/thumb/var/'+key+'/'+f+'" data-ref="'+key+'/'+f+'" data-tip="'+tip+'" onclick="'+act+'">'+
          '</div></td>';
      }
      else if(isCust) h+='<td><div class="mempty mup" data-tip="clic gauche : uploader des images dans la catégorie ✨ Custom de ce portrait" onclick="uploadFor(\''+p.stem+'\')">＋</div></td>';
      else h+='<td><div class="mempty" data-tip="clic gauche : fiche de l\'artiste sur ce personnage" onclick="gotoDetail(\''+st.key+'\',\''+p.stem+'\')">·</div></td>';
    }
    h+='</tr>';
  }
  h+='</table></div>';
  c.innerHTML=h;
  measureMixSticky();
  setupMwrap();
  setTimeout(measureMixSticky,350); /* re-mesure apres stabilisation du layout */
}
/* cellule "Choix" : l'image globale exportée pour ce personnage */
function choiceCell(stem,fc){
  if(fc&&fc.none)
    return '<td><div class="mempty mnone" data-tip="aucun envoi pour ce personnage (choix explicite) · clic gauche : toutes les versions" onclick="verOpenAll(event,\''+stem+'\')">🚫</div></td>';
  if(fc&&fc.original)
    return '<td class="msel"><img class="thumb" loading="lazy" src="/thumb/original/'+stem+'" '+
      'data-tip="texture originale · clic gauche : toutes les versions · clic droit : zoom" onclick="verOpenAll(event,\''+stem+'\')"></td>';
  if(fc)
    return '<td><img class="thumb" loading="lazy" src="/thumb/var/'+fc.style+'/'+stem+'/'+fc.file+'" '+
      'data-ref="'+fc.style+'/'+stem+'/'+fc.file+'" '+
      'data-tip="'+styleLabel(fc.style)+(fc.explicit?'':' (auto)')+' · clic gauche : toutes les versions · clic droit : zoom" '+
      'onclick="verOpenAll(event,\''+stem+'\')"></td>';
  return '<td><div class="mempty" data-tip="pas d\'image globale · clic gauche : toutes les versions" onclick="verOpenAll(event,\''+stem+'\')">·</div></td>';
}
async function gotoStyle(st){
  style=st; document.getElementById('styleSel').value=st;
  mode='detail'; render();
  window.scrollTo(0,0);
  await refresh(); render();
}
async function gotoDetail(st,stem){
  style=st; document.getElementById('styleSel').value=st;
  mode='detail'; render();
  let el=document.getElementById('row-'+stem);
  if(el) el.scrollIntoView({block:'center'});
  await refresh(); render();
  el=document.getElementById('row-'+stem);
  if(el){el.scrollIntoView({block:'center'});setCur(stem,false);}
}

/* ---------- vue par style ---------- */
function renderDetail(){
  const c=document.getElementById('content');
  if((todoOnly||genOnly)&&!visiblePortraits().length){c.innerHTML=todoEmptyHtml();return;}
  const g=document.createElement('div');g.className='grid';
  const gh=document.createElement('div');gh.className='gridhead';
  gh.innerHTML='<div class="gh-left"></div><div class="gh-orig">original</div><div class="gh-var">variantes</div>';
  g.appendChild(gh);
  for(const p of visiblePortraits()){
    const key=style+'/'+p.stem;
    const row=document.createElement('div');row.className='row'+(curStem===p.stem?' cur':'');row.id='row-'+p.stem;
    row.onmouseenter=()=>{setCur(p.stem,false);};
    const left=document.createElement('div');left.className='stemname';
    const m=S.meta[p.stem]||{};
    /* resume de la qualification (sexe · cadrage · regard) — l'edition se
       fait dans Tri des textures > Qualification (clic sur le resume) */
    const sxIco={male:'♂',female:'♀',other:'✎'}[m.sex||'male'];
    const frEff=(S.framing&&S.framing[p.stem])||'portrait';
    const frIco=m.framing==='none'?'∅':m.framing==='custom'?'✎':({full:'🧍',knees:'¾'}[frEff]||'👤');
    const gzIco=m.gaze==='viewer'?'👁':m.gaze==='ahead'?'➡':m.gaze==='custom'?'✎':'∅';
    const mkIco={strict:'🔒',margin:'↔',free:'🆓'}[m.mask||gameMaskDefault()];
    left.innerHTML='<div class="qsum">'+p.stem+'</div>'+
      '<div class="qbadges" data-tip="sexe · cadrage · regard · contour — clic : modifier la qualification (Tri des textures › Qualification)">'+
      sxIco+' · '+frIco+' · '+gzIco+' · '+mkIco+'</div>';
    left.querySelector('.qbadges').onclick=()=>gotoQual(p.stem);
    row.appendChild(left);
    const co=document.createElement('div');co.className='cell orig';
    co.innerHTML='<img class="thumb" loading="lazy" data-tip="texture originale · clic droit : zoom" src="/thumb/original/'+p.stem+'">';
    row.appendChild(co);
    const vs=document.createElement('div');vs.className='vars';
    const files=S.variants[key]||[];
    const chosen=effSel(key);
    /* l'image selectionnee s'affiche en premier, le reste en ordre chronologique */
    const ordered=chosen?[chosen,...files.filter(x=>x!==chosen)]:files;
    const fcRow=finalChoice(p.stem);
    for(const f of ordered){
      const isSel=(f===chosen);
      const isGlob=!!(fcRow&&!fcRow.original&&fcRow.style===style&&fcRow.file===f);
      const cd=document.createElement('div');
      cd.className='cell'+(isSel?' sel':'');
      cd.onmouseenter=()=>{hoverCell={style:style,stem:p.stem,file:f};};
      cd.onmouseleave=()=>{hoverCell=null;};
      cd.innerHTML='<div class="tick">✓</div>'+
        (isGlob?'<div class="gstar" title="image globale de ce personnage">★</div>':'')+
        '<img class="thumb" loading="lazy" data-ref="'+key+'/'+f+'" data-tip="clic gauche : sélectionner (re-clic : désélectionner) · clic droit : zoom" src="/thumb/var/'+key+'/'+f+'">'+
        '<button class="del" title="supprimer">✕ Supprimer</button>';
      cd.querySelector('img').onclick=async()=>{
        const nv=(S.selections[key]===f)?null:f;
        await fetch('/api/select',{method:'POST',body:JSON.stringify({key:key,file:nv})});
        S.selections[key]=nv;
        await syncGlobalWithSelection(p.stem,style,nv);
        render();
      };
      cd.querySelector('.del').onclick=async(ev)=>{
        ev.stopPropagation();
        await deleteVariant(style,p.stem,f);
        await refresh(); render();
      };
      vs.appendChild(cd);
    }
    const bwrap=document.createElement('div');bwrap.className='regenbtns';
    const topRow=document.createElement('div');topRow.className='rgtop';
    if(style==='_custom'){
      /* categorie Custom : pas de generation, seulement l'upload (avec recadrage) */
      const up=document.createElement('button');
      up.textContent='⬆ Uploader…';
      up.title='ajouter une ou plusieurs images dans la catégorie ✨ Custom de ce personnage (recadrage au ratio de la texture)';
      up.onclick=()=>uploadFor(p.stem);
      topRow.appendChild(up);
    }else{
      const rq=document.createElement('button');
      const nrq=(S.settings&&S.settings.regen_count)||2;
      rq.textContent='⟳ Regénération';
      rq.title='régénérer '+nrq+' variante'+(nrq>1?'s':'')+' avec les réglages du style';
      rq.onclick=async()=>{rq.disabled=true;rq.textContent='en file…';
        await fetch('/api/regen',{method:'POST',body:JSON.stringify({style:style,stem:p.stem,count:(S.settings&&S.settings.regen_count)||2})});
        pollPending();};
      const ra=document.createElement('button');
      ra.textContent='⚙ Custom';ra.title='denoise, quantité, prompts + / −';
      ra.onclick=(ev)=>showPop(ev,style,p.stem);
      topRow.appendChild(rq);topRow.appendChild(ra);
    }
    bwrap.appendChild(topRow);
    if(files.length){
      const da=document.createElement('button');da.className='delrow';
      da.textContent='🗑 Supprimer';da.title='supprimer les variantes NON sélectionnées de cette ligne';
      da.onclick=async()=>{
        /* on garde la variante selectionnee (s'il y en a une) */
        const sel=effSel(key);
        const del=(S.variants[key]||[]).filter(f=>f!==sel);
        if(!del.length) return;
        for(const f of del)
          await fetch('/api/delete',{method:'POST',body:JSON.stringify({style:style,stem:p.stem,file:f})});
        await refresh(); render();
      };
      bwrap.appendChild(da);
    }
    row.appendChild(vs);
    row.appendChild(bwrap);
    g.appendChild(row);
  }
  c.innerHTML='';c.appendChild(g);
  syncPendingCells();
}

/* cases "en cours de generation" : squelettes animes en fin de rangee,
   synchronises sur la file (vue Par style) */
let _pendingKeys={};
function syncPendingCells(){
  if(mode!=='detail') return;
  for(const p of visiblePortraits()){
    const row=document.getElementById('row-'+p.stem);
    if(!row) continue;
    const vs=row.querySelector('.vars');
    if(!vs) continue;
    const want=_pendingKeys[style+'/'+p.stem]||0;
    let have=vs.querySelectorAll('.genph').length;
    while(have<want){
      const d=document.createElement('div');
      d.className='cell genph';
      d.title='génération en cours…';
      d.innerHTML='<span>⟳</span>';
      vs.appendChild(d);have++;
    }
    while(have>want){
      vs.querySelector('.genph').remove();have--;
    }
  }
}
async function pollPending(){
  /* feedback immediat apres avoir lance une generation */
  try{
    const q=await (await fetch('/api/queue')).json();
    _pendingKeys=q.pending_keys||{};
  }catch(e){}
  syncPendingCells();
}
/* apres un clic sexe : scroll pour que le meme bouton de la ligne suivante
   arrive exactement sous le curseur -> on peut enchainer sans bouger la souris */
function advanceScroll(stem,cls,prevRect){
  const ps=visiblePortraits();
  const i=ps.findIndex(x=>x.stem===stem);
  if(i<0||i+1>=ps.length) return;
  const nrow=document.getElementById('row-'+ps[i+1].stem)
           ||document.getElementById('q-'+ps[i+1].stem);
  if(!nrow) return;
  const nb=nrow.querySelector('.sxb.'+cls);
  if(!nb) return;
  window.scrollBy(0,nb.getBoundingClientRect().top-prevRect.top);
}

/* upload d'images dans la categorie Custom d'un portrait */
let _upStem=null;
function uploadFor(stem){
  _upStem=stem;
  const inp=document.getElementById('upInput');
  inp.value='';
  inp.click();
}
document.getElementById('upInput').addEventListener('change',async e=>{
  const files=[...e.target.files];
  if(!files.length||!_upStem) return;
  const stem=_upStem;_upStem=null;
  /* ratio cible du recadrage = celui de la texture originale du perso */
  let ratio=1;
  try{
    const o=await _loadImg('/img/original/'+stem);
    ratio=o.naturalWidth/o.naturalHeight;
  }catch(err){}
  let ok=0;
  for(const f of files){
    const blob=await cropDialog(f,ratio,stem); /* Blob=recadrée · null=entière · undefined=annulée */
    if(blob===undefined) continue;
    try{
      const r=await (await fetch('/api/upload_custom?stem='+encodeURIComponent(stem),
        {method:'POST',body:blob||f})).json();
      if(r.ok) ok++;
    }catch(err){}
  }
  if(!ok) return;
  await refresh(); render();
  toast('✨ '+ok+' image'+(ok>1?'s':'')+' ajoutée'+(ok>1?'s':'')+' à la catégorie Custom de '+stem);
});

/* ---------- recadrage des uploads au ratio de la texture originale ---------- */
let _crop=null,_cdrag=null;
function _loadImg(src){
  return new Promise((res,rej)=>{const im=new Image();im.onload=()=>res(im);im.onerror=rej;im.src=src;});
}
function cropDialog(file,ratio,label){
  return new Promise(async resolve=>{
    let img,url=URL.createObjectURL(file);
    try{img=await _loadImg(url);}
    catch(e){URL.revokeObjectURL(url);resolve(undefined);return;}
    /* canvas de travail : recoit rotations, miroirs et baguette magique */
    const wk=document.createElement('canvas');
    wk.width=img.naturalWidth;wk.height=img.naturalHeight;
    wk.getContext('2d').drawImage(img,0,0);
    _crop={img,url,work:wk,ratio,resolve,wand:false};
    _cropFit();
    _cropWandOff();
    document.getElementById('cropTitle').textContent='✂ Recadrer — '+(label||'')+' · '+file.name;
    document.getElementById('croppopbg').style.display='block';
    document.getElementById('croppop').style.display='block';
    cropDraw();
  });
}
/* (re)calcule l'echelle d'affichage et la zone max centree au ratio cible */
function _cropFit(){
  const c=_crop;
  c.iw=c.work.width;c.ih=c.work.height;
  let w=c.iw,h=w/c.ratio;
  if(h>c.ih){h=c.ih;w=h*c.ratio;}
  c.rect={x:(c.iw-w)/2,y:(c.ih-h)/2,w:w,h:h};
  /* garde-fou si la fenetre est cachee : innerWidth=0 */
  const maxW=Math.max(window.innerWidth,340)-120;
  const maxH=Math.max(window.innerHeight,420)-300;
  c.scale=Math.min(1,maxW/c.iw,maxH/c.ih);
  const cv=document.getElementById('cropCanvas');
  cv.width=Math.max(1,Math.round(c.iw*c.scale));
  cv.height=Math.max(1,Math.round(c.ih*c.scale));
}
function cropRotate(dir){ /* dir=1 : 90° horaire, -1 : antihoraire */
  const c=_crop;if(!c)return;
  const w=c.work.width,h=c.work.height;
  const o=document.createElement('canvas');o.width=h;o.height=w;
  const g=o.getContext('2d');
  g.translate(h/2,w/2);g.rotate(dir*Math.PI/2);g.drawImage(c.work,-w/2,-h/2);
  c.work=o;_cropFit();cropDraw();
}
function cropFlip(vert){
  const c=_crop;if(!c)return;
  const w=c.work.width,h=c.work.height;
  const o=document.createElement('canvas');o.width=w;o.height=h;
  const g=o.getContext('2d');
  if(vert){g.translate(0,h);g.scale(1,-1);}else{g.translate(w,0);g.scale(-1,1);}
  g.drawImage(c.work,0,0);
  c.work=o;cropDraw();
}
function cropReset(){
  const c=_crop;if(!c)return;
  const o=document.createElement('canvas');
  o.width=c.img.naturalWidth;o.height=c.img.naturalHeight;
  o.getContext('2d').drawImage(c.img,0,0);
  c.work=o;_cropWandOff();_cropFit();cropDraw();
}
function cropWandToggle(){
  const c=_crop;if(!c)return;
  c.wand=!c.wand;
  document.getElementById('cropWandBtn').classList.toggle('on',c.wand);
  document.getElementById('cropCanvas').style.cursor=c.wand?'crosshair':'default';
}
function _cropWandOff(){
  if(_crop)_crop.wand=false;
  document.getElementById('cropWandBtn').classList.remove('on');
  document.getElementById('cropCanvas').style.cursor='default';
}
/* baguette magique : rend transparente la zone CONTIGUE de couleur proche
   du pixel clique (fond uni) ; tolerance reglable, plusieurs clics possibles */
function _wandApply(px,py){
  const c=_crop;
  const W=c.work.width,H=c.work.height;
  const sx=Math.round(px),sy=Math.round(py);
  if(sx<0||sy<0||sx>=W||sy>=H)return;
  const g=c.work.getContext('2d');
  const id=g.getImageData(0,0,W,H),d=id.data;
  const si=(sy*W+sx)*4;
  if(d[si+3]===0)return; /* deja transparent */
  const sr=d[si],sg2=d[si+1],sb=d[si+2];
  const tol=+document.getElementById('cropTol').value;
  const t2=tol*tol*3;
  const seen=new Uint8Array(W*H);
  const stack=[sy*W+sx];seen[sy*W+sx]=1;
  while(stack.length){
    const i=stack.pop(),j=i*4;
    const dr=d[j]-sr,dg=d[j+1]-sg2,db=d[j+2]-sb;
    if(d[j+3]===0||dr*dr+dg*dg+db*db>t2)continue;
    d[j+3]=0;
    const x=i%W;
    if(x>0&&!seen[i-1]){seen[i-1]=1;stack.push(i-1);}
    if(x<W-1&&!seen[i+1]){seen[i+1]=1;stack.push(i+1);}
    if(i>=W&&!seen[i-W]){seen[i-W]=1;stack.push(i-W);}
    if(i<W*(H-1)&&!seen[i+W]){seen[i+W]=1;stack.push(i+W);}
  }
  g.putImageData(id,0,0);
  cropDraw();
}
function cropDraw(){
  const c=_crop;if(!c)return;
  const cv=document.getElementById('cropCanvas'),g=cv.getContext('2d');
  g.clearRect(0,0,cv.width,cv.height);
  g.drawImage(c.work,0,0,cv.width,cv.height);
  const s=c.scale,r=c.rect;
  const x=r.x*s,y=r.y*s,w=r.w*s,h=r.h*s;
  g.fillStyle='rgba(0,0,0,.55)';
  g.fillRect(0,0,cv.width,y);
  g.fillRect(0,y,x,h);
  g.fillRect(x+w,y,cv.width-(x+w),h);
  g.fillRect(0,y+h,cv.width,cv.height-(y+h));
  g.strokeStyle='#5af';g.lineWidth=2;
  g.strokeRect(x+1,y+1,Math.max(0,w-2),Math.max(0,h-2));
  g.fillStyle='#5af';
  for(const [hx,hy] of [[x,y],[x+w,y],[x,y+h],[x+w,y+h]]) g.fillRect(hx-5,hy-5,10,10);
  document.getElementById('cropInfo').textContent='zone : '+Math.round(r.w)+'×'+Math.round(r.h)+
    ' px — glisser : déplacer · coins : redimensionner · molette : agrandir/réduire · Entrée : valider · Échap : annuler';
}
function _cpos(e){
  const b=document.getElementById('cropCanvas').getBoundingClientRect();
  return {x:(e.clientX-b.left)/_crop.scale,y:(e.clientY-b.top)/_crop.scale};
}
function _chit(p){
  const r=_crop.rect,t=14/_crop.scale;
  for(const [cx,cy,k] of [[r.x,r.y,'nw'],[r.x+r.w,r.y,'ne'],[r.x,r.y+r.h,'sw'],[r.x+r.w,r.y+r.h,'se']])
    if(Math.abs(p.x-cx)<=t&&Math.abs(p.y-cy)<=t) return k;
  if(p.x>=r.x&&p.x<=r.x+r.w&&p.y>=r.y&&p.y<=r.y+r.h) return 'move';
  return null;
}
const _cropCv=document.getElementById('cropCanvas');
_cropCv.addEventListener('pointerdown',e=>{
  if(!_crop)return;
  const p=_cpos(e);
  if(_crop.wand){_wandApply(p.x,p.y);return;}
  const hit=_chit(p);
  if(!hit)return;
  const r=_crop.rect;
  _cdrag={hit,px:p.x,py:p.y,ox:r.x,oy:r.y};
  if(hit!=='move'){ /* ancre = coin oppose, fixe pendant le redimensionnement */
    _cdrag.ax=(hit==='nw'||hit==='sw')?r.x+r.w:r.x;
    _cdrag.ay=(hit==='nw'||hit==='ne')?r.y+r.h:r.y;
  }
  _cropCv.setPointerCapture(e.pointerId);
});
_cropCv.addEventListener('pointermove',e=>{
  if(!_crop)return;
  const p=_cpos(e);
  if(!_cdrag){
    if(_crop.wand){_cropCv.style.cursor='crosshair';return;}
    const hit=_chit(p);
    _cropCv.style.cursor=hit==='move'?'move':(hit==='nw'||hit==='se')?'nwse-resize':(hit?'nesw-resize':'default');
    return;
  }
  const c=_crop,r=c.rect;
  if(_cdrag.hit==='move'){
    r.x=Math.min(Math.max(0,_cdrag.ox+p.x-_cdrag.px),c.iw-r.w);
    r.y=Math.min(Math.max(0,_cdrag.oy+p.y-_cdrag.py),c.ih-r.h);
  }else{
    const ax=_cdrag.ax,ay=_cdrag.ay;
    const sx=p.x>=ax?1:-1,sy=p.y>=ay?1:-1;
    let w=Math.max(Math.abs(p.x-ax),Math.abs(p.y-ay)*c.ratio);
    const availW=sx>0?c.iw-ax:ax, availH=sy>0?c.ih-ay:ay;
    w=Math.max(32,Math.min(w,availW,availH*c.ratio));
    r.w=w;r.h=w/c.ratio;
    r.x=sx>0?ax:ax-r.w;
    r.y=sy>0?ay:ay-r.h;
  }
  cropDraw();
});
_cropCv.addEventListener('pointerup',()=>{_cdrag=null;});
_cropCv.addEventListener('wheel',e=>{
  if(!_crop)return;
  e.preventDefault();
  const c=_crop,r=c.rect;
  const cx=r.x+r.w/2,cy=r.y+r.h/2;
  const w=Math.min(Math.max(32,r.w*(e.deltaY>0?0.95:1.05)),c.iw,c.ih*c.ratio);
  const h=w/c.ratio;
  r.x=Math.min(Math.max(0,cx-w/2),c.iw-w);
  r.y=Math.min(Math.max(0,cy-h/2),c.ih-h);
  r.w=w;r.h=h;
  cropDraw();
},{passive:false});
function _cropClose(){
  document.getElementById('croppop').style.display='none';
  document.getElementById('croppopbg').style.display='none';
  if(_crop) URL.revokeObjectURL(_crop.url);
  _crop=null;_cdrag=null;
}
function cropCancel(){const c=_crop;_cropClose();if(c)c.resolve(undefined);}
function cropFull(){const c=_crop;_cropClose();if(c)c.resolve(null);}
function cropOk(){
  const c=_crop;if(!c||c.busy)return;
  c.busy=true; /* evite un double Valider pendant le toBlob */
  const r=c.rect,o=document.createElement('canvas');
  o.width=Math.max(1,Math.round(r.w));o.height=Math.max(1,Math.round(r.h));
  o.getContext('2d').drawImage(c.work,r.x,r.y,r.w,r.h,0,0,o.width,o.height);
  o.toBlob(b=>{_cropClose();c.resolve(b||undefined);},'image/png');
}
/* popup de recadrage ouvert : il capte tout le clavier (phase capture,
   avant les raccourcis globaux de l'interface en dessous) */
document.addEventListener('keydown',e=>{
  if(!_crop&&document.getElementById('croppop').style.display!=='block')return;
  e.stopPropagation();
  if(e.key==='Enter'){e.preventDefault();cropOk();}
  else if(e.key==='Escape'){e.preventDefault();cropCancel();}
},true);

/* re-rendu sans perdre la position de defilement (listes de qualification) */
function renderKeepScroll(){const y=window.scrollY;render();window.scrollTo(0,y);}
/* cadrage d'un personnage : 'portrait'/'full' (force), 'none' (aucune
   directive), 'custom' (texte libre), null = retour auto */
async function setFraming(stem,v,text){
  await fetch('/api/meta',{method:'POST',body:JSON.stringify(
    {stem:stem,framing:v,framing_text:text||''})});
  await refresh(); renderKeepScroll();
  toast(v==='none'?T('🖼 Cadrage : aucune directive')
       :v==='custom'?T('🖼 Cadrage custom enregistré')
       :v?('🖼 Cadrage forcé : '+({full:'plein pied',knees:'trois-quarts'}[v]||'buste'))
       :T('🖼 Cadrage : retour à l\'auto-détection'));
}
async function setSex(stem,sex,text){
  await fetch('/api/meta',{method:'POST',body:JSON.stringify({stem:stem,sex:sex,text:text||''})});
  /* fusion locale : ne pas ecraser framing / gaze */
  S.meta[stem]=Object.assign({},S.meta[stem],{sex:sex,text:text||''});
  renderKeepScroll();
}
/* regard : 'viewer' / 'ahead', 'custom' (texte libre), null = aucune directive */
async function setGaze(stem,v,text){
  await fetch('/api/meta',{method:'POST',body:JSON.stringify(
    {stem:stem,gaze:v,gaze_text:text||''})});
  const m=Object.assign({},S.meta[stem]);
  if(v) m.gaze=v; else delete m.gaze;
  if(v==='custom') m.gaze_text=text||''; else delete m.gaze_text;
  S.meta[stem]=m;
  renderKeepScroll();
  toast(v==='viewer'?T('👁 Regard : looking at viewer')
       :v==='ahead'?T('👁 Regard : looking ahead')
       :v==='custom'?T('👁 Regard custom enregistré')
       :T('👁 Regard : libre (aucune directive)'));
}

/* ---------- regen popup ---------- */
function popMissing(ev){showPop(ev,style,null,'missing');}
function popAll(ev){showPop(ev,style,null,'all');}
/* remplit les champs dependant du style courant (titre, base, checkpoint, loras, reglages) */
function popFillStyle(){
  if(!popCtx) return;
  const st=popCtx.style, kind=popCtx.kind, stem=popCtx.stem;
  /* mode "perso" : X images dans CHAQUE style actif -> chaque style utilise
     ses propres reglages, on ne montre que quantite + mots */
  document.getElementById('popStyleParams').style.display=(kind==='perso')?'none':'';
  if(kind==='perso'){
    const nSty=visStyles().length;
    document.getElementById('popTitle').textContent=
      'Régénérer chaque style actif ('+nSty+') — '+stem;
    return;
  }
  const isCustom=(st==='_custom');
  const stc=S.styles.find(x=>x.key===st)||{};
  document.getElementById('popBase').textContent=
    isCustom?'libre':((stc.base==='pony')?'Pony':'Illustrious');
  fillPopCkpt(isCustom?(_lastCustomCkpt||(S.settings&&S.settings.checkpoint_pony)||''):stc.checkpoint);
  if(isCustom){
    document.getElementById('popLoras').innerHTML='LoRA (bibliothèque complète, optionnel) :'+
      '<input id="popLoraF" class="selfilter" style="width:100%;box-sizing:border-box;margin-top:3px" placeholder="🔍 filtrer les LoRAs" oninput="fillPopLora()">'+
      '<select id="popLoraSel" style="width:100%;margin-top:3px"></select>';
    fillPopLora();
  }else{
    document.getElementById('popLoras').innerHTML='LoRAs du style :'+
      '<label style="display:flex;align-items:center;gap:6px;margin-top:3px;font-size:12px">'+
      '<input type="checkbox" id="popLoraOn" checked> '+(stc.lora||'(aucun)')+'</label>';
  }
  /* champs supplementaires categorie Custom : source, steps, cfg */
  const xtr=document.getElementById('popCustomXtra');
  if(isCustom){
    let srcOpts='<option value="__original__">Image d\'origine</option>';
    if(kind==='custom'){
      const files=S.variants['_custom/'+stem]||[];
      for(const f of files) srcOpts+='<option value="'+f+'">'+f+'</option>';
      srcOpts='<option value="">Auto (sélectionnée, sinon la + récente, sinon l\'original)</option>'+srcOpts;
    }else{
      srcOpts='<option value="">Auto (sélectionnée / + récente / original, par perso)</option>'+srcOpts;
    }
    xtr.innerHTML='<label>Source img2img :</label>'+
      '<select id="popSrc" style="width:100%;margin:3px 0 6px">'+srcOpts+'</select>'+
      '<div class="qty"><label style="width:110px">Steps</label><input id="popSteps" type="number" min="10" max="60" value="'+((S.settings&&S.settings.gen_steps)||28)+'"></div>'+
      '<div class="qty"><label style="width:110px">CFG</label><input id="popCfg" type="number" step="0.5" min="1" max="15" value="6"></div>';
    xtr.style.display='';
  }else{
    xtr.innerHTML='';
    xtr.style.display='none';
  }
  document.getElementById('popDn').value=stc.denoise||0.7;
  document.getElementById('popLora').value=stc.lora_strength||0.9;
  document.getElementById('popCnet').value=stc.cnet_strength||0.5;
  document.getElementById('popCend').value=stc.cnet_end||0.75;
  const sf=sexFilter?{male:' — filtre ♂',female:' — filtre ♀',other:' — filtre ✎'}[sexFilter]:'';
  const cn=styleLabel(st);
  const titles={custom:(isCustom?'Création custom — ':'Régénérer — ')+stem,
    missing:'Générer les manquants — '+cn+' (par personnage sans sélection'+sf+')',
    all:(isCustom?'Création custom pour toute la catégorie':'Générer pour tous — '+cn)+' (par personnage'+sf+')'};
  document.getElementById('popTitle').textContent=titles[kind];
  dnExplain();
}
let _loraList=null,_lastCustomCkpt=null,_lastCustomLora='';
async function fillPopLora(){
  const sel=document.getElementById('popLoraSel');
  if(!sel) return;
  if(_loraList===null){
    try{_loraList=(await (await fetch('/api/loras')).json()).loras;}
    catch(e){_loraList=[];}
  }
  const keep=sel.value||_lastCustomLora;
  const f=((document.getElementById('popLoraF')||{}).value||'').toLowerCase();
  sel.innerHTML='<option value="">(aucun LoRA)</option>';
  const names=_loraList.filter(c=>c.toLowerCase().includes(f));
  if(keep&&!names.includes(keep)) names.unshift(keep);
  for(const c of names){
    const o=document.createElement('option');o.value=c;o.textContent=c;sel.appendChild(o);
  }
  sel.value=names.includes(keep)?keep:'';
}
/* si le panneau manquants / X de chaque est ouvert, le recaler sur le style courant */
function popSyncStyle(){
  if(popCtx&&(popCtx.kind==='missing'||popCtx.kind==='all')
     &&document.getElementById('pop').style.display==='block'){
    popCtx.style=style;
    popFillStyle();
  }
}
function showPop(ev,st,stem,kind){
  kind=kind||'custom';
  popCtx={style:st,stem:stem,kind:kind};
  const s=S.settings||{};
  let qty={custom:s.custom_count||5,missing:s.regen_count||2,all:s.gen_all_count||2,perso:s.regen_count||2}[kind];
  /* quantite de la precedente generation lancee depuis ce type de popup */
  try{const last=+JSON.parse(localStorage.getItem('pf_last_qty')||'{}')[kind];if(last>0) qty=last;}catch(e){}
  setPopQty(qty);
  document.getElementById('popMask').value=''; /* contour : selon la qualification */
  delete document.getElementById('popPos').dataset.noauto; /* tags auto par defaut */
  document.getElementById('popSeedRow').style.display=(kind==='custom')?'':'none';
  document.getElementById('popSeed').value='';
  document.getElementById('popSeedReuseWrap').style.display='none';
  document.getElementById('popSeedReuse').checked=false;
  delete document.getElementById('popSeed').dataset.imgseed;
  document.getElementById('popMemo').checked=true; /* defaut ; decoche pour une relance ponctuelle */
  /* prompt complet : visible uniquement en regeneration d'une image precise */
  document.getElementById('popFullSec').style.display='none';
  document.getElementById('popFullBody').style.display='none';
  document.getElementById('popFullArrow').textContent='▸';
  document.getElementById('popPrio').style.display=(kind==='custom'||kind==='perso')?'':'none';
  /* mots memorises du personnage (ajoutes a TOUTES ses generations) */
  const wsec=document.getElementById('popWordsSec');
  if(stem&&(kind==='custom'||kind==='perso')){
    const w=(S.words&&S.words[stem])||{};
    document.getElementById('popWPos').value=w.pos||'';
    document.getElementById('popWNeg').value=w.neg||'';
    wsec.style.display='';
  }else wsec.style.display='none';
  fillUserPresets();
  popFillStyle();
  const pop=document.getElementById('pop');
  pop.style.display='block';
  const r=ev.target.getBoundingClientRect();
  const vw=document.documentElement.clientWidth, vh=document.documentElement.clientHeight;
  pop.style.left=Math.max(8,Math.min(vw-pop.offsetWidth-10,r.left))+'px';
  /* caler pour que le panneau tienne entierement dans l'ecran */
  const ph=pop.offsetHeight;
  pop.style.top=Math.max(8,Math.min(vh-ph-10,r.bottom+8))+'px';
  popPreviewInit();
  /* bouton Lancer selectionne par defaut (Entree = lancer) */
  const go=pop.querySelector('.actions button.primary');
  if(go) go.focus({preventScroll:true});
}
function hidePop(){document.getElementById('pop').style.display='none';popCtx=null;}
/* taille du popup redimensionne a la poignee : memorisee et reappliquee
   (le redimensionnement CSS ecrit width/height en style inline) */
(function(){
  const pop=document.getElementById('pop');
  try{
    const sz=JSON.parse(localStorage.getItem('pf_pop_size')||'null');
    if(sz&&sz.w) pop.style.width=Math.min(sz.w,innerWidth-16)+'px';
    if(sz&&sz.h) pop.style.height=sz.h+'px';
  }catch(e){}
  /* fin d'un redimensionnement a la poignee = relachement de la souris */
  let last=pop.style.width+'|'+pop.style.height;
  document.addEventListener('mouseup',()=>{
    if(pop.style.display!=='block'||!pop.style.width) return;
    const cur=pop.style.width+'|'+pop.style.height;
    if(cur===last) return;
    last=cur;
    try{localStorage.setItem('pf_pop_size',JSON.stringify({
      w:parseInt(pop.style.width,10)||null,h:parseInt(pop.style.height,10)||null}));}catch(e){}
  });
})();
/* ---------- apercu "ce qui sera envoye" (meme code serveur que la generation) ---------- */
let _ppTimer=null,_ppSeq=0;
function popPreviewInit(){
  const sec=document.getElementById('popSendSec');
  if(!popCtx||!popCtx.stem){sec.style.display='none';return;}
  sec.style.display='';
  let closed=false;
  try{closed=localStorage.getItem('pf_send_closed')==='1';}catch(e){}
  document.getElementById('popSendBody').style.display=closed?'none':'';
  document.getElementById('popSendArrow').textContent=closed?'▸':'▾';
  /* regeneration "chaque style actif" : le prompt de l'artiste varie -> choisir lequel apercevoir */
  const sel=document.getElementById('popSendStyle');
  if(popCtx.kind==='perso'){
    sel.innerHTML=visStyles().map(st=>'<option value="'+st.key+'">'+_esc(st.label)+'</option>').join('');
    sel.style.display='';
  }else sel.style.display='none';
  document.getElementById('popSendBody').innerHTML='<div class="psdim">…</div>';
  popPreviewRefresh(true);
}
function popSendToggle(){
  const b=document.getElementById('popSendBody');
  const open=b.style.display==='none';
  b.style.display=open?'':'none';
  document.getElementById('popSendArrow').textContent=open?'▾':'▸';
  try{localStorage.setItem('pf_send_closed',open?'0':'1');}catch(e){}
}
function popPreviewRefresh(now){
  if(!popCtx||!popCtx.stem) return;
  clearTimeout(_ppTimer);
  _ppTimer=setTimeout(_popPreviewFetch,now?0:350);
}
async function _popPreviewFetch(){
  if(!popCtx||!popCtx.stem) return;
  const seq=++_ppSeq;
  const st=popCtx.kind==='perso'?document.getElementById('popSendStyle').value:popCtx.style;
  const posEl=document.getElementById('popPos');
  let r;
  try{
    r=await (await fetch('/api/prompt_preview',{method:'POST',body:JSON.stringify({
      style:st,stem:popCtx.stem,pos:posEl.value,neg:document.getElementById('popNeg').value,
      no_auto_tags:posEl.dataset.noauto==='1'})})).json();
  }catch(e){return;}
  if(seq!==_ppSeq||!popCtx) return; /* reponse perimee */
  const body=document.getElementById('popSendBody');
  if(r.error){body.innerHTML='<div class="psdim">'+_esc(r.error)+'</div>';return;}
  const P=r.parts||{};
  const toks=s=>(s||'').split(',').map(x=>x.trim()).filter(Boolean);
  const isCustom=(st==='_custom');
  const noauto=posEl.dataset.noauto==='1';
  /* source de chaque mot -> couleur (premiere source qui le revendique) */
  const src={};
  const claim=(s,c)=>{for(const t of toks(s)){const k=t.toLowerCase();if(!(k in src)) src[k]=c;}};
  claim(P.sex&&P.sex.pos,'ps-sex');claim(P.sex&&P.sex.neg,'ps-sex');
  claim(P.tags,'ps-tag');
  claim(P.framing&&P.framing.pos,'ps-fr');claim(P.framing&&P.framing.neg,'ps-fr');
  claim(P.gaze,'ps-gz');
  claim(P.words&&P.words.pos,'ps-wd');claim(P.words&&P.words.neg,'ps-wd');
  if(!isCustom){claim(posEl.value,'ps-x');claim(document.getElementById('popNeg').value,'ps-x');}
  const paint=s=>toks(s).map(t=>{const c=src[t.toLowerCase()];
    return c?'<span class="'+c+'">'+_esc(t)+'</span>':_esc(t);}).join(', ');
  const line=(cls,ico,lbl,pos,neg,note)=>'<div class="psrow"><span class="pslbl '+cls+'">'+ico+' '+lbl+'</span>'+
    '<span class="psval">'+(pos?'<span class="'+cls+'">'+_esc(pos)+'</span>':'<i class="psdim">—</i>')+
    (neg?' <span class="psneg">⊘ '+_esc(neg)+'</span>':'')+(note?' <span class="psdim">'+note+'</span>':'')+'</span></div>';
  const frMode={'auto-portrait':'(auto : buste)','auto-full':'(auto : plein pied)','auto-knees':'(auto : trois-quarts)',
    portrait:'(forcé : buste)',full:'(forcé : plein pied)',knees:'(forcé : trois-quarts)',
    none:'(aucune directive)',custom:'(custom)'}[(P.framing||{}).mode]||'';
  let h='<div class="pslist">';
  h+=line('ps-sex','⚥','Sexe',P.sex&&P.sex.pos,P.sex&&P.sex.neg);
  h+=line('ps-tag','🏷','Tags auto',noauto?'':P.tags,'',
    !P.tags_enabled?'(désactivés dans les Options)':noauto?'(repris dans le champ positif ci-dessus)':'');
  h+=line('ps-fr','🖼','Cadrage',P.framing&&P.framing.pos,P.framing&&P.framing.neg,frMode);
  h+=line('ps-gz','👁','Regard',P.gaze,'',P.gaze?'':'(aucune directive)');
  h+=line('ps-wd','👤','Mots du perso',P.words&&P.words.pos,P.words&&P.words.neg);
  if(!isCustom) h+=line('ps-x','✎','Tes ajouts',posEl.value.trim(),document.getElementById('popNeg').value.trim());
  h+='<div class="psrow"><span class="pslbl">🎨 '+(isCustom?'Prompt custom':'Artiste')+'</span>'+
    '<span class="psval psdim">'+(isCustom?'ton prompt (ou celui par défaut)':'préfixe qualité + prompt de l\'artiste + suffixe du jeu')+' — en gris ci-dessous</span></div>';
  h+='</div>';
  h+='<div class="pfrow"><span style="color:#8fd">positif final</span><button onclick="popSendCopy(\'pos\')" title="copier le prompt positif final">📋 copier</button></div>'+
    '<div class="popfull psfinal" id="popSendPos">'+paint(r.positive)+'</div>'+
    '<div class="pfrow"><span style="color:#f99">négatif final</span><button onclick="popSendCopy(\'neg\')" title="copier le prompt négatif final">📋 copier</button></div>'+
    '<div class="popfull psfinal" id="popSendNeg">'+paint(r.negative)+'</div>';
  body.innerHTML=h;
}
function popSendCopy(w){
  const el=document.getElementById(w==='neg'?'popSendNeg':'popSendPos');
  navigator.clipboard.writeText(el.textContent).then(()=>toast(T('📋 Prompt copié dans le presse-papiers'))).catch(()=>{});
}
/* section repliable "prompt complet" du popup Regenerer (lecture seule) */
function popFullToggle(){
  const b=document.getElementById('popFullBody');
  const open=b.style.display==='none';
  b.style.display=open?'':'none';
  document.getElementById('popFullArrow').textContent=open?'▾':'▸';
}
function popFullCopy(id){
  navigator.clipboard.writeText(document.getElementById(id).textContent)
    .then(()=>toast(T('📋 Prompt copié dans le presse-papiers')))
    .catch(()=>{});
}
/* planche contact avant/apres (Selection globale) */
async function contactSheet(){
  const items=[];
  for(const p of visiblePortraits()){
    const fc=finalChoice(p.stem);
    if(!fc||fc.none) continue;
    items.push(fc.original?{stem:p.stem,original:true}
                          :{stem:p.stem,style:fc.style,file:fc.file});
  }
  if(!items.length){toast(T('Aucune image choisie'));return;}
  toast('🖼 Génération de la planche contact ('+items.length+' persos)…');
  const r=await (await fetch('/api/contact_sheet',{method:'POST',
    body:JSON.stringify({items:items})})).json();
  if(r.ok) window.open('/contact_sheet.png?'+Date.now());
}

/* ---------- presets nommes (denoise/LoRA/ControlNet/mots, tous styles) ---------- */
function fillUserPresets(keep){
  const sel=document.getElementById('popPresetSel');
  const ps=(S.settings&&S.settings.user_presets)||{};
  sel.innerHTML='<option value="">—</option>'+
    Object.keys(ps).sort().map(n=>'<option value="'+_esc(n)+'">'+_esc(n)+'</option>').join('');
  sel.value=keep||'';
}
function applyUserPreset(name){
  const p=((S.settings&&S.settings.user_presets)||{})[name];
  if(!p) return;
  if(p.denoise!=null){document.getElementById('popDn').value=p.denoise;dnExplain();}
  if(p.lora_strength!=null) document.getElementById('popLora').value=p.lora_strength;
  if(p.cnet_strength!=null) document.getElementById('popCnet').value=p.cnet_strength;
  if(p.cnet_end!=null) document.getElementById('popCend').value=p.cnet_end;
  document.getElementById('popPos').value=p.pos||'';
  document.getElementById('popNeg').value=p.neg||'';
  delete document.getElementById('popPos').dataset.noauto; /* mots de preset = extras */
  /* application ponctuelle : ne pas memoriser dans le style par accident */
  document.getElementById('popMemo').checked=false;
  popPreviewRefresh(true);
}
async function saveUserPreset(){
  const name=(prompt(T('Nom du preset :'))||'').trim();
  if(!name) return;
  const ps=Object.assign({},(S.settings&&S.settings.user_presets)||{});
  ps[name]={denoise:+document.getElementById('popDn').value,
    lora_strength:+document.getElementById('popLora').value||null,
    cnet_strength:+document.getElementById('popCnet').value||null,
    cnet_end:+document.getElementById('popCend').value||null,
    pos:document.getElementById('popPos').value.trim(),
    neg:document.getElementById('popNeg').value.trim()};
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({user_presets:ps})});
  (S.settings=S.settings||{}).user_presets=ps;
  fillUserPresets(name);
  toast('💾 Preset « '+name+' » enregistré');
}
async function delUserPreset(){
  const sel=document.getElementById('popPresetSel');
  const name=sel.value;
  if(!name) return;
  if(!confirm(T('Supprimer le preset « '+name+' » ?'))) return;
  const ps=Object.assign({},(S.settings&&S.settings.user_presets)||{});
  delete ps[name];
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({user_presets:ps})});
  (S.settings=S.settings||{}).user_presets=ps;
  fillUserPresets();
}
/* enregistre les mots du personnage (vides = oubli) des la modification */
async function saveWords(){
  if(!popCtx||!popCtx.stem) return;
  const stem=popCtx.stem;
  const pos=document.getElementById('popWPos').value.trim();
  const neg=document.getElementById('popWNeg').value.trim();
  await fetch('/api/words',{method:'POST',body:JSON.stringify({stem:stem,pos:pos,neg:neg})});
  S.words=S.words||{};
  if(pos||neg) S.words[stem]={pos:pos,neg:neg}; else delete S.words[stem];
  toast('💾 Mots du personnage enregistrés — ajoutés à toutes ses futures générations');
  popPreviewRefresh(true);
}
/* case "meme seed" : reprendre / relacher la seed de l'image consultee */
function popSeedReuseToggle(){
  const ps=document.getElementById('popSeed');
  ps.value=document.getElementById('popSeedReuse').checked?(ps.dataset.imgseed||''):'';
}
/* fenetre deplacable par son titre */
let _popDrag=null;
document.getElementById('popTitle').addEventListener('mousedown',e=>{
  e.preventDefault();
  const p=document.getElementById('pop').getBoundingClientRect();
  _popDrag={dx:e.clientX-p.left,dy:e.clientY-p.top};
});
document.addEventListener('mousemove',e=>{
  if(!_popDrag) return;
  const pop=document.getElementById('pop');
  pop.style.left=Math.max(0,Math.min(Math.max(innerWidth,300)-100,e.clientX-_popDrag.dx))+'px';
  pop.style.top=Math.max(0,Math.min(Math.max(innerHeight,200)-40,e.clientY-_popDrag.dy))+'px';
});
document.addEventListener('mouseup',()=>{_popDrag=null;});
/* presets du panneau de generation */
let _ckptList=null,_popCkptCur=null;
async function fillPopCkpt(current){
  const sel=document.getElementById('popCkpt');
  if(current!==undefined) _popCkptCur=current;
  else current=sel.value||_popCkptCur; /* refiltre : garder le choix en cours */
  if(_ckptList===null){
    try{_ckptList=(await (await fetch('/api/checkpoints')).json()).checkpoints;}
    catch(e){_ckptList=[];}
  }
  const f=(document.getElementById('popCkptF').value||'').toLowerCase();
  sel.innerHTML='';
  const names=_ckptList.filter(c=>c.toLowerCase().includes(f));
  if(current&&!names.includes(current)) names.unshift(current);
  for(const c of names){
    const o=document.createElement('option');o.value=c;o.textContent=c;sel.appendChild(o);
  }
  if(current) sel.value=current;
}
function popPreset(kind){
  const stc=(popCtx&&S.styles.find(x=>x.key===popCtx.style))||{};
  if(kind==='boost'){
    document.getElementById('popDn').value=Math.max(0.75,+stc.denoise||0.7);
    document.getElementById('popLora').value=Math.min(1.2,(+stc.lora_strength||0.9)+0.1);
    document.getElementById('popCnet').value=0.35;
    document.getElementById('popCend').value=0.6;
  }else{
    document.getElementById('popDn').value=0.7;
    document.getElementById('popLora').value=0.9;
    document.getElementById('popCnet').value=0.5;
    document.getElementById('popCend').value=0.75;
  }
  dnExplain();
}
/* selecteur de quantite (1/3/5/10/25/50) : si la valeur demandee n'est pas
   dans la liste (ex: reglage "2 par defaut"), on l'ajoute a sa place */
function setPopQty(n){
  const sel=document.getElementById('popQty');
  n=Math.max(1,+n||1);
  if(![...sel.options].some(o=>+o.value===n)){
    const o=document.createElement('option');o.value=o.textContent=n;
    sel.insertBefore(o,[...sel.options].find(x=>+x.value>n)||null);
  }
  sel.value=n;
}
function dnExplain(){
  const v=+document.getElementById('popDn').value;
  document.getElementById('dnval').textContent=v.toFixed(2);
  let t;
  if(v<0.30) t='🪶 Retouche légère : quasi identique à l\'original, style à peine visible.';
  else if(v<0.45) t='🎨 Très fidèle : même portrait, seul le rendu / coup de pinceau change.';
  else if(v<0.60) t='⚖️ Équilibré : personnage bien reconnaissable, style clairement visible.';
  else if(v<0.75) t='🔥 Style prioritaire : le style de l\'artiste domine, légère réinterprétation du personnage.';
  else if(v<0.90) t='🌀 Réinterprétation forte : le personnage peut s\'éloigner de l\'original (garde la pose via ControlNet).';
  else t='🎲 Création quasi libre : ne garde que la silhouette approximative.';
  document.getElementById('dnexpl').textContent=t;
}
async function launchRegen(front){
  const n=+document.getElementById('popQty').value;
  /* retenir la quantite pour la prochaine ouverture de ce type de popup */
  try{
    const m=JSON.parse(localStorage.getItem('pf_last_qty')||'{}');
    m[(popCtx&&popCtx.kind)||'custom']=n;
    localStorage.setItem('pf_last_qty',JSON.stringify(m));
  }catch(e){}
  if(popCtx&&popCtx.kind==='perso'){
    /* ce perso dans chaque style actif, reglages propres a chaque style */
    const r=await (await fetch('/api/regen_perso',{method:'POST',body:JSON.stringify({
      stem:popCtx.stem,count:n,
      pos:document.getElementById('popPos').value,
      neg:document.getElementById('popNeg').value,
      front:!!front})})).json();
    hidePop();
    toast(r.queued+' générations mises en file ('+r.styles+' styles actifs)'+(front?' (prioritaires)':''));
    pollPending();
    return;
  }
  const params={
    denoise:+document.getElementById('popDn').value,
    lora_strength:+document.getElementById('popLora').value,
    cnet_strength:+document.getElementById('popCnet').value,
    cnet_end:+document.getElementById('popCend').value};
  if(document.getElementById('popMemo').checked){
    await fetch('/api/style_cfg',{method:'POST',body:JSON.stringify(
      Object.assign({style:popCtx.style},params))});
    const st=S.styles.find(x=>x.key===popCtx.style);
    if(st) Object.assign(st,params);
  }
  const isCustom=(popCtx.style==='_custom');
  const stc=S.styles.find(x=>x.key===popCtx.style)||{};
  const ck=document.getElementById('popCkpt').value;
  const body=Object.assign({style:popCtx.style,count:n,
    pos:document.getElementById('popPos').value,
    neg:document.getElementById('popNeg').value,
    checkpoint:isCustom?(ck||null):((ck&&ck!==stc.checkpoint)?ck:null),
    /* contour force pour cette generation (vide = qualification de l'image) */
    mask_mode:document.getElementById('popMask').value||null,
    lora_enabled:document.getElementById('popLoraOn')?document.getElementById('popLoraOn').checked:true},params);
  if(isCustom){
    body.lora=document.getElementById('popLoraSel')?document.getElementById('popLoraSel').value:'';
    body.source=document.getElementById('popSrc')?document.getElementById('popSrc').value:'';
    body.steps=+((document.getElementById('popSteps')||{}).value)||null;
    body.cfg=+((document.getElementById('popCfg')||{}).value)||null;
    _lastCustomCkpt=ck||_lastCustomCkpt;
    _lastCustomLora=body.lora;
  }
  let ep='/api/regen';
  /* generations en masse : filtres nom / type -> seulement les persos affiches */
  const bulkStems=()=>(kindFilter||nameFilter)
    ?S.portraits.filter(p=>passesNameKind(p.stem)).map(p=>p.stem):undefined;
  if(popCtx.kind==='missing'){ep='/api/regen_missing';body.sex=sexFilter||null;body.stems=bulkStems();}
  else if(popCtx.kind==='all'){ep='/api/regen_all';body.sex=sexFilter||null;body.stems=bulkStems();}
  else{
    body.stem=popCtx.stem;
    body.front=!!front;
    /* champ positif pre-rempli avec les tags de l'image : ne pas les
       reinjecter automatiquement en plus (ce que contient le champ fait foi) */
    body.no_auto_tags=document.getElementById('popPos').dataset.noauto==='1';
    const sd=document.getElementById('popSeed').value;
    if(sd!=='') body.seed=+sd;
  }
  const r=await (await fetch(ep,{method:'POST',body:JSON.stringify(body)})).json();
  hidePop();
  toast(r.queued+' générations mises en file'+(front?' (prioritaires)':''));
  pollPending();
}

/* ---------- selection finale (une image par perso, tous styles) ---------- */
function styleLabel(sk){
  if(sk==='__original__') return 'Texture originale';
  if(sk==='_custom') return '✨ Custom';
  const st=S.styles.find(s=>s.key===sk);return st?st.label:sk;
}
function customExists(){
  return Object.keys(S.variants).some(k=>k.startsWith('_custom/'));
}
/* colonnes des matrices : Custom (si presente) puis les artistes */
function colStyles(){
  return (customExists()?[{key:'_custom',label:'✨ Custom'}]:[]).concat(visStyles());
}
function badgeClass(n){
  if(n<=1) return 'vb1';
  if(n<=3) return 'vb2';
  if(n<=6) return 'vb3';
  if(n<=9) return 'vb4';
  return 'vb5';
}
function renderMix(){
  const c=document.getElementById('content');
  if((todoOnly||genOnly)&&!visiblePortraits().length){c.innerHTML=todoEmptyHtml();return;}
  /* stats : artistes les plus presents dans les choix globaux */
  const counts={};
  let totalSel=0;
  for(const p of visiblePortraits()){
    const fc=finalChoice(p.stem);
    if(fc&&!fc.none){counts[fc.style]=(counts[fc.style]||0)+1;totalSel++;}
  }
  const top=Object.entries(counts).sort((a,b)=>b[1]-a[1]);
  let h='<div class="mixstats">🏆 Artistes les plus sélectionnés ('+totalSel+' persos) : '+
    (top.length?top.map(([k,n])=>'<b>'+styleLabel(k)+'</b> × '+n).join(' · '):'aucune sélection')+
    ' <button onclick="contactSheet()" style="font-size:11px;padding:3px 8px;margin-left:10px" '+
    'title="génère une grande image : chaque personnage avec son original au-dessus de l\'image choisie (dans _selected/)">🖼 Planche contact</button></div>';
  h+='<div id="hscroll" class="hscroll"><div></div></div><div class="mwrap"><table class="matrix mixtbl'+((S.settings&&S.settings.show_stem_col)?'':' nostem')+'"><tr><th>Perso</th><th>Original</th><th data-tip="image qui sera exportée pour ce personnage">Choix</th>';
  for(const st of colStyles()) h+='<th class="mstyle" onclick="gotoStyle(\''+st.key+'\')" data-tip="clic gauche : ouvrir la vue Par style">'+st.label+
    (st.key==='_custom'?'':'<span class="mmenu" onclick="styleCtx(event,\''+st.key+'\')" data-tip="menu de l\'artiste : recherche d\'images, masquer">⋯</span>')+'</th>';
  h+='</tr>';
  for(const p of visiblePortraits()){
    const fc=finalChoice(p.stem);
    const isOrig=!!(fc&&fc.original);
    const isNone=!!(fc&&fc.none);
    h+='<tr><td class="mstem" onclick="verOpenAll(event,\''+p.stem+'\')" data-tip="clic gauche : toutes les versions de ce portrait">'+p.stem+'</td>';
    h+='<td class="'+(isOrig?'msel':'')+'"><div style="position:relative;display:inline-block">'+
      (isNone?'<span class="noneover" data-tip="aucun envoi pour ce personnage (choix explicite)">🚫</span>':'')+
      '<img class="oimg thumb" loading="lazy" src="/thumb/original/'+p.stem+'" '+
      'style="cursor:pointer" data-tip="'+p.stem+' — clic gauche : garder la texture ORIGINALE · re-clic : AUCUN envoi pour ce personnage · re-clic : retour au choix auto · clic droit : zoom" '+
      'onclick="mixOrigClick(\''+p.stem+'\')"></div></td>';
    h+=choiceCell(p.stem,fc);
    for(const st of colStyles()){
      const key=st.key+'/'+p.stem;
      const f=dispSelMix(key);
      if(f){
        const n=(S.variants[key]||[]).length;
        const isFinal=fc&&fc.style===st.key&&fc.file===f;
        h+='<td class="'+(isFinal?'msel':'')+'"><div style="position:relative;display:inline-block">'+
          (n>1?('<span class="vbadge '+badgeClass(n)+'" onclick="verOpen(event,\''+p.stem+'\',\''+st.key+'\')" data-tip="clic gauche : versions pour ce perso / cet artiste">'+n+'</span>'):'')+
          '<img class="thumb" loading="lazy" src="/thumb/var/'+key+'/'+f+'" '+
          'data-ref="'+key+'/'+f+'" '+
          'data-tip="clic gauche : choisir comme image globale (re-clic : retirer) · clic droit : menu regénération/custom" '+
          'onclick="mixSelect(\''+p.stem+'\',\''+st.key+'/'+f+'\')" '+
          'oncontextmenu="mixCtx(event,\''+p.stem+'\',\''+st.key+'\')">'+
          '</div></td>';
      }else{
        h+='<td><div class="mempty" data-tip="clic droit : menu de génération pour ce style" oncontextmenu="mixCtx(event,\''+p.stem+'\',\''+st.key+'\');return false">·</div></td>';
      }
    }
    h+='</tr>';
  }
  h+='</table></div>';
  c.innerHTML=h;
  measureMixSticky();
  setupMwrap();
  setTimeout(measureMixSticky,350); /* re-mesure apres stabilisation du layout */
}
/* clic sur l'Original en Selection globale : cycle a 3 etats
   (auto/vide) -> texture originale -> AUCUN envoi -> retour auto */
async function mixOrigClick(stem){
  const cur=S.final[stem];
  const nv=(cur==='__original__')?'__none__':(cur==='__none__')?null:'__original__';
  await fetch('/api/final',{method:'POST',body:JSON.stringify({stem:stem,ref:nv})});
  if(nv) S.final[stem]=nv; else delete S.final[stem];
  if(nv==='__none__') toast((S.game&&S.game.exporter)
    ?('🚫 Aucun envoi pour '+stem+' — sauté à l\'export et retiré du mod s\'il y était (re-clic : choix auto)')
    :('🚫 Aucun envoi pour '+stem+' — ce personnage sera sauté à l\'export (re-clic : choix auto)'));
  render();
}
async function mixSelect(stem,ref){
  const nv=(S.final[stem]===ref)?null:ref;
  await fetch('/api/final',{method:'POST',body:JSON.stringify({stem:stem,ref:nv})});
  if(nv) S.final[stem]=nv; else delete S.final[stem];
  render();
}
function mixCtx(ev,stem,sk){
  ev.preventDefault();ev.stopPropagation();
  const ctx=document.getElementById('ctx');
  ctx.innerHTML='';
  const items=[
    ['⟳ Regénération',async()=>{await fetch('/api/regen',{method:'POST',body:JSON.stringify({style:sk,stem:stem,count:(S.settings&&S.settings.regen_count)||2})});}],
    ['⚙ Custom',(e)=>{showPop(e,sk,stem);}],
    ['👤 Fiche de l\'artiste ('+styleLabel(sk)+')',()=>{gotoDetail(sk,stem);}]
  ];
  for(const [label,fn] of items){
    const b=document.createElement('button');b.textContent=label;
    b.onclick=(e)=>{hideCtx();fn(e);};
    ctx.appendChild(b);
  }
  ctx.style.display='flex';
  ctx.style.left=Math.min(window.innerWidth-240,ev.clientX)+'px';
  ctx.style.top=Math.min(window.innerHeight-160,ev.clientY)+'px';
}
function hideCtx(){const c=document.getElementById('ctx');if(c)c.style.display='none';}
/* menu d'un artiste (bouton ⋯ des en-tetes de colonnes) */
function styleCtx(ev,sk){
  ev.preventDefault();ev.stopPropagation();
  const ctx=document.getElementById('ctx');
  ctx.innerHTML='';
  const q=encodeURIComponent(styleLabel(sk)+' artwork');
  const items=[
    ['🔍 Google Images',()=>window.open('https://www.google.com/search?tbm=isch&q='+q,'_blank','noopener')],
    ['🔍 Yandex Images',()=>window.open('https://yandex.com/images/search?text='+q,'_blank','noopener')],
    ['🙈 Masquer cet artiste',()=>hideStyle(sk)]
  ];
  for(const [label,fn] of items){
    const b=document.createElement('button');b.textContent=label;
    b.onclick=()=>{hideCtx();fn();};
    ctx.appendChild(b);
  }
  ctx.style.display='flex';
  ctx.style.left=Math.min(window.innerWidth-240,ev.clientX)+'px';
  ctx.style.top=Math.min(window.innerHeight-160,ev.clientY)+'px';
}
async function hideStyle(sk){
  const hid=((S.settings&&S.settings.hidden_styles)||[]).slice();
  if(!hid.includes(sk)) hid.push(sk);
  (S.settings=S.settings||{}).hidden_styles=hid;
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({hidden_styles:hid})});
  buildStyleSel();
  render();
  toast(T('🙈 Artiste masqué — réaffichable dans Options > Artistes'));
}

/* ---------- options de l'app ---------- */
function optOpen(){
  const s=S.settings||{};
  document.getElementById('optStemCol').checked=!!s.show_stem_col;
  document.getElementById('optRegenCount').value=s.regen_count||2;
  document.getElementById('optCustomCount').value=s.custom_count||5;
  document.getElementById('optGenAll').value=s.gen_all_count||2;
  document.getElementById('optPackDir').value=(S.game&&S.game.pack_dir)||'';
  /* jeu a exporteur externe (mod) : dossier load + nom du mod a la place du pack */
  const ex=S.game&&S.game.exporter;
  document.getElementById('optPackRow').style.display=ex?'none':'';
  document.getElementById('optModRow').style.display=ex?'':'none';
  document.getElementById('optModLoad').value=(ex&&ex.load_dir)||'';
  document.getElementById('optModName').value=(ex&&ex.mod_name)||'';
  document.getElementById('optModDest').textContent=(S.game&&S.game.destination)||'';
  document.getElementById('optComfy').value=s.comfy_url||'';
  document.getElementById('optCivitai').value=s.civitai_api_key||'';
  document.getElementById('optGenSteps').value=s.gen_steps||'';
  document.getElementById('optGenSize').value=s.gen_size||'';
  document.getElementById('optSampler').value=(s.gen_sampler&&s.gen_scheduler)?(s.gen_sampler+'|'+s.gen_scheduler):'';
  document.getElementById('optCfgPony').value=s.cfg_pony||'';
  document.getElementById('optCfgIl').value=s.cfg_illustrious||'';
  document.getElementById('optCnetType').value=s.cnet_type||'canny';
  document.getElementById('optResize').checked=(s.resize_export!==false);
  document.getElementById('optWall').value=(s.wall_size===0)?0:(s.wall_size||100);
  document.getElementById('optAutoTags').checked=(s.use_auto_tags!==false);
  document.getElementById('optTagThr').value=s.tag_threshold||0.35;
  document.getElementById('optAntiHalo').checked=(s.anti_halo!==false);
  document.getElementById('optNotify').checked=!!s.notify_done;
  document.getElementById('optLang').value=s.lang||'fr';
  document.getElementById('optBackup').checked=(s.pack_backup!==false);
  document.getElementById('optPPrefix').value=(S.defaults&&S.defaults.pony_prefix)||'';
  document.getElementById('optPNeg').value=(S.defaults&&S.defaults.pony_negative)||'';
  document.getElementById('optIPrefix').value=(S.defaults&&S.defaults.il_prefix)||'';
  document.getElementById('optINeg').value=(S.defaults&&S.defaults.il_negative)||'';
  document.getElementById('optSuffix').value=(S.defaults&&S.defaults.suffix)||'';
  document.getElementById('optGameSuffix').value=(S.game&&S.game.suffix)||'';
  document.getElementById('optGameMask').value=gameMaskDefault();
  document.getElementById('optGameSuffix').placeholder=(S.defaults&&S.defaults.suffix)||'';
  fillCheckpoints();
  document.getElementById('optThumb').value=s.thumb_size||'moyennes';
  const useStyleDn=(s.default_denoise===null||s.default_denoise===undefined);
  document.getElementById('optDnStyle').checked=useStyleDn;
  document.getElementById('optDnRow').style.display=useStyleDn?'none':'';
  if(!useStyleDn){document.getElementById('optDn').value=s.default_denoise;
    document.getElementById('optDnVal').textContent=(+s.default_denoise).toFixed(2);}
  fillOptStyles();
  document.getElementById('optpop').style.display='block';
}
/* liste des artistes des Options, dans l'ordre courant ; en mode custom,
   chaque ligne se deplace par glisser-deposer (poignee ⠿) */
function fillOptStyles(){
  const s=S.settings||{};
  const hid=s.hidden_styles||[];
  const custom=s.styles_sort==='custom';
  document.getElementById('optStylesSort').value=custom?'custom':'name';
  const box=document.getElementById('optStyles');
  box.innerHTML='';
  box.classList.toggle('dnd',custom);
  for(const st of sortedStyles()){
    const l=document.createElement('label');
    l.innerHTML=(custom?'<span class="ohandle" title="glisser pour déplacer">⠿</span>':'')+
      '<input type="checkbox" '+(hid.includes(st.key)?'':'checked')+'> '+_esc(st.label)+
      ' <a href="#" class="gotoStyleLnk" title="ouvrir la fiche dans Par style">fiche&nbsp;→</a>';
    l.querySelector('input').onchange=optSave;
    l.querySelector('a').onclick=(e)=>{e.preventDefault();e.stopPropagation();optClose();gotoStyle(st.key);};
    l.dataset.key=st.key;
    if(custom){
      l.draggable=true;
      l.ondragstart=e=>{l.classList.add('odrag');e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',st.key);};
      l.ondragend=()=>{l.classList.remove('odrag');for(const x of box.querySelectorAll('.odover')) x.classList.remove('odover');};
      l.ondragover=e=>{e.preventDefault();l.classList.add('odover');};
      l.ondragleave=()=>l.classList.remove('odover');
      l.ondrop=e=>{
        e.preventDefault();l.classList.remove('odover');
        const src=box.querySelector('label[data-key="'+CSS.escape(e.dataTransfer.getData('text/plain'))+'"]');
        if(!src||src===l) return;
        /* vers le bas : apres la cible ; vers le haut : avant */
        const labels=[...box.children];
        if(labels.indexOf(src)<labels.indexOf(l)) l.after(src); else l.before(src);
        optStylesOrderSave();
      };
    }
    box.appendChild(l);
  }
}
async function optStylesOrderSave(){
  const order=[...document.querySelectorAll('#optStyles label')].map(l=>l.dataset.key);
  Object.assign(S.settings=S.settings||{},{styles_sort:'custom',styles_order:order});
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({styles_sort:'custom',styles_order:order})});
  buildStyleSel();render();
}
async function optStylesSortChange(v){
  const s=S.settings=S.settings||{};
  s.styles_sort=v;
  /* premier passage en custom : l'ordre affiche (alphabetique) sert de base */
  if(v==='custom'&&!(s.styles_order||[]).length) s.styles_order=sortedStyles().map(st=>st.key);
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({styles_sort:v,styles_order:s.styles_order||[]})});
  fillOptStyles();buildStyleSel();render();
}
function optClose(){document.getElementById('optpop').style.display='none';}
/* retire du jeu toutes les textures installees par l'app */
async function removeInstalled(){
  if(!confirm(T('Retirer du jeu TOUTES les textures installées par l\'app ?\nLe jeu retrouve ses textures natives (les backups du pack sont remis en place).\nTu peux les réinstaller à tout moment avec Exporter.'))) return;
  waitShow('Retrait des textures du jeu…');
  let r;
  try{ r=await (await fetch('/api/remove_installed',{method:'POST',body:'{}'})).json(); }
  catch(e){ waitHide(); toast('❌ Erreur pendant le retrait'); return; }
  waitHide();
  if(!r.pack_found){toast(T('Répertoire du pack introuvable — vérifie le chemin dans les options'));return;}
  let msg='🗑 '+r.removed+' textures retirées du jeu';
  if(r.restored_backups) msg+=' ('+r.restored_backups+' backups du pack remis en place)';
  if(r.mod) msg+=' — mod reconstruit';
  toast(msg);
}
/* suffixe de prompt propre au jeu courant (vide = suffixe commun) */
async function gameSuffixSave(){
  const v=document.getElementById('optGameSuffix').value.trim();
  await fetch('/api/game_suffix',{method:'POST',body:JSON.stringify({suffix:v})});
  if(S.game) S.game.suffix=v||undefined;
  toast(v?T('💾 Suffixe du jeu enregistré'):T('💾 Suffixe du jeu retiré (suffixe commun)'));
}
/* changement de langue : enregistre puis recharge (toute l'UI est retraduite) */
async function optLangChange(){
  const v=document.getElementById('optLang').value;
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({lang:v})});
  location.reload();
}
/* case "notification Windows" : demande la permission navigateur a l'activation */
async function optNotifyToggle(){
  const cb=document.getElementById('optNotify');
  if(cb.checked&&'Notification' in window&&Notification.permission!=='granted'){
    const p=await Notification.requestPermission();
    if(p!=='granted'){cb.checked=false;toast('⚠ Notifications refusées par le navigateur');}
  }
  optSave();
}
function optTab(t){
  for(const k of ['G','I','N','P','A','C','K']){
    document.getElementById('osec'+k).style.display=(k===t)?'':'none';
    document.getElementById('ot'+k).className=(k===t)?'on':'';
  }
}
/* Options > Interface : colonne Perso (masquee par defaut, le nom est dans
   l'infobulle de l'image Original) */
async function optStemColToggle(){
  const v=document.getElementById('optStemCol').checked;
  (S.settings=S.settings||{}).show_stem_col=v;
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({show_stem_col:v})});
  render();
}
async function optSave(){
  const rc=Math.max(1,Math.min(10,+document.getElementById('optRegenCount').value||2));
  const cc=Math.max(1,Math.min(10,+document.getElementById('optCustomCount').value||5));
  const hid=[...document.querySelectorAll('#optStyles label')]
    .filter(l=>!l.querySelector('input').checked).map(l=>l.dataset.key);
  const pd=document.getElementById('optPackDir').value.trim();
  const cu=document.getElementById('optComfy').value.trim();
  const useStyleDn=document.getElementById('optDnStyle').checked;
  document.getElementById('optDnRow').style.display=useStyleDn?'none':'';
  const dn=useStyleDn?null:+document.getElementById('optDn').value;
  const ga=Math.max(1,Math.min(10,+document.getElementById('optGenAll').value||2));
  const payload={regen_count:rc,custom_count:cc,gen_all_count:ga,hidden_styles:hid,
    comfy_url:cu,
    thumb_size:document.getElementById('optThumb').value,default_denoise:dn,
    civitai_api_key:document.getElementById('optCivitai').value.trim(),
    gen_steps:+document.getElementById('optGenSteps').value||null,
    gen_size:+document.getElementById('optGenSize').value||null,
    gen_sampler:(document.getElementById('optSampler').value.split('|')[0])||'',
    gen_scheduler:(document.getElementById('optSampler').value.split('|')[1])||'',
    cfg_pony:+document.getElementById('optCfgPony').value||null,
    cfg_illustrious:+document.getElementById('optCfgIl').value||null,
    checkpoint_pony:document.getElementById('optCkptPony').value||'',
    checkpoint_illustrious:document.getElementById('optCkptIl').value||'',
    cnet_type:document.getElementById('optCnetType').value||'canny',
    resize_export:document.getElementById('optResize').checked,
    wall_size:(v=>v===0?0:Math.max(1,Math.min(20000,v||100)))(+document.getElementById('optWall').value),
    use_auto_tags:document.getElementById('optAutoTags').checked,
    tag_threshold:+document.getElementById('optTagThr').value||0.35,
    anti_halo:document.getElementById('optAntiHalo').checked,
    notify_done:document.getElementById('optNotify').checked,
    pack_backup:document.getElementById('optBackup').checked};
  await fetch('/api/settings',{method:'POST',body:JSON.stringify(payload)});
  S.settings=Object.assign(S.settings||{},payload);
  if(S.game&&pd!==(S.game.pack_dir||'')){
    await fetch('/api/game_pack',{method:'POST',body:JSON.stringify({pack_dir:pd})});
    S.game.pack_dir=pd;
  }
  const ex=S.game&&S.game.exporter;
  if(ex){
    const ld=document.getElementById('optModLoad').value.trim();
    const mn=document.getElementById('optModName').value.trim();
    if(ld!==(ex.load_dir||'')||mn!==(ex.mod_name||'')){
      const r=await (await fetch('/api/game_pack',{method:'POST',body:JSON.stringify({load_dir:ld,mod_name:mn})})).json();
      ex.load_dir=ld; ex.mod_name=mn;
      if(r.destination){S.game.destination=r.destination;document.getElementById('optModDest').textContent=r.destination;}
    }
  }
  await refresh();
  applyThumbSize(); buildStyleSel(); render();
}
async function fillCheckpoints(){
  try{
    if(_ckptList===null)
      _ckptList=(await (await fetch('/api/checkpoints')).json()).checkpoints;
    const s=S.settings||{};
    for(const [id,cur] of [['optCkptPony',s.checkpoint_pony],['optCkptIl',s.checkpoint_illustrious]]){
      const sel=document.getElementById(id);
      const keep=sel.value||cur||'';
      const f=(document.getElementById(id+'F').value||'').toLowerCase();
      sel.innerHTML='<option value="">défaut (styles.json)</option>';
      const names=_ckptList.filter(c=>c.toLowerCase().includes(f));
      if(keep&&!names.includes(keep)) names.unshift(keep);
      for(const c of names){
        const o=document.createElement('option');o.value=c;o.textContent=c;sel.appendChild(o);
      }
      sel.value=keep;
    }
  }catch(e){}
}
async function defSave(){
  const payload={
    pony_prefix:document.getElementById('optPPrefix').value,
    pony_negative:document.getElementById('optPNeg').value,
    il_prefix:document.getElementById('optIPrefix').value,
    il_negative:document.getElementById('optINeg').value,
    suffix:document.getElementById('optSuffix').value};
  await fetch('/api/defaults_cfg',{method:'POST',body:JSON.stringify(payload)});
  S.defaults=payload;
  toast('Prompts de base enregistrés');
}
let qPaused=false;
async function queueCtl(action){
  const r=await (await fetch('/api/queue_ctl',{method:'POST',body:JSON.stringify({action:action})})).json();
  qPaused=r.paused;
  if(action==='clear') toast('File d\'attente vidée');
}
async function openDir(which){
  await fetch('/api/open_dir',{method:'POST',body:JSON.stringify({which:which})});
}
function applyThumbSize(){
  const sz=(S.settings&&S.settings.thumb_size)||'moyennes';
  const map={petites:[120,76],moyennes:[170,104],grandes:[230,140]};
  const [c,m]=map[sz]||map.moyennes;
  document.documentElement.style.setProperty('--cell',c+'px');
  document.documentElement.style.setProperty('--mcell',m+'px');
}
async function restoreOriginals(){
  waitShow('Restauration des originaux…');
  let r;
  try{ r=await (await fetch('/api/restore_originals',{method:'POST'})).json(); }
  catch(e){ waitHide(); toast('❌ Erreur pendant la restauration'); return; }
  waitHide();
  alert(T(r.mod?(r.restored+' portraits d\'origine restaurés dans le mod'+(r.mod.ok?', mod reconstruit':' — ❌ reconstruction du mod échouée')):r.pack_found?(r.restored+' portraits d\'origine restaurés dans le pack'):'Répertoire du pack introuvable — vérifie le chemin dans les options'));
}
document.addEventListener('click',e=>{
  if(!e.target.closest('#ctx'))hideCtx();
  /* options : clic en dehors = fermeture (les champs sauvegardent au blur) */
  const op=document.getElementById('optpop');
  if(op.style.display==='block'&&!e.target.closest('#optpop')&&!e.target.closest('#btnOpt'))
    optClose();
});

function verOpen(ev,stem,sk){
  ev.stopPropagation();
  verNavHide();
  const key=sk+'/'+stem;
  const files=S.variants[key]||[];
  const cur=dispSelMix(key);
  let h='<h3><a href="#" onclick="event.preventDefault();verClose();gotoDetail(\''+sk+'\',\''+stem+'\')" data-tip="clic gauche : ouvrir la fiche de l\'artiste sur ce personnage">'+styleLabel(sk)+'</a> — versions de ce personnage</h3>'+vrowOpen(files.length+1);
  h+='<div class="vcell vorigcell" data-tip="texture originale · clic droit : zoom"><img class="thumb" loading="lazy" src="/img/original/'+stem+'"><div class="vtag">original</div></div>';
  for(const f of files){
    h+='<div class="vcell'+(f===cur?' on':'')+'" data-ref="'+key+'/'+f+'" data-tip="clic gauche : choisir la version pour ce style · clic droit : zoom" onclick="verPick(\''+key+'\',\''+f+'\')">'+
      '<button class="vdel" title="supprimer" onclick="verDel(event,\''+key+'\',\''+f+'\',this)">✕ Supprimer</button>'+
      '<img class="thumb" loading="lazy" src="/img/var/'+key+'/'+f+'"></div>';
  }
  h+='</div>';
  document.getElementById('verpop').innerHTML=h;
  document.getElementById('verpop').classList.remove('compact');
  document.getElementById('verpop').style.display='block';
  document.getElementById('verpopbg').style.display='block';
}
/* taille des vignettes d'une rangee : la ligne occupe toute la largeur ;
   si les vignettes descendraient sous ~170px, retour a la ligne avec des
   colonnes equilibrees, chaque ligne remplissant la largeur */
function vrowStyle(nImages){
  const avail=window.innerWidth*0.95-70;
  const unit=14; /* gap + bordures autour de chaque vignette */
  const maxCols=Math.max(1,Math.floor(avail/(170+unit)));
  const rows=Math.ceil(nImages/maxCols);
  const cols=Math.ceil(nImages/rows);
  const sz=Math.max(85,Math.min(300,Math.floor(avail/cols)-unit));
  return (rows>1?'class-wrap ':'')+'style="--vsz:'+sz+'px"';
}
function vrowOpen(nImages){
  const s=vrowStyle(nImages);
  return '<div class="vrow'+(s.startsWith('class-wrap')?' wrap':'')+'" '+s.replace('class-wrap ','')+'>';
}
/* si l'image globale EXPLICITE du perso est dans le meme groupe (style),
   elle suit la nouvelle selection */
async function syncGlobalWithSelection(stem,styleKey,newFile){
  if(!newFile) return;
  const ref=S.final[stem];
  if(!ref||ref==='__original__'||ref==='__none__') return;
  const [sk]=ref.split(/\/(.+)/);
  if(sk!==styleKey) return;
  const nv=styleKey+'/'+newFile;
  if(ref===nv) return;
  await fetch('/api/final',{method:'POST',body:JSON.stringify({stem:stem,ref:nv})});
  S.final[stem]=nv;
}
async function verPick(key,f){
  await fetch('/api/select',{method:'POST',body:JSON.stringify({key:key,file:f})});
  S.selections[key]=f;
  const parts=key.split(/\/(.+)/);
  if(mode==='mix'){
    /* en Selection globale : ce choix devient aussi l'image globale du perso */
    const fullref=parts[0]+'/'+f;
    await fetch('/api/final',{method:'POST',body:JSON.stringify({stem:parts[1],ref:fullref})});
    S.final[parts[1]]=fullref;
  }else{
    await syncGlobalWithSelection(parts[1],parts[0],f);
  }
  verClose(); render();
}
function verClose(){
  const vp=document.getElementById('verpop');
  vp.style.display='none'; vp.classList.remove('compact');
  document.getElementById('verpopbg').style.display='none';
  verNavHide();
  render();
}
/* navigation entre portraits dans la pop-in "toutes les versions" */
let verAllStem=null;
function verNavHide(){
  verAllStem=null;
  document.getElementById('vnavL').style.display='none';
  document.getElementById('vnavR').style.display='none';
}
function verAllList(){
  return visiblePortraits().map(p=>p.stem)
    .filter(s=>visStyles().some(st=>(S.variants[st.key+'/'+s]||[]).length));
}
function verNav(dir){
  const list=verAllList();
  const i=list.indexOf(verAllStem)+dir;
  if(i<0||i>=list.length) return;
  verOpenAll(null,list[i]);
}
function verNavUpdate(){
  const list=verAllList();
  const i=list.indexOf(verAllStem);
  const L=document.getElementById('vnavL'),R=document.getElementById('vnavR');
  L.style.display='flex';R.style.display='flex';
  L.disabled=(i<=0);
  R.disabled=(i<0||i>=list.length-1);
}

/* toutes les versions d'un portrait, groupees par artiste — un choix par style */
function verOpenAll(ev,stem){
  if(ev) ev.stopPropagation();
  verAllStem=stem;
  let h='<h3>Toutes les versions — '+stem+' <span style="font-size:12px;color:#9ab;font-weight:normal">(clic = sélectionner pour ce style, re-clic = désélectionner)</span> '+
    '<button style="margin-left:14px;font-size:12px;padding:6px 12px" '+
    'onclick="event.stopPropagation();showPop(event,null,\''+stem+'\',\'perso\')" '+
    'title="mettre en file X générations de ce personnage dans chacun des styles actifs (réglages propres à chaque style)">⚙ Regénérer chaque style actif…</button></h3>';
  h+='<div id="vglobrow">'+verGlobRowHtml(stem)+'</div>';
  for(const st of visStyles()){
    const key=st.key+'/'+stem;
    const files=S.variants[key]||[];
    if(!files.length) continue;
    h+='<div class="vsty"><a href="#" onclick="event.preventDefault();verClose();gotoDetail(\''+st.key+'\',\''+stem+'\')" data-tip="clic gauche : ouvrir la fiche de l\'artiste sur ce personnage">'+st.label+'</a></div>'+vrowOpen(files.length+1);
    h+='<div class="vcell vorigcell" data-tip="texture originale · clic droit : zoom"><img class="thumb" loading="lazy" src="/img/original/'+stem+'"><div class="vtag">original</div></div>';
    for(const f of files){
      h+='<div class="vcell'+(effSel(key)===f?' on':'')+'" data-ref="'+key+'/'+f+'" data-tip="clic gauche : sélectionner pour ce style (re-clic : désélectionner) · clic droit : zoom" onclick="verPickAll(\''+key+'\',\''+f+'\',this)">'+
        '<div class="vbtns">'+
        '<button class="vglob" title="définir comme image globale du personnage (re-clic : retirer)" onclick="verSetGlobal(event,\''+key+'\',\''+f+'\')">★</button>'+
        '<button class="vregen" title="regénérer avec les paramètres de cette image (ou custom si l\'image n\'en a pas)" onclick="verRegen(event,\''+key+'\',\''+f+'\')">⟳ Regénérer</button>'+
        '<button class="vdel" title="supprimer" onclick="verDel(event,\''+key+'\',\''+f+'\',this)">✕ Supprimer</button>'+
        '</div>'+
        '<img class="thumb" loading="lazy" src="/img/var/'+key+'/'+f+'"></div>';
    }
    h+='</div>';
  }
  h+='<div style="display:flex;justify-content:flex-end;margin-top:10px"><button onclick="verClose()">Fermer</button></div>';
  const vp=document.getElementById('verpop');
  vp.innerHTML=h; vp.classList.remove('compact');
  vp.style.display='block';
  vp.scrollTop=0;
  document.getElementById('verpopbg').style.display='block';
  verNavUpdate();
}
/* un seul rechargement complet de l'etat apres une serie de suppressions
   (au lieu d'un /api/state lourd par image) */
let _delRefreshT=null;
function scheduleRefreshAfterDelete(){
  clearTimeout(_delRefreshT);
  _delRefreshT=setTimeout(async()=>{try{await refresh();render();}catch(e){}},800);
}
async function verDel(ev,key,f,btn){
  ev.stopPropagation();ev.preventDefault();
  const [sk,stem]=key.split(/\/(.+)/);
  /* comme la visionneuse : la vignette disparait IMMEDIATEMENT, la
     suppression part en arriere-plan (deleteVariant lit l'etat de selection
     avant toute modification locale) */
  const pending=deleteVariant(sk,stem,f);
  const cell=btn.closest('.vcell');
  const row=cell.parentElement;
  cell.remove();
  if(!row.children.length){
    const sty=row.previousElementSibling;
    if(sty&&sty.classList.contains('vsty')) sty.remove();
    row.remove();
  }
  const local=S.variants[key];
  if(local){
    const i=local.indexOf(f);
    if(i>=0) local.splice(i,1);
    if(!local.length) delete S.variants[key];
  }
  if(S.selections[key]===f) S.selections[key]=null;
  const g=document.getElementById('vglobrow');
  if(g&&verAllStem) g.innerHTML=verGlobRowHtml(verAllStem);
  try{await pending;}catch(e){toast(T('❌ Suppression impossible'));}
  scheduleRefreshAfterDelete();
}
async function verPickAll(key,f,el){
  const nv=(S.selections[key]===f)?null:f;
  await fetch('/api/select',{method:'POST',body:JSON.stringify({key:key,file:nv})});
  S.selections[key]=nv;
  const row=el.parentElement;
  for(const c of row.children) c.classList.remove('on');
  if(nv) el.classList.add('on');
  const [sk,stem]=key.split(/\/(.+)/);
  await syncGlobalWithSelection(stem,sk,nv);
  /* la selection peut changer l'image globale (choix auto ou suivi) : rafraichir la 1re ligne */
  const g=document.getElementById('vglobrow');
  if(g&&verAllStem) g.innerHTML=verGlobRowHtml(verAllStem);
}
/* premiere ligne de la pop-in "toutes les versions" : l'image globale */
function verGlobRowHtml(stem){
  const fc=finalChoice(stem);
  if(!fc) return '';
  if(fc.none) return '<div class="vsty">🚫 Aucun envoi pour ce personnage (choix explicite)</div>';
  const src=fc.original?('/img/original/'+stem):('/img/var/'+fc.style+'/'+stem+'/'+fc.file);
  const lbl=fc.original?'texture originale':styleLabel(fc.style)+(fc.explicit?'':' (auto)');
  return '<div class="vsty">★ Image globale — '+lbl+'</div>'+
    '<div class="vrow" style="--vsz:170px"><div class="vcell vorigcell"'+
    (fc.original?'':' data-ref="'+fc.style+'/'+stem+'/'+fc.file+'"')+
    ' data-tip="image exportée pour ce personnage · clic droit : zoom">'+
    '<img class="thumb" loading="lazy" src="'+src+'"><div class="vtag">globale</div></div></div>';
}

/* ---------- progression de la generation ---------- */
function renderProg(){
  const c=document.getElementById('content');
  c.innerHTML='<div class="progwrap">'+
    '<div id="progHealth" class="pghealth">🩺 …</div>'+
    '<div id="progQueue" class="progq">chargement…</div>'+
    '<h3 class="progh">Dernières images générées <span style="font-size:12px;color:#9ab;font-weight:normal">(clic = fiche du perso, clic droit = zoom)</span> '+
    '<button onclick="openDir(\'stylized\')" style="font-size:12px;padding:5px 10px" title="ouvrir le répertoire des images générées dans l\'explorateur">📂 Ouvrir le dossier des images</button>'+
    wallLimitCtlHtml()+'<span id="wallCount" class="wallcnt"></span></h3>'+
    '<div id="progWall" class="progwall"></div></div>';
  _progWallKey='';
  progUpdate();
  progHealth();
}
/* nombre d'images du mur Generation (reglage wall_size, 100 par defaut, 0 = tout) */
function wallSize(){
  const v=S&&S.settings?S.settings.wall_size:100;
  return (v===0)?0:(+v>0?+v:100);
}
function wallLimitCtlHtml(){
  const v=wallSize();
  const preset=[50,100,200,500,0];
  const isCustom=!preset.includes(v);
  return '<span class="walllim" title="nombre d\'images affichées dans le mur (les plus récentes d\'abord)">Afficher : '+
    '<select onchange="wallLimitSelect(this.value)">'+
    preset.map(n=>'<option value="'+n+'"'+(!isCustom&&v===n?' selected':'')+'>'+(n?n:'tout')+'</option>').join('')+
    '<option value="custom"'+(isCustom?' selected':'')+'>custom…</option></select>'+
    '<input id="wallLimCustom" type="number" min="1" step="10" value="'+(isCustom?v:'')+'" placeholder="ex: 150" '+
    'style="display:'+(isCustom?'inline-block':'none')+'" onchange="wallLimitSet(this.value)"></span>';
}
function wallLimitSelect(v){
  if(v==='custom'){
    const inp=document.getElementById('wallLimCustom');
    inp.style.display='inline-block';inp.focus();
    return;
  }
  wallLimitSet(v);
}
async function wallLimitSet(v){
  if(String(v).trim()==='') return;
  const n=Math.max(0,parseInt(v,10)||0);
  if(n===0&&String(v).trim()!=='0') return;
  (S.settings=S.settings||{}).wall_size=n;
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({wall_size:n})});
  _progWallKey='';
  progUpdate();
}
/* volet sante : etat ComfyUI, VRAM, temps moyens par style, caches */
async function progHealth(){
  const el=document.getElementById('progHealth');
  if(!el) return;
  try{
    const h=await (await fetch('/api/health')).json();
    const mb=x=>x==null?'?':(x/1048576).toFixed(0)+' Mo';
    const vr=(h.vram&&h.vram.total)?('VRAM '+mb(h.vram.total-h.vram.free)+' / '+mb(h.vram.total)):'';
    const avg=Object.entries(h.style_avg||{}).sort((a,b)=>b[1]-a[1]).slice(0,8)
      .map(([k,v])=>styleLabel(k)+' '+fmtDur(v)).join(' · ');
    el.innerHTML='<b>🩺 Santé</b> — ComfyUI : '+
      (h.comfy_alive?'<span style="color:#4c4">en ligne</span>':'<span style="color:#f66">hors ligne</span>')+
      (h.device?' · '+_esc(h.device):'')+(vr?' · '+vr:'')+
      ' · miniatures : '+mb(h.thumbs_bytes)+
      ' <a href="#" onclick="thumbCleanup(event)" title="supprimer les miniatures dont la source a disparu">purger</a>'+
      ' · corbeille : '+mb(h.trash_bytes)+
      ' <a href="#" onclick="progHealth();return false" title="actualiser">⟳</a>'+
      (avg?('<br><span style="color:#9ab;font-size:11px">temps moyen (session) : '+avg+'</span>'):'');
  }catch(e){el.textContent='🩺 indisponible';}
}
async function thumbCleanup(ev){
  ev.preventDefault();
  const r=await (await fetch('/api/thumb_cleanup',{method:'POST',body:'{}'})).json();
  toast('🧹 '+r.removed+' miniatures orphelines supprimées ('+(r.freed/1048576).toFixed(1)+' Mo)');
  progHealth();
}
let _progWallKey='',_qjDragging=false,_qjLastHtml='';
/* actions sur un job precis de la file */
function qjDragStart(ev){
  _qjDragging=true;
  ev.dataTransfer.setData('text/plain',ev.currentTarget.dataset.jid);
}
async function qjDrop(ev){
  ev.preventDefault();ev.stopPropagation();
  _qjDragging=false;
  const src=+ev.dataTransfer.getData('text/plain');
  const dst=+ev.currentTarget.dataset.jid;
  if(!src||src===dst) return;
  await fetch('/api/queue_edit',{method:'POST',body:JSON.stringify({op:'move',id:src,before_id:dst})});
  progUpdate();
}
async function qjEdit(ev,id,op){
  ev.preventDefault();ev.stopPropagation();
  await fetch('/api/queue_edit',{method:'POST',body:JSON.stringify({op:op,id:id})});
  progUpdate();
}
async function progUpdate(){
  if(mode!=='prog') return;
  try{
    const q=await (await fetch('/api/queue')).json();
    let h='';
    if(q.current){
      h+='<div class="pgcur">⚙ En cours : <b>'+q.current+'</b> ⏱'+fmtDur(q.elapsed||0)+
        (q.avg?(' / ~'+fmtDur(q.avg)):'')+'</div>';
    }else if(q.paused&&q.pending){
      /* file en pause : le dire clairement (restauree apres redemarrage,
         mise en pause apres des echecs, ou ComfyUI injoignable) */
      h+='<div class="pgcur pgpaused">⏸ File en <b>PAUSE</b> — '+q.pending+' génération(s) en attente'+
        (q.auto_paused?' · ComfyUI injoignable : reprise automatique dès qu\'il répond'
                      :' <button class="primary" onclick="queueCtl(\'resume\').then(progUpdate)">▶ Reprendre</button>')+'</div>';
    }else{
      h+='<div class="pgcur" style="color:#9ab">Aucune génération en cours</div>';
    }
    if(q.batch_total&&(q.pending||q.current)){
      const pct=Math.round(100*q.batch_done/q.batch_total);
      h+='<div class="pgbarwrap"><div class="pgbar" style="width:'+pct+'%"></div></div>'+
        '<div>Lot : '+q.batch_done+'/'+q.batch_total+' ('+pct+'%)'+
        (q.avg?(' — reste ~'+fmtDur(q.pending*q.avg+(q.current?Math.max(5,q.avg-(q.elapsed||0)):0))):'')+'</div>';
    }
    const pby=q.pending_by_style||{};
    if(Object.keys(pby).length){
      h+='<div class="pgpend">En attente : '+
        Object.entries(pby).map(([k,v])=>'<b>'+styleLabel(k)+'</b> × '+v).join(' · ')+'</div>';
    }
    /* file detaillee : annuler / prioriser / reordonner par glisser-deposer */
    if(q.pending>0&&_qjDragging){
      h+=_qjLastHtml; /* glisser en cours : ne pas reconstruire la liste */
    }else if(q.pending>0){
      const jr=await (await fetch('/api/queue_jobs')).json();
      const jobs=jr.jobs||[];
      const MAX=150;
      _qjLastHtml='<div class="pgjobs">'+jobs.slice(0,MAX).map((j,i)=>
        '<span class="pgjob" draggable="true" data-jid="'+j.id+'" '+
        'ondragstart="qjDragStart(event)" ondragend="_qjDragging=false" '+
        'ondragover="event.preventDefault()" ondrop="qjDrop(event)" '+
        'title="glisser sur un autre job : passer devant lui">'+
        '<i>'+(i+1)+'</i>'+styleLabel(j.style)+' · '+j.stem+
        '<a href="#" onclick="qjEdit(event,'+j.id+',\'front\')" title="mettre en tête de file">⏫</a>'+
        '<a href="#" class="qjx" onclick="qjEdit(event,'+j.id+',\'cancel\')" title="annuler ce job">✕</a></span>').join('')+
        (jobs.length>MAX?'<span class="pgjob" style="opacity:.6">… +'+(jobs.length-MAX)+' autres</span>':'')+
        '</div>';
      h+=_qjLastHtml;
    }else{
      _qjLastHtml='';
    }
    if(q.errors&&q.errors.length){
      h+='<div class="pgerr">Dernières erreurs :<br>'+q.errors.slice(-3).join('<br>')+'</div>';
    }
    const r=await (await fetch('/api/recent?n='+wallSize())).json();
    const wc=document.getElementById('wallCount');
    if(wc&&r.total!=null) wc.textContent=Math.min(r.items.length,r.total)+' / '+r.total+' images';
    if(r.counts){
      h+='<div class="pgpend">🖼 Images générées : <b>'+r.counts.minute+
        '</b> depuis 1 min · <b>'+r.counts.hour+'</b> depuis 1 h · <b>'+r.counts.day+'</b> depuis 24 h</div>';
    }
    const el=document.getElementById('progQueue');
    if(el) el.innerHTML=h;
    let items=r.items;
    if(sexFilter) items=items.filter(it=>effSexOf(it.stem)===sexFilter);
    if(kindFilter||nameFilter) items=items.filter(it=>passesNameKind(it.stem));
    const key=items.map(i=>i.file).join(',');
    if(key!==_progWallKey){
      _progWallKey=key;
      const wall=document.getElementById('progWall');
      if(wall){
        /* mise a jour incrementale : on REUTILISE les cellules existantes
           (leurs vignettes deja chargees ne sont pas rechargees) et on ne
           cree que les nouvelles — sinon chaque image generee relançait le
           chargement de tout le mur */
        const byKey={};
        for(const c of wall.children) byKey[c.dataset.k]=c;
        const frag=document.createDocumentFragment();
        for(const it of items){
          const k=it.style+'/'+it.stem+'/'+it.file;
          let cell=byKey[k];
          if(!cell){
            cell=document.createElement('div');
            cell.className='pgcell';
            cell.dataset.k=k;
            cell.setAttribute('data-ref',k);
            cell.setAttribute('data-tip','clic gauche : fiche du perso · clic droit : zoom');
            cell.onclick=((st,sm)=>()=>gotoDetail(st,sm))(it.style,it.stem);
            cell.innerHTML='<button class="pgdel" title="supprimer cette image (annulable : lien du toast ou Ctrl+Z)" onclick="progDel(event,this)">✕</button>'+
              '<img class="thumb" loading="lazy" src="/thumb/var/'+k+'">'+
              '<div class="pgcap">'+styleLabel(it.style)+'</div>';
          }
          frag.appendChild(cell);
        }
        wall.replaceChildren(frag);
      }
    }
  }catch(e){}
}
/* bouton ✕ d'une vignette du mur Génération : suppression (corbeille, annulable) */
async function progDel(ev,btn){
  ev.stopPropagation();ev.preventDefault();
  const cell=btn.closest('.pgcell');
  const [sk,stem,f]=cell.dataset.k.split('/');
  cell.remove();            /* retrait immediat, le poll resynchronise ensuite */
  _progWallKey='';
  await deleteVariant(sk,stem,f);
}

/* ---------- tri ---------- */
let triTab='orig';
try{triTab=localStorage.getItem('pf_tritab')||'orig';}catch(e){}
function triSwitch(t){
  triTab=t;
  try{localStorage.setItem('pf_tritab',t);}catch(e){}
  render();
}
/* ouvre Tri des textures > Qualification, centre sur un personnage */
function gotoQual(stem){
  mode='tri';triTab='qual';
  try{localStorage.setItem('pf_tritab','qual');}catch(e){}
  render();
  const el=document.getElementById('q-'+stem);
  if(el){el.scrollIntoView({block:'center'});el.classList.add('qhl');
    setTimeout(()=>el.classList.remove('qhl'),1600);}
}
/* selecteurs d'ordre (partages entre les deux sous-onglets du Tri) */
function triSortSelectorsHtml(){
  const sortMode=(S.settings&&S.settings.sort_portraits)||'date';
  const sort2=(S.settings&&S.settings.sort_secondary)||'date';
  return '<select id="triSortSel" onchange="triSetSort(this.value)">'+
    '<option value="date"'+(sortMode==='date'?' selected':'')+'>par date de création</option>'+
    '<option value="sexe"'+(sortMode==='sexe'?' selected':'')+'>par sexe</option>'+
    '<option value="name"'+((sortMode==='name'||sortMode==='nom')?' selected':'')+'>par nom de texture</option>'+
    '<option value="custom"'+(sortMode==='custom'?' selected':'')+'>custom (glisser-déposer)</option>'+
   '</select>'+
   (sortMode==='sexe'?(' puis <select id="triSortSel2" onchange="triSetSort2(this.value)">'+
    '<option value="date"'+(sort2==='date'?' selected':'')+'>par date de création</option>'+
    '<option value="name"'+((sort2==='name'||sort2==='nom')?' selected':'')+'>par nom de texture</option>'+
    '<option value="custom"'+(sort2==='custom'?' selected':'')+'>custom (glisser-déposer)</option>'+
   '</select>'):'');
}
function triTabsHtml(){
  return '<div class="tritabs">'+
    '<button class="'+(triTab!=='qual'?'on':'')+'" onclick="triSwitch(\'orig\')">🧹 Stylisé / Original</button>'+
    '<button class="'+(triTab==='qual'?'on':'')+'" onclick="triSwitch(\'qual\')" '+
    'title="sexe, cadrage et regard de chaque personnage (injectés dans les prompts)">🏷 Qualification</button></div>';
}
function renderTri(){
  if(_tagSt===null) taggerPoll(); /* reprendre le suivi d'une analyse en cours (F5) */
  if(triTab==='qual'){renderTriQual();return;}
  const c=document.getElementById('content');
  const sortMode=(S.settings&&S.settings.sort_portraits)||'date';
  const sort2=(S.settings&&S.settings.sort_secondary)||'date';
  let h=triTabsHtml();
  h+='<div class="hint">Clique sur une vignette pour basculer : '+
   '<b style="color:#8fc">Stylisé</b> = sera régénéré dans les styles / '+
   '<b style="color:#fc8">Garder l\'original</b> = texture non-personnage, laissée telle quelle '+
   '(ignorée des autres vues, de la génération et de l\'export). '+
   '</div>'+taggerBarHtml()+
   '<div class="hint" style="display:flex;gap:10px;align-items:center">Ordre des portraits (toutes les vues) : '+
   triSortSelectorsHtml()+
   '<span style="color:#8fd;font-size:12px">✋ glisse une vignette sur une autre pour la déplacer — au premier déplacement le tri passe en custom et l\'ordre affiché devient la base, mémorisée pour toutes les vues</span>'+
   '</div>'+
   '<div class="hint trisel-hint">⇧ <b>Shift+clic</b> : sélectionner une plage (1er Shift+clic = point de départ, 2e = toute la plage entre les deux) · '+
   '<b>Ctrl+clic</b> : ajouter / retirer · glisser un sprite sélectionné déplace toute la sélection · <b>Échap</b> : désélectionner'+
   '<span id="triSelCount"></span></div>'+
   '<div class="triwrap" id="triwrap">';
  for(const p of S.portraits){
    if(sexFilter&&effSexOf(p.stem)!==sexFilter) continue;
    if((kindFilter||nameFilter)&&!passesNameKind(p.stem)) continue;
    const ex=S.excluded.includes(p.stem);
    h+='<div class="tcard '+(ex?'keep':'gen')+'" draggable="true" data-stem="'+p.stem+'" '+
      'data-tip="'+p.stem+' · clic : basculer Stylisé / Garder l\'original · Shift+clic : sélectionner une plage · Ctrl+clic : ajouter à la sélection · glisser : réordonner" '+
      'onclick="triCardClick(event,\''+p.stem+'\')">'+
      '<img class="thumb" loading="lazy" src="/thumb/original/'+p.stem+'">'+
      '<div class="tst">'+(ex?'Garder l\'original':'Stylisé')+'</div></div>';
  }
  h+='</div>';
  c.innerHTML=h;
  triBindDnD();
  triPaintSel();
}
/* ---------- selection multiple dans le Tri (comme l'Explorateur Windows) ---------- */
let _triSel=new Set(), _triAnchor=null;
function triVisibleStems(){return [...document.querySelectorAll('#triwrap .tcard')].map(c=>c.dataset.stem);}
function triCardClick(ev,stem){
  if(ev.shiftKey){
    const list=triVisibleStems();
    if(_triAnchor&&list.includes(_triAnchor)){
      /* plage entre le point de depart et ce sprite (Ctrl+Shift : ajoute a la selection) */
      const a=list.indexOf(_triAnchor), b=list.indexOf(stem);
      if(!(ev.ctrlKey||ev.metaKey)) _triSel.clear();
      for(let i=Math.min(a,b);i<=Math.max(a,b);i++) _triSel.add(list[i]);
    }else{
      _triSel=new Set([stem]);
      _triAnchor=stem;
    }
    triPaintSel();
    return;
  }
  if(ev.ctrlKey||ev.metaKey){
    if(_triSel.has(stem)) _triSel.delete(stem); else _triSel.add(stem);
    _triAnchor=stem;
    triPaintSel();
    return;
  }
  /* clic simple : comportement habituel (Stylise / Garder l'original) */
  if(_triSel.size) triClearSel();
  toggleEx(stem);
}
function triClearSel(){_triSel.clear();_triAnchor=null;triPaintSel();}
function triPaintSel(){
  for(const c of document.querySelectorAll('#triwrap .tcard')) c.classList.toggle('tsel',_triSel.has(c.dataset.stem));
  const n=document.getElementById('triSelCount');
  if(n) n.innerHTML=_triSel.size?(' — <b>'+_triSel.size+'</b> '+T('sélectionné(s)')+
    ' <a href="#" onclick="event.preventDefault();triClearSel()">'+T('désélectionner')+'</a>'):'';
}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&mode==='tri'&&_triSel.size&&!(e.target&&/INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) triClearSel();
});
/* ---------- contour du resultat (strict / marge / libre) ---------- */
const MASK_LABELS={strict:'🔒 Strict',margin:'↔ Marge',free:'🆓 Libre'};
function gameMaskDefault(){return (S.game&&S.game.mask_mode)||'strict';}
/* ligne "Contour" d'une carte de qualification ; sans choix explicite, le
   defaut du jeu est allume (comme l'auto-detection du cadrage) */
function maskRowHtml(m){
  const eff=m.mask||gameMaskDefault();
  const tips={
    strict:'le résultat ne déborde jamais de la silhouette de l\'image d\'origine — pour les SPRITES assemblés (pièces qui ne doivent pas se chevaucher)',
    margin:'le résultat peut déborder un peu de la silhouette d\'origine (6 % de la taille de l\'image)',
    free:'le nouveau dessin est détouré tel quel, n\'importe où dans le cadre de l\'image — pour les ILLUSTRATIONS dont les proportions changent avec le style'};
  return '<div class="qrow"><span class="qlbl">Contour</span>'+
    ['strict','margin','free'].map(k=>'<button class="sxb sxk qmk'+(eff===k?' on':'')+(m.mask===k?' forced':'')+'" '+
      'title="'+tips[k]+(m.mask===k?' — re-clic : retour au défaut du jeu':(!m.mask&&eff===k?' (défaut du jeu)':''))+'">'+
      '<span class="qemo">'+MASK_LABELS[k].split(' ')[0]+' </span>'+MASK_LABELS[k].split(' ')[1]+'</button>').join('')+'</div>';
}
async function setMask(stem,v){
  await fetch('/api/meta',{method:'POST',body:JSON.stringify({stem:stem,mask:v})});
  const m=Object.assign({},S.meta[stem]);
  if(v) m.mask=v; else delete m.mask;
  S.meta[stem]=m;
  renderKeepScroll();
  toast(v?T('✂ Contour : ')+MASK_LABELS[v]:T('✂ Contour : défaut du jeu'));
}
async function gameMaskSave(v){
  await fetch('/api/game_mask',{method:'POST',body:JSON.stringify({mask_mode:v})});
  if(S.game){if(v&&v!=='strict') S.game.mask_mode=v; else delete S.game.mask_mode;}
  toast(T('✂ Contour par défaut du jeu : ')+MASK_LABELS[v||'strict']);
  if(mode==='tri') renderKeepScroll();
}
/* ---------- tri > qualification (sexe / cadrage / regard par perso) ---------- */
function qualCols(n){
  try{localStorage.setItem('pf_qual_cols',n);}catch(e){}
  renderKeepScroll();
}
function renderTriQual(){
  const c=document.getElementById('content');
  let cols=2;
  try{cols=+(localStorage.getItem('pf_qual_cols')||2)||2;}catch(e){}
  let h=triTabsHtml();
  h+='<div class="hint" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">'+
    'Qualification des personnages — <b>sexe</b>, <b>cadrage</b> et <b>regard</b>, injectés dans les prompts de toutes les générations. Ordre : '+
    triSortSelectorsHtml()+
    '<span class="qcolsw">Images par ligne :'+
    [1,2,3].map(n=>'<button class="'+(cols===n?'on':'')+'" onclick="qualCols('+n+')">'+n+'</button>').join('')+
    '</span></div>'+taggerBarHtml();
  /* les cartes gardent TOUJOURS la largeur du mode 3 colonnes (1/3 de la
     page) ; en 1 ou 2 colonnes l'espace restant est laisse libre a droite */
  h+='<div class="qualgrid" style="grid-template-columns:repeat('+cols+',calc((100% - 20px)/3));justify-content:start">';
  for(const p of visiblePortraits()){
    const m=S.meta[p.stem]||{};
    const sx=m.sex||'male';
    const frExp=m.framing||''; /* '' = auto */
    const frEff=(S.framing&&S.framing[p.stem])||'portrait';
    h+='<div class="qcard" id="q-'+p.stem+'" data-stem="'+p.stem+'">'+
      '<img class="thumb" loading="lazy" src="/thumb/original/'+p.stem+'" data-tip="'+p.stem+' · clic droit : zoom">'+
      '<div class="qside">'+
      '<div class="qname">'+p.stem+'</div>'+
      '<div class="qrow"><span class="qlbl">Sexe</span>'+
        '<button class="sxb m qsx'+(sx==='male'?' on':'')+'" title="mâle">♂ Mâle</button>'+
        '<button class="sxb f qsx'+(sx==='female'?' on':'')+'" title="femelle">♀ Fem.</button>'+
        '<button class="sxb o qsx'+(sx==='other'?' on':'')+'" title="autre (texte libre)">✎</button></div>'+
      '<input class="sxtxt qtxt-sex'+(sx==='other'?' show':'')+'" placeholder="ex: monster, furry" value="'+_esc(m.text||'')+'">'+
      '<div class="qrow"><span class="qlbl">Cadrage</span>'+
        '<button class="sxb sxf qfr'+((frExp==='portrait'||(!frExp&&frEff==='portrait'))?' on':'')+(frExp==='portrait'?' forced':'')+'" '+
          'title="'+(frExp==='portrait'?'cadrage forcé : buste — re-clic : retour auto':'cadrage buste'+(frExp?'':' (auto-détecté)'))+'"><span class="qemo">👤 </span>Buste</button>'+
        '<button class="sxb sxf qfr'+((frExp==='knees'||(!frExp&&frEff==='knees'))?' on':'')+(frExp==='knees'?' forced':'')+'" '+
          'title="'+(frExp==='knees'?'cadrage forcé : trois-quarts (coupé sous les genoux) — re-clic : retour auto':
            'plan trois-quarts : debout, coupé entre genoux et chevilles → « standing, feet out of frame »'+(frExp?'':' (auto-détecté)'))+'">¾<span class="qlong"> Genoux</span></button>'+
        '<button class="sxb sxf qfr'+((frExp==='full'||(!frExp&&frEff==='full'))?' on':'')+(frExp==='full'?' forced':'')+'" '+
          'title="'+(frExp==='full'?'cadrage forcé : plein pied — re-clic : retour auto':'cadrage plein pied'+(frExp?'':' (auto-détecté)'))+'"><span class="qemo">🧍 </span>Pied</button>'+
        '<button class="sxb sxf qfr'+(frExp==='none'?' on':'')+'" '+
          'title="aucune directive de cadrage dans le prompt — re-clic : retour auto">∅</button>'+
        '<button class="sxb sxf qfr'+(frExp==='custom'?' on':'')+'" '+
          'title="cadrage en texte libre (ex: cowboy shot, from behind)">✎</button></div>'+
      '<input class="sxtxt qtxt-fr'+(frExp==='custom'?' show':'')+'" placeholder="ex: cowboy shot, from behind" value="'+_esc(m.framing_text||'')+'">'+
      '<div class="qrow"><span class="qlbl">Regard</span>'+
        '<button class="sxb sxg qgz'+((m.gaze==='viewer')?' on':'')+'" '+
          'title="ajoute \'looking at viewer\' au prompt : le personnage regarde la caméra"><span class="qemo">👁 </span>Caméra</button>'+
        '<button class="sxb sxg qgz'+((m.gaze==='ahead')?' on':'')+'" '+
          'title="ajoute \'looking ahead\' au prompt : le personnage regarde droit devant lui"><span class="qemo">➡ </span>Devant</button>'+
        '<button class="sxb sxg qgz'+(!m.gaze?' on':'')+'" '+
          'title="aucune directive de regard dans le prompt (le ControlNet suit la pose d\'origine)">∅</button>'+
        '<button class="sxb sxg qgz'+(m.gaze==='custom'?' on':'')+'" '+
          'title="regard en texte libre (ex: looking away, looking up)">✎</button></div>'+
      '<input class="sxtxt qtxt-gz'+(m.gaze==='custom'?' show':'')+'" placeholder="ex: looking away, looking up" value="'+_esc(m.gaze_text||'')+'">'+
      maskRowHtml(m)+
      '<div class="qtags" data-tip="tags du personnage (auto-détectés, injectés dans tous ses prompts) · clic : modifier — liste complète : '+_esc((S.tags&&S.tags[p.stem])||'aucun')+'">🏷 '+
        _esc((S.tags&&S.tags[p.stem])||'— pas encore analysé — clic : saisir à la main')+'</div>'+
      '</div></div>';
  }
  h+='</div>';
  c.innerHTML=h;
  for(const card of c.querySelectorAll('.qcard')){
    const stem=card.dataset.stem;
    const m=S.meta[stem]||{};
    const sexes=['male','female','other'];
    const clss=['m','f','o'];
    /* apres un choix "texte libre" la carte est re-rendue : focus sur le champ */
    const focusQ=sel=>{const el=document.querySelector('#q-'+CSS.escape(stem)+' '+sel);
      if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}};
    card.querySelectorAll('.qsx').forEach((b,i)=>{b.onclick=async(ev)=>{
      const r=ev.currentTarget.getBoundingClientRect();
      await setSex(stem,sexes[i],card.querySelector('.qtxt-sex').value);
      /* enchainer les persos sans bouger la souris */
      if(sexes[i]!=='other') advanceScroll(stem,clss[i],r);
      else focusQ('.qtxt-sex');
    };});
    card.querySelector('.qtxt-sex').onchange=e=>setSex(stem,'other',e.target.value);
    const frv=['portrait','knees','full','none','custom'];
    card.querySelectorAll('.qfr').forEach((b,i)=>{b.onclick=async()=>{
      const v=frv[i];
      /* re-clic sur un cadrage deja force = retour a l'auto-detection */
      await setFraming(stem,(v!=='custom'&&m.framing===v)?null:v,
                       card.querySelector('.qtxt-fr').value);
      if(v==='custom') focusQ('.qtxt-fr');
    };});
    card.querySelector('.qtxt-fr').onchange=e=>setFraming(stem,'custom',e.target.value);
    const gzv=['viewer','ahead',null,'custom'];
    card.querySelectorAll('.qgz').forEach((b,i)=>{b.onclick=async()=>{
      await setGaze(stem,gzv[i],card.querySelector('.qtxt-gz').value);
      if(gzv[i]==='custom') focusQ('.qtxt-gz');
    };});
    card.querySelector('.qtxt-gz').onchange=e=>setGaze(stem,'custom',e.target.value);
    const mkv=['strict','margin','free'];
    card.querySelectorAll('.qmk').forEach((b,i)=>{b.onclick=()=>
      /* re-clic sur le mode deja choisi = retour au defaut du jeu */
      setMask(stem,(m.mask===mkv[i])?null:mkv[i]);});
    /* tags : clic = edition sur place (zone de texte), Echap = annuler */
    card.querySelector('.qtags').onclick=()=>{
      const qt=card.querySelector('.qtags');
      if(!qt) return;
      const ta=document.createElement('textarea');
      ta.className='qtagsedit';
      ta.value=(S.tags&&S.tags[stem])||'';
      qt.replaceWith(ta);
      ta.focus();
      ta.onkeydown=e=>{if(e.key==='Escape'){ta.value=(S.tags&&S.tags[stem])||'';ta.blur();}};
      ta.onchange=async()=>{
        await fetch('/api/tags',{method:'POST',body:JSON.stringify({stem:stem,tags:ta.value})});
        (S.tags=S.tags||{})[stem]=ta.value.trim().replace(/^[, ]+|[, ]+$/g,'');
        toast(T('🏷 Tags du personnage enregistrés'));
        renderKeepScroll();
      };
      ta.onblur=()=>{ if(ta.value===((S.tags&&S.tags[stem])||'')) renderKeepScroll(); };
    };
  }
}
/* changement du mode de tri (persiste et s'applique a toutes les vues) */
async function triSetSort(v){
  if(v==='custom'&&!(S.order&&S.order.length)){
    /* premier passage en custom : on capture l'ordre affiche actuel */
    S.order=S.portraits.map(p=>p.stem);
    await fetch('/api/order',{method:'POST',body:JSON.stringify({order:S.order})});
  }
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({sort_portraits:v})});
  (S.settings=S.settings||{}).sort_portraits=v;
  await refresh(); render();
}
/* tri secondaire (a l'interieur des groupes de sexe) */
async function triSetSort2(v){
  if(v==='custom'&&!(S.order&&S.order.length)){
    S.order=S.portraits.map(p=>p.stem);
    await fetch('/api/order',{method:'POST',body:JSON.stringify({order:S.order})});
  }
  await fetch('/api/settings',{method:'POST',body:JSON.stringify({sort_secondary:v})});
  (S.settings=S.settings||{}).sort_secondary=v;
  await refresh(); render();
}
/* glisser-deposer des cartes en mode custom */
let _dragStem=null;
function triBindDnD(){
  for(const card of document.querySelectorAll('#triwrap .tcard')){
    card.ondragstart=e=>{
      _dragStem=card.dataset.stem;
      e.dataTransfer.effectAllowed='move';
      /* glisser un sprite selectionne = deplacer toute la selection */
      if(_triSel.has(_dragStem)&&_triSel.size>1){
        for(const c of document.querySelectorAll('#triwrap .tcard.tsel')) c.classList.add('tdrag');
      }
    };
    card.ondragend=()=>{for(const c of document.querySelectorAll('#triwrap .tdrag')) c.classList.remove('tdrag');};
    card.ondragover=e=>{e.preventDefault();card.classList.add('dragover');};
    card.ondragleave=()=>card.classList.remove('dragover');
    card.ondrop=e=>{e.preventDefault();card.classList.remove('dragover');triDrop(card.dataset.stem);};
  }
}
async function triDrop(target){
  if(!_dragStem||_dragStem===target){_dragStem=null;return;}
  const stems=S.portraits.map(p=>p.stem);
  /* sprites deplaces : la selection si on glisse l'un d'eux, sinon le seul sprite */
  const moving=(_triSel.has(_dragStem)&&_triSel.size>1)
    ?stems.filter(s=>_triSel.has(s)):[_dragStem];
  const mset=new Set(moving);
  const from=stems.indexOf(moving[0]), toOrig=stems.indexOf(target);
  if(from<0||toOrig<0||mset.has(target)){_dragStem=null;return;}
  /* comme pour un seul sprite : vers le bas -> apres la cible, vers le haut -> avant */
  const rest=stems.filter(s=>!mset.has(s));
  rest.splice(rest.indexOf(target)+(from<toOrig?1:0),0,...moving);
  stems.length=0; stems.push(...rest);
  _dragStem=null;
  /* appliquer localement (toutes les vues suivent) puis persister */
  const byStem={}; for(const p of S.portraits) byStem[p.stem]=p;
  S.portraits=stems.map(s=>byStem[s]);
  S.order=stems;
  /* premier deplacement hors mode custom : l'ordre affiche (issu des tris)
     devient la base custom, et le tri bascule automatiquement */
  if(((S.settings||{}).sort_portraits||'date')!=='custom'){
    (S.settings=S.settings||{}).sort_portraits='custom';
    await fetch('/api/settings',{method:'POST',body:JSON.stringify({sort_portraits:'custom'})});
    toast('✋ Tri passé en custom — ordre mémorisé pour toutes les vues');
  }
  render();
  await fetch('/api/order',{method:'POST',body:JSON.stringify({order:stems})});
}
/* ---------- analyse des portraits (tagger) : boutons + progression ---------- */
let _tagSt=null;      /* dernier /api/tagger_status */
let _tagWatch=false;  /* une analyse lancee/suivie dans cette session */
let _tagPolling=false;
function taggerBarHtml(){
  const done=!!(S&&S.tags_done);
  const running=!!(_tagSt&&_tagSt.running);
  let h='<div class="tagbar">';
  if(done){
    h+='<button id="btnTagger" onclick="runTagger(false)"'+(running?' disabled':'')+' title="'+
      _esc('Les portraits ont déjà été analysés : ce bouton n\'analyse QUE les textures jamais analysées (nouvelles textures ajoutées au jeu). '+
      'Les tags existants — y compris ceux modifiés à la main dans Qualification — ne sont pas touchés. '+
      'Pour tout recalculer, utilise « Tout réanalyser ».')+'">🏷 Analyser les nouvelles textures</button>'+
      '<button onclick="runTagger(true)"'+(running?' disabled':'')+' class="tagall" title="'+
      _esc('Ré-analyse TOUTES les textures et REMPLACE leurs tags (les modifications manuelles des tags sont perdues). '+
      'Les regards choisis à la main ne sont jamais modifiés. ~1-2 min.')+'">⟳ Tout réanalyser</button>'+
      '<span class="tagok">✓ déjà analysés ('+Object.keys(S.tags||{}).length+')</span>';
  }else{
    h+='<button id="btnTagger" onclick="runTagger(false)"'+(running?' disabled':'')+' title="'+
      _esc('détecte couleurs de cheveux/yeux, lunettes, casques, expressions... injectés dans les prompts pour la fidélité (~1-2 min, en arrière-plan)')+
      '">🏷 Analyser les portraits (tags auto)</button>';
  }
  h+='<div id="tagProg" class="tagprog">'+taggerProgHtml()+'</div></div>';
  return h;
}
function taggerProgHtml(){
  const st=_tagSt;
  if(!st||(!st.running&&!_tagWatch)) return '';
  const p=st.progress||{};
  if(st.running){
    if(p.phase!=='tag')
      return '<div class="tpline">⏳ Chargement du modèle d\'analyse…</div><div class="tpbar"><div class="tpfill tpindet"></div></div>';
    const pct=p.total?Math.round(100*p.done/p.total):0;
    return '<div class="tpline">🔍 Analyse <b>'+p.done+' / '+p.total+'</b> ('+pct+'%) — <span class="tpcur">'+_esc(p.current||'')+'</span></div>'+
      '<div class="tpbar"><div class="tpfill" style="width:'+pct+'%"></div></div>'+
      '<div class="tpsub">nouvelles : '+(p.new||0)+' · tags modifiés : '+(p.changed||0)+'</div>';
  }
  if(st.rc) return '<div class="tpline tperr">❌ L\'analyse a échoué (code '+st.rc+') — voir la console du serveur</div>';
  if(p.phase!=='done') return '';
  if(!p.total)
    return '<div class="tpline tpok">✅ Rien à analyser : toutes les textures ont déjà des tags'+
      (p.gaze?(' — '+p.gaze+' regard(s) « closed eyes » mis à jour'):'')+'</div>';
  return '<div class="tpline tpok">✅ Analyse terminée — <b>'+p.total+'</b> texture(s) analysée(s)</div>'+
    '<div class="tpsub">'+(p.new||0)+' nouvelle(s) · '+(p.changed||0)+' liste(s) de tags modifiée(s) · '+
    (p.unchanged||0)+' inchangée(s) · '+(p.gaze||0)+' regard(s) « closed eyes » mis à jour</div>';
}
function taggerPaint(){
  const el=document.getElementById('tagProg');
  if(el) el.innerHTML=taggerProgHtml();
  for(const b of document.querySelectorAll('.tagbar button')) b.disabled=!!(_tagSt&&_tagSt.running);
}
async function runTagger(force){
  if(force&&!confirm(T('Ré-analyser TOUTES les textures ?\n\nLes tags existants seront remplacés, y compris ceux que tu as modifiés à la main dans Qualification. Les regards choisis à la main ne sont pas touchés.')))
    return;
  const r=await (await fetch('/api/tagger_run',{method:'POST',body:JSON.stringify({force:!!force})})).json();
  if(!r.ok){toast(r.error||'erreur');return;}
  _tagWatch=true;
  _tagSt={running:true,progress:{phase:'model'}};
  taggerPaint();
  taggerPoll();
}
async function taggerPoll(){
  if(_tagPolling) return;
  _tagPolling=true;
  try{
    for(;;){
      _tagSt=await (await fetch('/api/tagger_status')).json();
      taggerPaint();
      if(!_tagSt.running) break;
      _tagWatch=true;
      await new Promise(r=>setTimeout(r,1000));
    }
    if(_tagWatch){
      const p=_tagSt.progress||{};
      await refresh();
      if(mode==='tri') renderKeepScroll();
      if(_tagSt.rc) toast(T('❌ L\'analyse des portraits a échoué'));
      else toast(p.total?('🏷 Analyse terminée : '+p.total+' texture(s), '+(p.new||0)+' nouvelle(s), '+(p.changed||0)+' modifiée(s)')
                       :T('🏷 Rien à analyser : toutes les textures ont déjà des tags'));
    }
  }catch(e){}
  _tagPolling=false;
}
async function toggleEx(stem){
  const ex=S.excluded.includes(stem);
  await fetch('/api/exclude',{method:'POST',body:JSON.stringify({stem:stem,excluded:!ex})});
  if(ex) S.excluded=S.excluded.filter(s=>s!==stem); else S.excluded.push(stem);
  render();
}

/* ---------- divers ---------- */
function toast(msg){
  const t=document.getElementById('toast');
  t.textContent=msg;
  t.style.opacity='1';
  t.style.pointerEvents='none';
  clearTimeout(t._tm);
  t._tm=setTimeout(()=>{t.style.opacity='0';},2500);
}
/* ---------- suppression annulable (corbeille serveur) ---------- */
const _delStack=[];
async function deleteVariant(styleKey,stem,file){
  const wasSel=(S.selections[styleKey+'/'+stem]===file);
  await fetch('/api/delete',{method:'POST',body:JSON.stringify({style:styleKey,stem:stem,file:file})});
  const entry={style:styleKey,stem:stem,file:file,wasSel:wasSel};
  _delStack.push(entry);
  toastUndo('Image supprimée',entry);
}
function toastUndo(msg,entry){
  const t=document.getElementById('toast');
  t.innerHTML=_esc(msg)+' — <a href="#" style="color:#bff;font-weight:bold">annuler</a> <span style="color:#9dc;font-size:12px">(Ctrl+Z)</span>';
  t.querySelector('a').onclick=(e)=>{e.preventDefault();undoDelete(entry);};
  t.style.opacity='1';
  t.style.pointerEvents='auto';
  clearTimeout(t._tm);
  t._tm=setTimeout(()=>{t.style.opacity='0';t.style.pointerEvents='none';},6000);
}
async function undoDelete(entry){
  entry=entry||_delStack[_delStack.length-1];
  if(!entry){toast('Rien à annuler');return;}
  const i=_delStack.indexOf(entry);
  if(i>=0) _delStack.splice(i,1);
  let r={};
  try{r=await (await fetch('/api/undelete',{method:'POST',body:JSON.stringify(entry)})).json();}catch(e){}
  if(!r.ok){toast('Annulation impossible (déjà restaurée ou purgée)');return;}
  /* si l'image supprimee etait la selection du style, la re-selectionner */
  if(entry.wasSel){
    const nf=r.file||entry.file;
    await fetch('/api/select',{method:'POST',body:JSON.stringify({key:entry.style+'/'+entry.stem,file:nf})});
  }
  await refresh(); render();
  toast('✅ Image restaurée');
  /* zoom ouvert sur ce groupe : re-integrer la restauree */
  if(lbCtx&&lbCtx.style===entry.style&&lbCtx.stem===entry.stem&&document.getElementById('lb').style.display==='block'){
    lbCtx.files=[...(S.variants[entry.style+'/'+entry.stem]||[])];
    const j=lbCtx.files.indexOf(r.file||entry.file);
    lbCtx.idx=j>=0?j:Math.min(lbCtx.idx,lbCtx.files.length-1);
    if(lbCtx.files.length) lbShow('/img/var/'+entry.style+'/'+entry.stem+'/'+lbCtx.files[lbCtx.idx]);
  }
  /* pop-in "toutes les versions" ouverte : re-render */
  const vp=document.getElementById('verpop');
  if(verAllStem&&vp.style.display==='block'){
    const sc=vp.scrollTop;verOpenAll(null,verAllStem);vp.scrollTop=sc;
  }
}
async function autoSelect(){
  const r=await (await fetch('/api/select_auto',{method:'POST',body:JSON.stringify({style:style})})).json();
  await refresh(); render();
  toast(r.selected+' personnages sélectionnés automatiquement (variante la plus récente)');
}
async function genAll(){
  const r=await (await fetch('/api/regen_all',{method:'POST',body:JSON.stringify({style:style})})).json();
  alert(T(r.queued+' générations mises en file (tous les personnages)'));
}
async function deleteStyleImages(onlyUnselected){
  let total=0,selected=0;
  for(const p of visiblePortraits()){
    const key=style+'/'+p.stem;
    const files=S.variants[key]||[];
    total+=files.length;
    if(effSel(key)) selected++;
  }
  const toDelete=onlyUnselected?(total-selected):total;
  if(!toDelete){toast('Rien à supprimer');return;}
  const msg=onlyUnselected
    ?('Supprimer les '+toDelete+' images NON sélectionnées de « '+styleLabel(style)+' » ?\n(les '+selected+' images sélectionnées sont conservées)\n\nElles vont dans la corbeille de l\'app (restaurables 7 jours).')
    :('Supprimer TOUTES les images générées de « '+styleLabel(style)+' » ('+toDelete+' images) ?\nLes originaux sont conservés.\n\nElles vont dans la corbeille de l\'app (restaurables 7 jours).');
  if(!confirm(T(msg))) return;
  const r=await (await fetch('/api/delete_style',{method:'POST',body:JSON.stringify(
    {style:style,only_unselected:onlyUnselected})})).json();
  await refresh(); render();
  toast('🗑 '+r.deleted+' images mises à la corbeille (_appdata/trash, 7 jours)');
}
async function regenMissing(){
  const r=await (await fetch('/api/regen_missing',{method:'POST',body:JSON.stringify({style:style})})).json();
  alert(T(r.queued+' générations mises en file (personnages sans sélection)'));
}
/* rapport de complétude : persos sans aucune image exportable (ni choix
   explicite ni choix auto) — proposé avant un export global */
/* confirmation avant export : export precedent (date, fichier(s)) et
   personnages sans image (un simple compte, la liste s'affiche sur demande) */
function fmtDateTime(ts){
  try{return new Date(ts*1000).toLocaleString(window.PF_LANG==='en'?'en-GB':'fr-FR',
    {day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});}catch(e){return '';}
}
function fmtBytes(n){
  if(n>=1073741824) return (n/1073741824).toFixed(1).replace('.',',')+' Go';
  if(n>=1048576) return (n/1048576).toFixed(1).replace('.',',')+' Mo';
  return Math.max(1,Math.round(n/1024))+' Ko';
}
function showExportReport(missing,info){
  missing=missing||[];
  const n=S.portraits.filter(p=>{const c=finalChoice(p.stem);return c&&!c.none;}).length;
  let h='<button class="popx" onclick="verClose()" data-tip="'+T('Fermer')+'">✕</button>'+
    '<h3>📤 '+T('Confirmer l\'export')+'</h3>';
  /* resume chiffre : ce qui part / ce qui reste d'origine */
  h+='<div class="expstats">';
  if(mode==='detail') h+='<div class="expstat ok"><div class="num">🎨</div><div class="lbl">'+T('Exporter ce style')+'</div></div>';
  else h+='<div class="expstat ok"><div class="num">'+n+'</div><div class="lbl">'+T('images à exporter')+'</div></div>';
  if(missing.length){
    h+='<div class="expstat miss"><div class="num">'+missing.length+'</div><div class="lbl">'+
      (missing.length>1?T('personnages sans image choisie'):T('personnage sans image choisie'))+
      '<br><span class="sub">'+T('leur texture d\'origine reste en place')+'</span> · '+
      '<a href="#" onclick="event.preventDefault();expMissToggle(this)">'+T('afficher')+'</a></div></div>';
  }
  h+='</div>';
  if(info&&info.exists){
    const what=info.kind==='mod'
      ?(info.count===1?(T('le mod')+' <b>'+_esc(info.file)+'</b> ('+fmtBytes(info.size)+')')
                     :(info.count+' '+T('fichiers du mod')+' ('+fmtBytes(info.size)+')'))
      :('<b>'+info.count+'</b> '+T('textures installées dans le pack'));
    h+='<div class="exprev"><div class="exprevh">⚠ '+T('Un export précédent existe : ')+what+'</div>'+
      T('dernière modification le ')+'<b>'+fmtDateTime(info.date)+'</b> — '+
      T('il sera remplacé par ce nouvel export.')+
      '<div class="expdir">📁 '+_esc(info.dir||'')+'</div></div>';
  }
  if(missing.length){
    h+='<div id="expMissList" style="display:none;flex-wrap:wrap;gap:10px;margin-top:8px">';
    for(const p of missing){
      h+='<div class="vcell" style="width:110px;text-align:center" onclick="verOpenAll(event,\''+p.stem+'\')" data-tip="'+_esc(p.stem)+' · clic : toutes les versions">'+
        '<img class="thumb" loading="lazy" src="/thumb/original/'+p.stem+'" style="width:110px;height:110px;object-fit:contain">'+
        '<div style="font-size:10px;color:#9ab;overflow:hidden;text-overflow:ellipsis">'+p.stem+'</div></div>';
    }
    h+='</div>';
  }
  h+='<div class="expact">'+
    '<button onclick="verClose()">'+T('Annuler')+'</button>'+
    '<button class="primary" id="expGo" onclick="verClose();exportSel(true)">📤 '+
      (mode==='detail'?T('Exporter ce style'):(T('Exporter')+' ('+n+' '+T('portraits')+')'))+'</button></div>';
  const vp=document.getElementById('verpop');
  vp.innerHTML=h; vp.classList.add('compact'); vp.style.display='block'; vp.scrollTop=0;
  document.getElementById('verpopbg').style.display='block';
  const go=document.getElementById('expGo'); if(go) go.focus(); /* Entree = exporter */
}
function expMissToggle(a){
  const l=document.getElementById('expMissList');
  const open=l.style.display==='none';
  l.style.display=open?'flex':'none';
  /* liste affichee : la fenetre passe en grand ; masquee : redevient compacte */
  document.getElementById('verpop').classList.toggle('compact',!open);
  a.textContent=open?T('masquer'):T('afficher');
}
/* ---------- voile d'attente pendant l'export / la reconstruction du mod ----------
   Affiche un spinner, la phase (images, redecoupage, mod), la derniere ligne du
   toolkit et le temps ecoule, en interrogeant /api/export_progress chaque seconde.
   Seulement pour les jeux a exporteur externe : l'export d'un pack plat est instantane. */
let _waitTimer=null;
const WAIT_PHASES={images:'Préparation des images',split:'Redécoupage des poses dans les textures',
  mod:'Reconstruction du mod (copie des archives, encodage des textures)',remove:'Retrait des textures'};
function fmtElapsed(s){
  s=Math.floor(s);
  return s<60?(s+' s'):(Math.floor(s/60)+' min '+String(s%60).padStart(2,'0')+' s');
}
function waitShow(title){
  if(!(S.game&&S.game.exporter)) return;
  const el=document.getElementById('waitpop');
  document.getElementById('waitTitle').textContent=T(title);
  document.getElementById('waitPhase').textContent='';
  document.getElementById('waitLine').textContent='';
  document.getElementById('waitTime').textContent='0 s';
  el.style.display='flex';
  const t0=Date.now();
  const tick=async()=>{
    document.getElementById('waitTime').textContent=fmtElapsed((Date.now()-t0)/1000);
    try{
      const p=await (await fetch('/api/export_progress')).json();
      let s=WAIT_PHASES[p.phase]?T(WAIT_PHASES[p.phase]):'';
      if(p.phase==='images'&&p.total) s+=' '+(p.done+1)+'/'+p.total;
      document.getElementById('waitPhase').textContent=s;
      document.getElementById('waitLine').textContent=p.line||'';
    }catch(e){}
  };
  tick();
  _waitTimer=setInterval(tick,1000);
}
function waitHide(){
  if(_waitTimer){clearInterval(_waitTimer);_waitTimer=null;}
  document.getElementById('waitpop').style.display='none';
}
async function exportSel(force){
  const btn=document.getElementById('btnExport');
  if(btn.disabled) return;
  const lbl=document.getElementById('expLabel');
  const old=lbl.textContent;
  /* avant d'exporter : export precedent a remplacer ? personnages sans image ?
     -> fenetre de confirmation (le bouton y relance exportSel(true)) */
  if(!force){
    const missing=(mode!=='detail')?S.portraits.filter(p=>!finalChoice(p.stem)):[];
    let info={};
    try{info=await (await fetch('/api/export_info')).json();}catch(e){}
    if(missing.length||info.exists){showExportReport(missing,info);return;}
  }
  btn.disabled=true;btn.style.opacity='.55';
  lbl.textContent='⏳ Export en cours…';
  waitShow(mode==='detail'?'Export du style en cours…':'Export en cours…');
  try{
    const body=(mode==='detail')?{scope:'style',style:style}:{scope:'final'};
    const r=await (await fetch('/api/export',{method:'POST',body:JSON.stringify(body)})).json();
    let msg='✅ '+r.count+' portraits exportés';
    if(r.mod){
      msg+=' — '+r.installed+' installés dans le mod, '+(r.mod.ok?'mod reconstruit':'❌ reconstruction du mod échouée (voir la console)');
      if(r.removed) msg+=' ('+r.removed+' retirés du mod)';
      if(!r.mod.ok) console.error('import_mod:', r.mod.error, '\n'+r.mod.output);
    }
    else if(r.pack_found) msg+=' — '+r.installed+' installés dans le pack ('+r.backed_up+' backups créés)';
    else msg+=' — pack introuvable, installation ignorée';
    toast(msg);
    if(r.mod?r.mod.ok:r.pack_found) playExported(); /* export complet sans erreur */
  }catch(e){
    toast('❌ Erreur pendant l\'export');
  }
  waitHide();
  btn.disabled=false;btn.style.opacity='';
  lbl.textContent=old;
}

/* ---------- raccourcis clavier (vue par style) ---------- */
function setCur(stem,scroll){
  if(curStem===stem) return;
  const prev=document.getElementById('row-'+curStem);
  if(prev) prev.classList.remove('cur');
  curStem=stem;
  const el=document.getElementById('row-'+stem);
  if(el){el.classList.add('cur');if(scroll)el.scrollIntoView({block:'center'});}
}
document.addEventListener('keydown',async e=>{
  if(mode!=='detail'||e.target.tagName==='INPUT') return;
  if(document.getElementById('lb').style.display==='block') return;
  const ps=visiblePortraits();
  if(!ps.length) return;
  let i=ps.findIndex(p=>p.stem===curStem);
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
    /* hors zoom : fleches gauche/droite = style precedent/suivant */
    e.preventDefault();
    navStyle(e.key==='ArrowRight'?1:-1);
  }else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();
    i=(e.key==='ArrowDown')?Math.min(ps.length-1,i+1):Math.max(0,i<0?0:i-1);
    setCur(ps[i].stem,true);
  }else if(e.key>='1'&&e.key<='9'&&curStem){
    const key=style+'/'+curStem;
    const files=S.variants[key]||[];
    const f=files[+e.key-1];
    if(!f) return;
    const nv=(S.selections[key]===f)?null:f;
    await fetch('/api/select',{method:'POST',body:JSON.stringify({key:key,file:nv})});
    S.selections[key]=nv; render();
  }else if(e.key==='Delete'&&hoverCell){
    await fetch('/api/delete',{method:'POST',body:JSON.stringify(hoverCell)});
    hoverCell=null; await refresh(); render();
  }
});
let lastQ=-1,_resumeToastShown=false;
function fmtDur(s){
  s=Math.round(s);
  if(s>=86400) return Math.floor(s/86400)+'j '+Math.floor((s%86400)/3600)+'h';
  if(s>=3600) return Math.floor(s/3600)+'h '+String(Math.floor((s%3600)/60)).padStart(2,'0')+'min';
  return s>=60?(Math.floor(s/60)+'min '+String(s%60).padStart(2,'0')+'s'):(s+'s');
}
/* flux temps reel : SSE (/api/events) pousse l'etat des que la file change ;
   repli sur le polling 2 s si EventSource indisponible */
let _es=null;
/* ---------- fermeture de l'app : ComfyUI d'abord, puis le serveur ---------- */
async function quitApp(){
  let pend=0;
  try{const q=await (await fetch('/api/queue')).json();pend=(q.pending||0)+(q.current?1:0);}catch(e){}
  if(!confirm(T('Fermer PortraitForge ?\n\nComfyUI sera arrêté en premier, puis le serveur.')+
     (pend?('\n\n'+T('Générations en attente : ')+pend+T(' — elles sont conservées et seront proposées (en pause) au prochain lancement.')):'')))
    return;
  if(_es){_es.close();_es=null;} /* pas de reconnexion pendant l'arret */
  const ov=document.createElement('div');
  ov.id='quitov';
  ov.innerHTML='<div class="quitbox"><h3>⏻ Fermeture de PortraitForge</h3>'+
    '<div id="qs1" class="qstep">⏳ Arrêt de ComfyUI…</div>'+
    '<div id="qs2" class="qstep qwait">… Arrêt du serveur</div><div id="qsEnd"></div></div>';
  document.body.appendChild(ov);
  const set=(id,txt,cls)=>{const e=document.getElementById(id);e.textContent=txt;e.className='qstep '+(cls||'');};
  /* 1) ComfyUI : le serveur l'arrete et confirme qu'il ne repond plus */
  let comfyOk=false;
  try{comfyOk=!!(await (await fetch('/api/shutdown',{method:'POST',body:JSON.stringify({step:'comfy'})})).json()).comfy_stopped;}catch(e){}
  set('qs1',comfyOk?T('✓ ComfyUI arrêté'):T('⚠ ComfyUI ne répond plus à l\'arrêt — à fermer à la main si besoin'),comfyOk?'qok':'qwarn');
  /* 2) le serveur, une fois ComfyUI traite */
  set('qs2',T('⏳ Arrêt du serveur…'));
  try{await fetch('/api/shutdown',{method:'POST',body:JSON.stringify({step:'server'})});}catch(e){}
  let down=false;
  for(let i=0;i<20&&!down;i++){
    await new Promise(r=>setTimeout(r,500));
    try{await fetch('/api/queue',{cache:'no-store'});}catch(e){down=true;}
  }
  set('qs2',down?T('✓ Serveur arrêté'):T('⚠ Le serveur répond encore'),down?'qok':'qwarn');
  document.getElementById('qsEnd').innerHTML=down
    ?'<p>'+T('PortraitForge est fermé. Tu peux fermer cet onglet.')+'</p>':'';
  if(down) setTimeout(()=>{try{window.close();}catch(e){}},1500);
}
function startQueueFeed(){
  if(!window.EventSource){pollStatus();return;}
  _es=new EventSource('/api/events');
  _es.onmessage=e=>{try{applyQueueStatus(JSON.parse(e.data));}catch(_){}};
  /* en cas d'erreur, EventSource retente tout seul (serveur redemarre...) */
}
async function pollStatus(){
  try{
    const q=await (await fetch('/api/queue')).json();
    await applyQueueStatus(q);
  }catch(e){}
  setTimeout(pollStatus,2000);
}
async function applyQueueStatus(q){
  try{
    qPaused=!!q.paused;
    const active=q.pending>0||q.current;
    document.getElementById('btnPause').style.display=active?'inline-block':'none';
    document.getElementById('btnClear').style.display=(q.pending>0)?'inline-block':'none';
    document.getElementById('btnPause').textContent=qPaused?'▶':'⏸';
    /* barre de generation (2e ligne de l'en-tete) : visible seulement si la
       file a du travail ; progression + temps restant a gauche, image en
       cours et attente a droite */
    const gb=document.getElementById('genbar');
    gb.classList.toggle('on',!!active);
    gb.classList.toggle('paused',!!qPaused);
    let txt=qPaused?'⏸ EN PAUSE · ':'';
    if(q.current){
      txt+='génère : '+q.current+' ⏱'+fmtDur(q.elapsed||0);
      if(q.avg) txt+=' / ~'+fmtDur(q.avg);
      txt+=' · ';
    }
    txt+=q.pending+' en attente';
    if(q.errors.length) txt+=' · erreur : '+q.errors[q.errors.length-1];
    const st=document.getElementById('status');
    st.textContent=txt;
    st.title=txt; /* texte complet au survol s'il est tronque */
    const pr=document.getElementById('prog');
    const rem=q.avg?(q.pending*q.avg+(q.current?Math.max(5,q.avg-(q.elapsed||0)):0)):0;
    if(q.batch_total&&(q.pending||q.current)){
      const pct=Math.round(100*q.batch_done/q.batch_total);
      pr.textContent=q.batch_done+' / '+q.batch_total+' ('+pct+' %)'+(rem?' — reste ~'+fmtDur(rem):'');
      document.getElementById('gbFill').style.width=pct+'%';
    }else{
      pr.textContent=(q.pending||q.current)?(rem?'reste ~'+fmtDur(rem):''):'';
      document.getElementById('gbFill').style.width='0%';
    }
    const now=q.pending+(q.current?1:0);
    _pendingKeys=q.pending_keys||{};
    if(mode==='detail') syncPendingCells();
    /* file restauree apres redemarrage (en pause) : proposer de reprendre */
    if(!_resumeToastShown&&q.paused&&now>0){
      _resumeToastShown=true;
      const t=document.getElementById('toast');
      t.innerHTML='⏸ '+now+' génération(s) en attente — file en pause · <a href="#" style="color:#bff;font-weight:bold">reprendre</a>';
      t.querySelector('a').onclick=(e)=>{e.preventDefault();queueCtl('resume');t.style.opacity='0';t.style.pointerEvents='none';};
      t.style.opacity='1';t.style.pointerEvents='auto';
      clearTimeout(t._tm);
      t._tm=setTimeout(()=>{t.style.opacity='0';t.style.pointerEvents='none';},15000);
    }
    if(now===0&&lastQ>0){playDone();notifyDone();} /* toutes les generations sont terminees */
    document.getElementById('tabP').innerHTML='Génération'+(now>0?' <span class="busyDot">⏳</span>':'');
    if(mode==='prog'){progUpdate();}
    else if(now===0&&lastQ!==0&&lastQ!==-1){await refresh();render();}
    else if(now<lastQ){await refresh();render();}
    lastQ=now;
  }catch(e){}
}
/* notification systeme (Windows) en fin de file — optionnelle (Options) */
function notifyDone(){
  if(!(S.settings&&S.settings.notify_done)) return;
  if(!('Notification' in window)||Notification.permission!=='granted') return;
  try{
    const n=new Notification('PortraitForge',{
      body:'✅ Toutes les générations sont terminées.',
      icon:'/app.ico', tag:'pf-done'});
    n.onclick=()=>{window.focus();n.close();};
  }catch(e){}
}
/* carillon doux (do-mi-sol) quand toute la file de generation est terminee */
let _audioCtx=null;
function playDone(){
  try{
    if(!_audioCtx) _audioCtx=new (window.AudioContext||window.webkitAudioContext)();
    const ctx=_audioCtx;
    if(ctx.state==='suspended') ctx.resume();
    const t0=ctx.currentTime;
    [[523.25,0],[659.25,0.18],[783.99,0.36]].forEach(([f,dt])=>{
      const o=ctx.createOscillator(),g=ctx.createGain();
      o.type='sine';o.frequency.value=f;
      g.gain.setValueAtTime(0,t0+dt);
      g.gain.linearRampToValueAtTime(0.10,t0+dt+0.02);
      g.gain.exponentialRampToValueAtTime(0.0001,t0+dt+1.4);
      o.connect(g);g.connect(ctx.destination);
      o.start(t0+dt);o.stop(t0+dt+1.5);
    });
  }catch(e){}
}
/* fanfare courte (sol-do-mi-sol aigu, triangle) quand un export se termine sans erreur :
   distincte du carillon de fin de generation */
function playExported(){
  try{
    if(!_audioCtx) _audioCtx=new (window.AudioContext||window.webkitAudioContext)();
    const ctx=_audioCtx;
    if(ctx.state==='suspended') ctx.resume();
    const t0=ctx.currentTime;
    [[392.00,0,0.5],[523.25,0.11,0.5],[659.25,0.22,0.5],[1046.50,0.36,1.3]].forEach(([f,dt,len])=>{
      const o=ctx.createOscillator(),g=ctx.createGain();
      o.type='triangle';o.frequency.value=f;
      g.gain.setValueAtTime(0,t0+dt);
      g.gain.linearRampToValueAtTime(0.12,t0+dt+0.015);
      g.gain.exponentialRampToValueAtTime(0.0001,t0+dt+len);
      o.connect(g);g.connect(ctx.destination);
      o.start(t0+dt);o.stop(t0+dt+len+0.05);
    });
  }catch(e){}
}
/* clic droit sur une vignette = image en taille reelle */
let lbCtx=null;
function lbClose(){document.getElementById('lb').style.display='none';
  document.getElementById('lbimg').src='';lbCtx=null;
  /* la pop-in "toutes les versions" restee derriere : rafraichir selections + image globale */
  const vp=document.getElementById('verpop');
  if(verAllStem&&vp&&vp.style.display==='block'){
    const sc=vp.scrollTop;
    verOpenAll(null,verAllStem);
    vp.scrollTop=sc;
  }
}
async function lbOpen(mode){
  const src=document.getElementById('lbimg').getAttribute('src');
  if(src) await fetch('/api/open',{method:'POST',body:JSON.stringify({url:src,mode:mode})});
}
/* zoom sur un original (clic droit) : nom du fichier sous l'image + copie */
function lbNameUpdate(full){
  const box=document.getElementById('lbname');
  const m=!lbCtx&&/^\/img\/original\/(.+)$/.exec(full||'');
  if(!m){box.style.display='none';return;}
  const stem=decodeURIComponent(m[1]);
  const p=(S.portraits||[]).find(x=>x.stem===stem);
  document.getElementById('lbnameTxt').textContent=p?p.name:stem+'.png';
  box.style.display='flex';
}
function lbCopyName(){
  const t=document.getElementById('lbnameTxt').textContent;
  navigator.clipboard.writeText(t)
    .then(()=>toast(T('📋 Nom copié : ')+t))
    .catch(()=>toast(T('❌ Copie impossible')));
}
function lbShow(full){
  const lbi=document.getElementById('lbimg');
  const ob=document.getElementById('lborigbox');
  lbApplyMode();
  lbNameUpdate(full);
  if(lbCtx){
    document.getElementById('lborig').src='/img/original/'+lbCtx.stem;
    document.getElementById('lborigcap').textContent='original';
    ob.style.display='';
    /* sous l'original : l'image actuellement selectionnee pour ce style */
    const selbox=document.getElementById('lbselbox');
    const selF=effSel(lbCtx.style+'/'+lbCtx.stem);
    if(selF){
      const cur=(selF===lbCtx.files[lbCtx.idx]);
      const si=document.getElementById('lbsel');
      si.src='/img/var/'+lbCtx.style+'/'+lbCtx.stem+'/'+selF;
      /* dore uniquement si la selection est aussi l'image globale */
      const fcs=finalChoice(lbCtx.stem);
      si.className=(fcs&&!fcs.original&&fcs.style===lbCtx.style&&fcs.file===selF)?'isglob':'';
      document.getElementById('lbselcap').textContent=
        cur?'sélection actuelle (= image affichée)':'sélection actuelle';
      selbox.style.display='';
    }else{
      selbox.style.display='none';
    }
  }else{
    ob.style.display='none';
    lbi.className='';
    lbi.removeAttribute('data-ref');
    lbWordsUpdate(null);
    document.getElementById('lbdartist').textContent='';
    document.getElementById('lbRowNav').style.display='none';
  }
  lbi.src=full;
  /* chemin + resolution + date + mots : via l'infobulle stylee (data-tip/data-ref) */
  lbi.removeAttribute('title');
  lbi.setAttribute('data-tip',decodeURIComponent(full.replace('/img/','')));
  if(lbCtx) lbi.setAttribute('data-ref',lbCtx.style+'/'+lbCtx.stem+'/'+lbCtx.files[lbCtx.idx]);
  lbi.onload=()=>{
    const res=lbi.naturalWidth+'×'+lbi.naturalHeight+' (100%)';
    const base=decodeURIComponent(full.replace('/img/',''));
    lbi.setAttribute('data-tip',base+' — '+res);
    const D=document.getElementById('lbdD');
    if(D&&D.getAttribute('data-ref')===lbi.getAttribute('data-ref'))
      D.setAttribute('data-tip','consultée — '+base+' — '+res);
  };
  const wallNav=!!(lbCtx&&lbCtx.wall&&lbCtx.wall.refs.length>1);
  const nav=wallNav||(lbCtx&&lbCtx.files.length>1);
  document.getElementById('lbPrev').style.display=nav?'':'none';
  document.getElementById('lbNext').style.display=nav?'':'none';
  document.getElementById('lbCount').style.display=lbCtx?'':'none';
  document.getElementById('lbCount').textContent=
    wallNav?((lbCtx.wall.i+1)+' / '+lbCtx.wall.refs.length)
           :(lbCtx?((lbCtx.idx+1)+' / '+lbCtx.files.length):'');
  document.getElementById('lbDel').style.display=lbCtx?'':'none';
  const sb=document.getElementById('lbSel');
  sb.style.display=lbCtx?'':'none';
  document.getElementById('lbRegen').style.display=lbCtx?'':'none';
  document.getElementById('lbCustom').style.display=lbCtx?'':'none';
  /* pas d'infos de generation dans le PNG (upload/custom) : cacher Regeneration */
  if(lbCtx){
    const cur=full;
    fetch('/api/geninfo?path='+encodeURIComponent(lbCtx.style+'/'+lbCtx.stem+'/'+lbCtx.files[lbCtx.idx]))
      .then(r=>r.json()).then(d=>{
        if(document.getElementById('lbimg').getAttribute('src')===cur)
          document.getElementById('lbRegen').style.display=d.has_info?'':'none';
      }).catch(()=>{});
  }
  if(lbCtx){
    const f=lbCtx.files[lbCtx.idx];
    const isSel=(effSel(lbCtx.style+'/'+lbCtx.stem)===f);
    const gb=document.getElementById('lbGlobal');
    const ref=lbCtx.style+'/'+f;
    const fc=finalChoice(lbCtx.stem);
    const isGlob=!!(fc&&fc.style===lbCtx.style&&fc.file===f);
    /* cadre vert = image affichee selectionnee ; + dore = aussi image globale */
    lbi.className=isSel?('issel'+(isGlob?' isglob':'')):'';
    /* le groupe (style) affiche porte l'image globale du perso : selectionner
       la rend aussi globale -> un seul bouton fusionne */
    const groupGlob=!!(fc&&!fc.original&&fc.style===lbCtx.style);
    if(groupGlob){
      gb.style.display='none';
      sb.textContent=isSel?(isGlob?'✓ Sélectionnée · ★ globale':'✓ Sélectionnée'):'✓ Sélectionner (devient ★ globale)';
      sb.title='l\'image globale du personnage est dans ce groupe : la sélection l\'emporte avec elle';
    }else{
      gb.style.display='';
      sb.textContent=isSel?'✓ Sélectionnée':'✓ Sélectionner cette image';
      sb.title='raccourci : Entrée ou ↑';
      const explicit=(S.final[lbCtx.stem]===ref);
      gb.textContent=isGlob?('★ Image globale'+(explicit?'':' (auto)')):'☆ Définir comme globale';
      gb.className=isGlob?'isglobal':'';
    }
    sb.className=isSel?'seldone':'selaction';
    document.getElementById('lbdartist').textContent=styleLabel(lbCtx.style);
    /* navigation entre personnages (haut-gauche) : etat des boutons */
    document.getElementById('lbRowNav').style.display='flex';
    document.getElementById('lbRowPrev').disabled=!lbNextRow(lbCtx.stem,-1,1);
    document.getElementById('lbRowNext').disabled=!lbNextRow(lbCtx.stem,1,1);
    /* mode dense : remplir la grille A (original) B (globale) C (selection) D (consultee) */
    if(S.settings&&S.settings.lb_dense){
      document.getElementById('lbdA').src='/img/original/'+lbCtx.stem;
      const B=document.getElementById('lbdB'),eB=document.getElementById('lbdemptyB');
      if(fc&&!fc.none){
        B.src=fc.original?('/img/original/'+lbCtx.stem):('/img/var/'+fc.style+'/'+lbCtx.stem+'/'+fc.file);
        B.title='★ globale — '+(fc.original?'texture originale':styleLabel(fc.style))+' · clic : afficher';
        B.style.display='';eB.style.display='none';
      }else{
        B.style.display='none';B.removeAttribute('src');eB.style.display='flex';
        eB.textContent=(fc&&fc.none)?'aucun envoi (choix explicite)':'pas d\'image globale';
      }
      const selF2=effSel(lbCtx.style+'/'+lbCtx.stem);
      const C=document.getElementById('lbdC'),eC=document.getElementById('lbdemptyC');
      if(selF2){
        C.src='/img/var/'+lbCtx.style+'/'+lbCtx.stem+'/'+selF2;
        C.title='sélection — '+styleLabel(lbCtx.style)+' · clic : afficher';
        C.style.display='';eC.style.display='none';
      }else{C.style.display='none';C.removeAttribute('src');eC.style.display='flex';}
      const D=document.getElementById('lbdD');
      D.src=full;
      D.removeAttribute('title');
      D.setAttribute('data-tip','consultée — '+decodeURIComponent(full.replace('/img/','')));
      D.setAttribute('data-ref',lbCtx.style+'/'+lbCtx.stem+'/'+f);
      D.className=lbi.className; /* cadres vert (selection) / dore (globale) */
    }
    lbWordsUpdate(lbCtx.style+'/'+lbCtx.stem+'/'+f);
  }
  if(!lbCtx) document.getElementById('lbGlobal').style.display='none';
  document.getElementById('lb').style.display='block';
}
function lbNav(d){
  if(lbCtx&&lbCtx.wall&&lbCtx.wall.refs.length){
    /* mode mur Generation : navigation sur toutes les images affichees */
    const w=lbCtx.wall;
    w.i=(w.i+d+w.refs.length)%w.refs.length;
    const mm=w.refs[w.i].match(/^([^/]+)\/([^/]+)\/(.+)$/);
    if(!mm) return;
    const files=S.variants[mm[1]+'/'+mm[2]]||[];
    lbCtx={style:mm[1],stem:mm[2],
           files:files.length?files:[mm[3]],
           idx:Math.max(0,files.indexOf(mm[3])),wall:w};
    lbShow('/img/var/'+w.refs[w.i]);
    return;
  }
  if(!lbCtx||lbCtx.files.length<2) return;
  const n=lbCtx.files.length;
  lbCtx.idx=(lbCtx.idx+d+n)%n;
  lbShow('/img/var/'+lbCtx.style+'/'+lbCtx.stem+'/'+lbCtx.files[lbCtx.idx]);
}
/* ligne suivante / precedente (meme style) ayant au moins minImgs variantes */
function lbNextRow(afterStem,dir,minImgs){
  dir=dir||1;
  minImgs=minImgs||1;
  const ps=visiblePortraits();
  let i=ps.findIndex(p=>p.stem===afterStem);
  for(let j=i+dir;j>=0&&j<ps.length;j+=dir){
    if((S.variants[lbCtx.style+'/'+ps[j].stem]||[]).length>=minImgs) return ps[j].stem;
  }
  return null;
}
/* ---------- mode d'affichage du zoom : classique / dense (A B / C D) ---------- */
/* cadre "mots de la generation" : extras + prompt complet de l'image consultee */
const _esc=t=>String(t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function lbWordsUpdate(ref){
  const el=document.getElementById('lbwords');
  el.dataset.ref=ref||'';
  if(!ref){el.style.display='none';return;}
  let gp=_gpCache[ref];
  if(gp===undefined||gp===null){
    try{gp=await (await fetch('/api/genparams?path='+encodeURIComponent(ref))).json();}catch(e){gp={};}
    _gpCache[ref]=gp;
  }
  if(el.dataset.ref!==ref) return; /* on a navigue entre-temps */
  if(!gp.positive){el.style.display='none';return;}
  el.style.display='';
  let h='';
  if(gp.pos_extra) h+='<div><span class="lbwlbl">mots ajoutés :</span> '+_esc(gp.pos_extra)+'</div>';
  if(gp.neg_extra) h+='<div><span class="lbwlbl">négatif :</span> '+_esc(gp.neg_extra)+'</div>';
  h+='<div style="color:#9ab'+((gp.pos_extra||gp.neg_extra)?';margin-top:6px':'')+'">'+_esc(gp.positive)+'</div>';
  el.innerHTML=h;
}
/* couleur du fond derriere les images du zoom (blanc / gris / noir) */
const _LBBG={white:'#fff',grey:'#3a3f48',black:'#000'};
function lbApplyBg(){
  const v=(S&&S.settings&&S.settings.lb_bg)||'grey';
  document.getElementById('lb').style.setProperty('--lbbg',_LBBG[v]||_LBBG.grey);
  for(const b of document.querySelectorAll('#lbBgSel button'))
    b.classList.toggle('on',b.dataset.bg===v);
}
function lbSetBg(v){
  (S.settings=S.settings||{}).lb_bg=v;
  lbApplyBg();
  fetch('/api/settings',{method:'POST',body:JSON.stringify({lb_bg:v})}).catch(()=>{});
}
function lbApplyMode(){
  /* mode dense = comparer les versions d'un style : sans contexte (zoom sur
     un original), affichage classique, sinon la grille resterait vide */
  const dense=!!(S&&S.settings&&S.settings.lb_dense)&&!!lbCtx;
  lbApplyBg();
  /* cadre des mots de generation : colonne de droite en dense (aligne avec le
     haut de l'image D), flottant bas-droite en classique */
  const w=document.getElementById('lbwords');
  w.classList.toggle('lbwclassic',!dense);
  if(dense) document.getElementById('lbdlow').insertBefore(w,document.getElementById('lbdbtns'));
  else document.getElementById('lbwrap').appendChild(w); /* classique : colonne a droite de l'image */
  document.getElementById('lbwrap').style.display=dense?'none':'';
  document.getElementById('lbbar').style.display=dense?'none':'';
  document.getElementById('lbdense').style.display=dense?'flex':'none';
  document.getElementById('lbModeBtn').textContent=dense?'▭':'▦';
  if(dense){
    const btns=document.getElementById('lbdbtns');
    for(const id of ['lbSel','lbGlobal','lbRegen','lbCustom','lbDel'])
      btns.appendChild(document.getElementById(id));
    let nav=document.getElementById('lbdnav');
    if(!nav){nav=document.createElement('div');nav.id='lbdnav';}
    for(const id of ['lbPrev','lbCount','lbNext']) nav.appendChild(document.getElementById(id));
    btns.appendChild(nav);
    document.getElementById('lbdcellD').appendChild(document.getElementById('lbicons'));
  }else{
    const bar=document.querySelector('#lbbar .lbrow');
    for(const id of ['lbPrev','lbCount','lbNext','lbSel','lbGlobal','lbRegen','lbCustom','lbDel'])
      bar.appendChild(document.getElementById(id));
    document.getElementById('lbimgbox').appendChild(document.getElementById('lbicons'));
  }
}
async function lbToggleMode(){
  const nv=!(S.settings&&S.settings.lb_dense);
  (S.settings=S.settings||{}).lb_dense=nv;
  lbApplyMode();
  if(lbCtx) lbShow('/img/var/'+lbCtx.style+'/'+lbCtx.stem+'/'+lbCtx.files[lbCtx.idx]);
  fetch('/api/settings',{method:'POST',body:JSON.stringify({lb_dense:nv})}).catch(()=>{});
}
/* boutons haut-gauche : personnage precedent / suivant (meme liste que Ctrl+fleches) */
function lbRowNav(d){
  if(!lbCtx) return;
  const nxt=lbNextRow(lbCtx.stem,d,1);
  if(nxt) lbGotoRow(nxt);
}
/* clic sur B (globale) ou C (selection) en mode dense : afficher cette image en D */
function lbdGoto(which){
  if(!lbCtx) return;
  let f=null;
  if(which==='C') f=effSel(lbCtx.style+'/'+lbCtx.stem);
  else{
    const fc=finalChoice(lbCtx.stem);
    if(fc&&!fc.original&&fc.style===lbCtx.style) f=fc.file;
  }
  const i=f?lbCtx.files.indexOf(f):-1;
  if(i<0) return;
  lbCtx.idx=i;
  lbShow('/img/var/'+lbCtx.style+'/'+lbCtx.stem+'/'+f);
}
/* survol de l'original : apercu de l'image globale du personnage */
function lbOrigHover(on){
  if(!lbCtx) return;
  const o=document.getElementById('lborig');
  const cap=document.getElementById('lborigcap');
  if(on){
    const fc=finalChoice(lbCtx.stem);
    if(!fc){cap.textContent='original (pas d\'image globale)';return;}
    if(fc.none){cap.textContent='aucun envoi (choix explicite)';return;}
    if(fc.original){cap.textContent='image globale = originale';return;}
    o.src='/img/var/'+fc.style+'/'+lbCtx.stem+'/'+fc.file;
    cap.textContent='image globale — '+styleLabel(fc.style);
  }else{
    o.src='/img/original/'+lbCtx.stem;
    cap.textContent='original';
  }
}
/* clic sur la vignette "selection actuelle" : afficher cette image */
function lbGotoSel(){
  if(!lbCtx) return;
  const selF=effSel(lbCtx.style+'/'+lbCtx.stem);
  const i=selF?lbCtx.files.indexOf(selF):-1;
  if(i<0) return;
  lbCtx.idx=i;
  lbShow('/img/var/'+lbCtx.style+'/'+lbCtx.stem+'/'+selF);
}
/* ouvre les images d'une ligne : par defaut l'image selectionnee si elle existe */
function lbGotoRow(stem){
  const key=lbCtx.style+'/'+stem;
  const files=S.variants[key]||[];
  if(!files.length){lbClose();return;}
  const sel=effSel(key);
  lbCtx={style:lbCtx.style,stem:stem,files:files,
         idx:sel?Math.max(0,files.indexOf(sel)):0};
  lbShow('/img/var/'+key+'/'+lbCtx.files[lbCtx.idx]);
  const row=document.getElementById('row-'+stem);
  if(row) row.scrollIntoView({block:'center'});
}
/* prochaine ligne restant "a trier" : plusieurs images (selectionnee ou pas),
   ou une seule image non selectionnee. Les lignes a 1 image deja selectionnee
   sont sautees. */
function lbNextRowToSort(afterStem){
  const ps=visiblePortraits();
  let i=ps.findIndex(p=>p.stem===afterStem);
  for(let j=i+1;j<ps.length;j++){
    const key=lbCtx.style+'/'+ps[j].stem;
    const files=S.variants[key]||[];
    if(!files.length) continue;
    if(files.length>1) return ps[j].stem;
    if(effSel(key)!==files[0]) return ps[j].stem;
  }
  return null;
}
async function lbSelect(){
  if(!lbCtx) return;
  const sk=lbCtx.style;
  const key=sk+'/'+lbCtx.stem;
  const f=lbCtx.files[lbCtx.idx];
  await fetch('/api/select',{method:'POST',body:JSON.stringify({key:key,file:f})});
  S.selections[key]=f;
  await syncGlobalWithSelection(lbCtx.stem,sk,f);
  render();
  const nxt=lbNextRowToSort(lbCtx.stem);
  if(nxt){lbGotoRow(nxt);}
  else{lbClose();toast('🎉 Tri terminé pour '+styleLabel(sk)+' !');}
}
async function lbSetGlobal(){
  if(!lbCtx) return;
  const ref=lbCtx.style+'/'+lbCtx.files[lbCtx.idx];
  const nv=(S.final[lbCtx.stem]===ref)?null:ref;
  await fetch('/api/final',{method:'POST',body:JSON.stringify({stem:lbCtx.stem,ref:nv})});
  if(nv) S.final[lbCtx.stem]=nv; else delete S.final[lbCtx.stem];
  render(); /* rafraichir la vue derriere (etoile globale, colonne Choix...) */
  lbShow('/img/var/'+lbCtx.style+'/'+lbCtx.stem+'/'+lbCtx.files[lbCtx.idx]);
  render();
  toast(nv?'★ Image globale définie pour ce personnage':'Image globale retirée (retour automatique)');
}
/* pre-remplit le popup (deja ouvert via showPop) avec les parametres de
   generation d'une image (reponse de /api/genparams) */
function popApplyGenParams(gp){
  document.getElementById('popTitle').textContent='Régénérer (paramètres de cette image)';
  if(gp.denoise!=null){document.getElementById('popDn').value=gp.denoise;dnExplain();}
  if(gp.lora_strength!=null) document.getElementById('popLora').value=gp.lora_strength;
  if(gp.cnet_strength!=null) document.getElementById('popCnet').value=gp.cnet_strength;
  if(gp.cnet_end!=null) document.getElementById('popCend').value=gp.cnet_end;
  if(gp.seed!=null){
    /* proposer la reutilisation de la seed, DESACTIVEE par defaut (aleatoire) */
    const ps=document.getElementById('popSeed');
    ps.value='';
    ps.dataset.imgseed=gp.seed;
    document.getElementById('popSeedReuseWrap').style.display='';
    document.getElementById('popSeedReuse').checked=false;
  }
  /* decoupage du prompt : les mots hors prompt de base du style sont ceux
     propres a l'image (tags du perso, cadrage, mots ajoutes au popup) */
  const _tokSet=s=>new Set((s||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean));
  const _toks=s=>(s||'').split(',').map(x=>x.trim()).filter(Boolean);
  const bp=_tokSet(gp.base_pos);
  /* champs +/− : seulement les mots AJOUTES A LA MAIN lors de la generation
     de cette image. Tout ce qui est automatique (sexe, tags auto, cadrage,
     regard, mots du perso) est reinjecte a chaque generation et visible dans
     l'apercu "ce qui sera envoye" : on le retire des champs. */
  const posEl=document.getElementById('popPos'), negEl=document.getElementById('popNeg');
  delete posEl.dataset.noauto;
  const imgPos=(gp.base_pos&&gp.positive)
    ?_toks(gp.positive).filter(t=>!bp.has(t.toLowerCase()))
    :_toks(gp.pos_extra);
  const imgNeg=_toks(gp.neg_extra);
  /* champs vides le temps du filtrage (pas de clignotement des mots auto) ;
     sans perso ou si l'apercu echoue : mots de l'image non filtres */
  const fallback=()=>{posEl.value=imgPos.join(', ');negEl.value=imgNeg.join(', ');};
  posEl.value='';negEl.value='';
  if(!(popCtx&&popCtx.stem)) fallback();
  if(popCtx&&popCtx.stem){
    const ctx=popCtx;
    fetch('/api/prompt_preview',{method:'POST',body:JSON.stringify({style:ctx.style,stem:ctx.stem})})
      .then(r=>r.json()).then(pv=>{
        if(popCtx!==ctx||!pv||!pv.parts) return; /* popup ferme / change entre-temps */
        const P=pv.parts;
        /* mots auto actuels + termes de cadrage/regard (pilotes par la Qualification,
           y compris ceux d'anciennes images generees avec d'autres reglages) */
        const autoPos=_tokSet([P.sex&&P.sex.pos,P.tags,P.framing&&P.framing.pos,P.gaze,P.words&&P.words.pos,
          'portrait, upper body, full body, standing, head to toe, feet out of frame, looking ahead, looking at viewer'].join(','));
        const autoNeg=_tokSet([P.sex&&P.sex.neg,P.framing&&P.framing.neg,P.words&&P.words.neg,
          'full body, portrait, close-up, cropped legs, 1boy, male focus, 1girl, female'].join(','));
        posEl.value=imgPos.filter(t=>!autoPos.has(t.toLowerCase())).join(', ');
        negEl.value=imgNeg.filter(t=>!autoNeg.has(t.toLowerCase())).join(', ');
        popPreviewRefresh(true);
      }).catch(()=>{if(popCtx===ctx) fallback();});
  }
  /* prompt complet de l'image (lecture seule, replie par defaut) : mots
     propres a l'image surlignes par rapport au prompt de base du style */
  if(gp.positive){
    const mark=(txt,bs)=>_toks(txt).map(t=>bs.has(t.toLowerCase())?_esc(t)
      :'<span class="pfx">'+_esc(t)+'</span>').join(', ');
    document.getElementById('popFullPos').innerHTML=
      gp.base_pos?mark(gp.positive,bp):_esc(gp.positive);
    document.getElementById('popFullNeg').innerHTML=
      gp.base_neg?mark(gp.negative||'',_tokSet(gp.base_neg)):_esc(gp.negative||'');
    document.getElementById('pfLegend').style.display=gp.base_pos?'':'none';
    document.getElementById('popFullSec').style.display='';
  }
  /* quantite : celle configuree (les seeds s'incrementent par exemplaire) */
  if(gp.model){
    /* recaler le checkpoint sur celui de l'image (nom sans extension) */
    const base=c=>{
      let s=c;
      const i=Math.max(s.lastIndexOf('/'),s.lastIndexOf(String.fromCharCode(92)));
      if(i>=0) s=s.slice(i+1);
      const j=s.lastIndexOf('.');
      return j>0?s.slice(0,j):s;
    };
    if(_ckptList){const hit=_ckptList.find(c=>base(c)===gp.model);if(hit) fillPopCkpt(hit);}
    else fetch('/api/checkpoints').then(r=>r.json()).then(d=>{
      _ckptList=d.checkpoints;const hit=_ckptList.find(c=>base(c)===gp.model);
      if(hit) fillPopCkpt(hit);}).catch(()=>{});
  }
  /* relance ponctuelle : ne pas memoriser ces valeurs dans le style */
  document.getElementById('popMemo').checked=false;
  popPreviewRefresh(true); /* champ positif pre-rempli + tags auto non reinjectes */
}
async function lbRegen(ev){
  if(!lbCtx) return;
  /* ouvre le popup pre-rempli avec les parametres de generation de CETTE image */
  const f=lbCtx.files[lbCtx.idx];
  let gp={};
  try{
    gp=await (await fetch('/api/genparams?path='+
      encodeURIComponent(lbCtx.style+'/'+lbCtx.stem+'/'+f))).json();
  }catch(e){}
  showPop(ev,lbCtx.style,lbCtx.stem,'custom');
  popApplyGenParams(gp);
}
/* bouton ⟳ d'une vignette de "toutes les versions" : popup pre-rempli avec
   les parametres de CETTE image, ou popup custom vierge si l'image n'a pas
   d'infos de generation (upload, categorie Custom...) */
async function verRegen(ev,key,f){
  ev.stopPropagation();ev.preventDefault();
  const [sk,stem]=key.split(/\/(.+)/);
  let gp={};
  try{
    gp=await (await fetch('/api/genparams?path='+encodeURIComponent(key+'/'+f))).json();
  }catch(e){}
  showPop(ev,sk,stem,'custom');
  if(Object.keys(gp).length) popApplyGenParams(gp);
}
/* bouton ★ d'une vignette selectionnee : en faire l'image globale du perso */
async function verSetGlobal(ev,key,f){
  ev.stopPropagation();ev.preventDefault();
  const [sk,stem]=key.split(/\/(.+)/);
  const ref=sk+'/'+f;
  const nv=(S.final[stem]===ref)?null:ref;
  await fetch('/api/final',{method:'POST',body:JSON.stringify({stem:stem,ref:nv})});
  if(nv) S.final[stem]=ref; else delete S.final[stem];
  const g=document.getElementById('vglobrow');
  if(g&&verAllStem) g.innerHTML=verGlobRowHtml(verAllStem);
  toast(nv?'★ Image globale définie pour '+stem:'Image globale retirée (retour automatique)');
}
function lbCustom(ev){
  if(!lbCtx) return;
  showPop(ev,lbCtx.style,lbCtx.stem,'custom');
}
async function lbDelete(){
  if(!lbCtx) return;
  const stem=lbCtx.stem, idx=lbCtx.idx, sk=lbCtx.style;
  const key=sk+'/'+stem;
  const f=lbCtx.files[idx];
  /* optimiste : image suivante affichee IMMEDIATEMENT, suppression et
     resynchronisation en arriere-plan */
  lbCtx.files.splice(idx,1);
  const local=S.variants[key];
  if(local){
    const i=local.indexOf(f);
    if(i>=0) local.splice(i,1);
    if(!local.length) delete S.variants[key];
  }
  if(S.selections[key]===f) S.selections[key]=null;
  if(lbCtx.wall){
    /* mode mur Generation : retirer l'image du mur et montrer la suivante */
    const w=lbCtx.wall;
    const wi=w.refs.indexOf(sk+'/'+stem+'/'+f);
    if(wi>=0){
      w.refs.splice(wi,1);
      if(wi<w.i) w.i--;
    }
    _progWallKey=''; /* resynchroniser le mur derriere */
    if(w.refs.length){
      w.i=Math.min(w.i,w.refs.length-1);
      lbNav(0);
    }else lbClose();
  }else if(lbCtx.files.length){
    lbCtx.idx=Math.min(idx,lbCtx.files.length-1);
    lbShow('/img/var/'+key+'/'+lbCtx.files[lbCtx.idx]);
  }else{
    /* plus d'image pour ce personnage : retour a l'affichage precedent */
    lbClose();
  }
  deleteVariant(sk,stem,f).then(()=>refresh()).then(()=>render()).catch(()=>{});
}
document.addEventListener('contextmenu',e=>{
  const im=e.target;
  if(im.tagName!=='IMG') return;
  const src=im.getAttribute('src')||'';
  if(!src.startsWith('/thumb/')&&!src.startsWith('/img/')) return;
  e.preventDefault();
  const full=src.replace('/thumb/','/img/');
  lbCtx=null;
  const m=full.match(/^\/img\/var\/([^/]+)\/([^/]+)\/(.+)$/);
  if(m){
    const files=S.variants[m[1]+'/'+m[2]]||[];
    if(files.length) lbCtx={style:m[1],stem:m[2],files:files,idx:Math.max(0,files.indexOf(m[3]))};
    /* zoom depuis le mur Generation : fleches / molette = TOUT le mur,
       dans l'ordre affiche (pas seulement les variantes du personnage) */
    const wallEl=im.closest('#progWall');
    if(wallEl&&lbCtx){
      const refs=[...wallEl.children].map(c=>c.dataset.k).filter(Boolean);
      lbCtx.wall={refs:refs,i:Math.max(0,refs.indexOf(m[1]+'/'+m[2]+'/'+m[3]))};
    }
  }
  lbShow(full);
});
window.addEventListener('resize',()=>{const h=document.querySelector('header').offsetHeight;
  document.documentElement.style.setProperty('--headh',(h+8)+'px');
  measureMixSticky();setupMwrap();});
/* fleches du clavier : defilement des matrices (Vue d'ensemble / Selection globale) */
document.addEventListener('keydown',e=>{
  if(mode!=='mix'&&mode!=='matrix') return;
  if(document.getElementById('lb').style.display==='block') return;
  if(document.getElementById('verpop').style.display==='block') return;
  if(document.getElementById('pop').style.display==='block') return;
  if(document.getElementById('optpop').style.display==='block') return;
  if(e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA'||e.target.tagName==='SELECT') return;
  const step={ArrowLeft:[-240,0],ArrowRight:[240,0],ArrowUp:[0,-200],ArrowDown:[0,200]}[e.key];
  if(!step) return;
  const mw=document.querySelector('.mwrap');
  if(!mw) return;
  e.preventDefault();
  mw.scrollLeft+=step[0];
  mw.scrollTop+=step[1];
});

/* molette dans le zoom : image precedente / suivante */
document.getElementById('lb').addEventListener('wheel',e=>{
  if(lbCtx&&(lbCtx.files.length>1||(lbCtx.wall&&lbCtx.wall.refs.length>1))){
    e.preventDefault();
    lbNav(e.deltaY>0?1:-1);
  }
},{passive:false});
document.addEventListener('keydown',e=>{
  /* popup Regenerer/Custom (ou Options) ouvert : aucun raccourci de
     l'interface en dessous ne doit reagir (Suppr, fleches, Entree...) ;
     Echap ne ferme que ce popup */
  if(document.getElementById('pop').style.display==='block'||
     document.getElementById('optpop').style.display==='block'){
    if(e.key==='Escape'){hidePop();optClose();hideCtx();}
    /* Entree dans le popup de generation = Lancer ; sauf dans une zone de
       texte multiligne (retour a la ligne) et sur un bouton (Entree l'active
       deja : evite un double lancement si Annuler a le focus) */
    else if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&popCtx&&
            document.getElementById('pop').style.display==='block'&&
            !(e.target&&/TEXTAREA|BUTTON/.test(e.target.tagName))){
      e.preventDefault();
      launchRegen();
    }
    return;
  }
  /* saisie dans un champ : laisser le clavier au champ */
  if(e.target&&(e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA'||e.target.tagName==='SELECT')){
    if(e.key==='Escape') e.target.blur();
    return;
  }
  if(e.key==='Escape'){hidePop();lbClose();hideCtx();verClose();optClose();helpClose();supClose();return;}
  if(e.key==='?'){e.preventDefault();helpOpen();return;}
  /* Ctrl+Z : restaurer la derniere image supprimee */
  if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&(e.key==='z'||e.key==='Z')){
    e.preventDefault();undoDelete();return;
  }
  if(document.getElementById('lb').style.display==='block'){
    if(e.ctrlKey&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
      /* Ctrl+→ : ligne suivante (>=1 image) / Ctrl+← : precedente.
         Avec Alt : seulement les lignes ayant >=2 images. */
      e.preventDefault();
      if(lbCtx){
        const dir=(e.key==='ArrowRight')?1:-1;
        const nxt=lbNextRow(lbCtx.stem,dir,e.altKey?2:1);
        if(nxt) lbGotoRow(nxt);
      }
    }
    else if(e.key==='ArrowLeft'){e.preventDefault();lbNav(-1);}
    else if(e.key==='ArrowRight'){e.preventDefault();lbNav(1);}
    else if(e.key==='Enter'||e.key==='ArrowUp'){e.preventDefault();lbSelect();}
    else if(e.key==='Delete'||e.key==='ArrowDown'){e.preventDefault();lbDelete();}
  }
  else if(verAllStem&&document.getElementById('verpop').style.display==='block'){
    /* pop-in "toutes les versions" : fleches = portrait precedent / suivant */
    if(e.key==='ArrowLeft'){e.preventDefault();verNav(-1);}
    else if(e.key==='ArrowRight'){e.preventDefault();verNav(1);}
  }
});
/* ---------- aide : raccourcis clavier (bouton ? ou touche ?) ---------- */
function helpOpen(){
  const row=(k,txt)=>'<tr><td class="hk">'+k+'</td><td>'+txt+'</td></tr>';
  document.getElementById('helppop').innerHTML=
    '<h3>⌨ Raccourcis clavier</h3>'+
    '<h4>Partout</h4><table class="helptbl">'+
    row('Échap','fermer le popup / zoom / menu ouvert')+
    row('Ctrl+Z','restaurer la dernière image supprimée')+
    row('?','cette aide')+
    '</table><h4>Vue d\'ensemble / Sélection globale</h4><table class="helptbl">'+
    row('↑ ↓ ← →','faire défiler le tableau')+
    '</table><h4>Par style</h4><table class="helptbl">'+
    row('↑ / ↓','personnage précédent / suivant')+
    row('← / →','style précédent / suivant')+
    row('1 … 9','sélectionner la variante n°N du personnage courant (re-appui : désélectionner)')+
    row('Suppr','supprimer la vignette survolée')+
    '</table><h4>Zoom (comparaison)</h4><table class="helptbl">'+
    row('← / →','image précédente / suivante')+
    row('Entrée ou ↑','sélectionner l\'image affichée')+
    row('Suppr ou ↓','supprimer l\'image affichée')+
    row('Ctrl+← / Ctrl+→','personnage précédent / suivant (Alt : seulement ceux à ≥2 images)')+
    row('molette','image précédente / suivante')+
    '</table><h4>Toutes les versions</h4><table class="helptbl">'+
    row('← / →','portrait précédent / suivant')+
    '</table>'+
    '<div style="display:flex;justify-content:flex-end;margin-top:12px"><a class="kofilnk" href="'+KOFI_URL+'" target="_blank" rel="noopener" title="soutenir le créateur de PortraitForge sur Ko-fi">☕ Soutenir</a><button onclick="helpClose()">Fermer</button></div>';
  document.getElementById('helppop').style.display='block';
  document.getElementById('helppopbg').style.display='block';
}
function helpClose(){
  const h=document.getElementById('helppop');
  if(h){h.style.display='none';document.getElementById('helppopbg').style.display='none';}
}
/* ---------- soutien : lien Ko-fi + popup discret (10e lancement, puis tous
   les 100 ; le serveur compte les lancements et pose S.support_due) ---------- */
const KOFI_URL='https://ko-fi.com/hypedigger';
function openKofi(){window.open(KOFI_URL,'_blank','noopener');}
function supOpen(){
  fetch('/api/support_seen',{method:'POST',body:'{}'}); /* une seule fois par lancement */
  document.getElementById('supOpt').checked=false;
  document.getElementById('suppop').style.display='block';
  document.getElementById('suppopbg').style.display='block';
}
function supClose(kofi){
  const p=document.getElementById('suppop');
  if(!p||p.style.display!=='block') return;
  p.style.display='none';document.getElementById('suppopbg').style.display='none';
  if(document.getElementById('supOpt').checked){
    fetch('/api/settings',{method:'POST',body:JSON.stringify({support_optout:true})});
    if(S&&S.settings) S.settings.support_optout=true;
  }
  if(kofi) openKofi();
}

/* ---------- info-bulle retardee (2 s) : actions des clics (attribut data-tip)
   + date de generation relative (attribut data-ref = style/stem/fichier) ---------- */
const _ageCache={};
const _gpCache={}; /* parametres de generation par image (mots, prompt...) */
function fmtAge(ts){
  const s=Math.max(0,Date.now()/1000-ts);
  if(s<60) return "à l'instant";
  const m=Math.floor(s/60); if(m<60) return 'il y a '+m+' minute'+(m>1?'s':'');
  const h=Math.floor(m/60); if(h<24) return 'il y a '+h+' heure'+(h>1?'s':'');
  const d=Math.floor(h/24); if(d<30) return 'il y a '+d+' jour'+(d>1?'s':'');
  const mo=Math.floor(d/30); if(mo<12) return 'il y a '+mo+' mois';
  const y=Math.floor(d/365); return 'il y a '+y+' an'+(y>1?'s':'');
}
/* mise en forme des infobulles : le nom/la description sur sa ligne, puis une
   ligne vide, puis CHAQUE action (clic gauche / clic droit / re-clic...) sur
   sa propre ligne (patterns FR et EN) */
const _TIP_ACT='(?:clic |re-clic |glisser |molette|left click|right click|click again|drag |wheel)';
function _fmtTipActions(d){
  d=String(d)
    .replace(new RegExp('\\s+—\\s+(?='+_TIP_ACT+')'),'\n\n')
    .replace(new RegExp('\\s*·\\s*(?='+_TIP_ACT+')','g'),'\n');
  /* ligne vide entre la description et la premiere action (sauf si le tip
     commence directement par une action, ou si la ligne vide existe deja) */
  if(!new RegExp('^'+_TIP_ACT).test(d)&&!new RegExp('\\n\\n'+_TIP_ACT).test(d))
    d=d.replace(new RegExp('([^\\n])\\n(?='+_TIP_ACT+')'),'$1\n\n');
  return d;
}
function _tipText(t){
  const parts=[];
  const ref=t.getAttribute('data-ref');
  if(ref&&typeof _ageCache[ref]==='number') parts.push('🕒 générée '+fmtAge(_ageCache[ref]));
  const gp=ref?_gpCache[ref]:null;
  if(gp&&gp.pos_extra) parts.push('✎ mots : '+gp.pos_extra);
  if(gp&&gp.neg_extra) parts.push('⊘ négatif : '+gp.neg_extra);
  const d=t.getAttribute('data-tip');
  if(d) parts.push(_fmtTipActions(d));
  return parts.join('\n');
}
let _tipTimer=null,_tipTarget=null;
function hideTip(){
  if(_tipTimer){clearTimeout(_tipTimer);_tipTimer=null;}
  _tipTarget=null;
  document.getElementById('clicktip').style.display='none';
}
document.addEventListener('mouseover',e=>{
  const t=e.target&&e.target.closest?e.target.closest('[data-tip]'):null;
  if(t===_tipTarget) return;
  hideTip();
  if(!t) return;
  _tipTarget=t;
  /* precharger date + mots de generation pendant le delai des 2 s */
  const ref=t.getAttribute('data-ref');
  const _tipRefresh=()=>{
    const tip=document.getElementById('clicktip');
    if(_tipTarget===t&&tip.style.display==='block') tip.textContent=_tipText(t);
  };
  if(ref&&_ageCache[ref]===undefined){
    _ageCache[ref]=null;
    fetch('/api/fmtime?path='+encodeURIComponent(ref)).then(r=>r.json()).then(d=>{
      if(d.mtime) _ageCache[ref]=d.mtime;
      _tipRefresh();
    }).catch(()=>{});
  }
  if(ref&&_gpCache[ref]===undefined){
    _gpCache[ref]=null;
    fetch('/api/genparams?path='+encodeURIComponent(ref)).then(r=>r.json()).then(d=>{
      _gpCache[ref]=d||{};
      _tipRefresh();
    }).catch(()=>{});
  }
  _tipTimer=setTimeout(()=>{
    if(_tipTarget!==t) return;
    const tip=document.getElementById('clicktip');
    tip.textContent=_tipText(t);
    if(!tip.textContent){hideTip();return;}
    tip.style.display='block';
    const r=t.getBoundingClientRect();
    let x=r.left+Math.min(30,r.width/2), y=r.bottom+8;
    if(x+tip.offsetWidth>window.innerWidth-8) x=window.innerWidth-8-tip.offsetWidth;
    if(y+tip.offsetHeight>window.innerHeight-8) y=r.top-tip.offsetHeight-8;
    tip.style.left=Math.max(4,x)+'px';
    tip.style.top=Math.max(4,y)+'px';
  },+t.getAttribute('data-tipdelay')||500); /* 0,5 s par defaut (data-tipdelay par element) */
});
document.addEventListener('mouseout',e=>{
  if(_tipTarget&&_tipTarget.contains(e.target)&&!_tipTarget.contains(e.relatedTarget)) hideTip();
});
document.addEventListener('mousedown',hideTip,true);
document.addEventListener('scroll',hideTip,true);

/* ---------- title natif -> infobulle stylee ----------
   les infobulles natives (title) apparaissent lentement et au bon vouloir du
   navigateur : on transfere chaque title vers data-tip (affichage en 500 ms,
   la ou les tips d'actions sur les images gardent leur delai de 2 s).
   Exception : OPTION, dont le menu deroulant natif ne recoit pas nos survols. */
function _titleToTip(root){
  if(!root||root.nodeType!==1) return;
  const els=root.querySelectorAll?[root,...root.querySelectorAll('[title]')]:[root];
  for(const el of els){
    const t=el.getAttribute&&el.getAttribute('title');
    if(!t||el.tagName==='OPTION') continue;
    el.setAttribute('data-tip',t); /* title re-assigne par le code : on remplace */
    if(!el.hasAttribute('data-tipdelay')) el.setAttribute('data-tipdelay','500');
    el.removeAttribute('title');
  }
}
_titleToTip(document.body);
new MutationObserver(muts=>{
  for(const m of muts){
    if(m.type==='childList'){for(const n of m.addedNodes) _titleToTip(n);}
    else if(m.type==='attributes'&&m.target.getAttribute('title')) _titleToTip(m.target);
  }
}).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['title']});

load();
