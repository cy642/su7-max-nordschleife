import {ROUTES} from './routes.mjs';
import {VEHICLES} from './vehicles.mjs';
import {WEATHERS,getWeather} from './weather.mjs';
import {TUNES,getTune} from './tuning.mjs';
import {DUEL_EMOTES,parseRoom} from './friend-room.mjs';
import {decodeChallenge,escapeHtml,readDriverName} from './ghost-challenge.mjs';

const $=id=>document.getElementById(id);
const inviteRoot='https://cy642.github.io/su7-max-nordschleife/?v=3.5.1#room=';
const rules='<p class="duelRules">支持 2–4 人同房竞速与 AI 补位混战；同款原厂车互不碰撞，支持尾流互吸、头顶昵称、赛中快捷气泡（1–6）与 3D 鸣笛（H）。</p>';
const privacy='<p class="duelNote">请使用游戏昵称，只与信任的好友分享房间码。直连可能向玩家显示公网 IP，公共中继转发加密的比赛数据。</p>';
const back='返回车库';
const AI_LABELS={
  '':'仅好友对决（无 AI）',
  club:'AI 补满 6 车 · 入门',
  sport:'AI 补满 6 车 · 运动',
  expert:'AI 补满 6 车 · 专家',
  master:'AI 补满 6 车 · 大师'
};

function course(setup){
  const r=ROUTES[setup.route],long=setup.mode==='full',drift=setup.rule==='drift';
  const tag=drift?'漂移对决':'极速对决';
  const cap=(setup.maxPlayers||2)+'人房';
  const aiTag=!drift&&setup.ai?' · '+AI_LABELS[setup.ai].replace('AI 补满 6 车 · ','6车混战/'):'';
  return '<div class="duelCourse"><span>'+r.name+'<small>'+VEHICLES[setup.vehicle].name+' · '+
    getWeather(setup.weather).label+' · '+tag+' · '+cap+aiTag+'</small></span><b>'+(long?'全圈':'短程')+' '+(long?r.length:r.sprint)/1000+' km</b></div>';
}

function hostEditor(setup,currentPlayers=2){
  const opt=(entries,cur,minVal=0)=>entries.map(([k,v])=>{
    const dis=typeof k==='number'&&k<minVal?' disabled':'';
    return '<option value="'+k+'"'+(String(k)===String(cur)?' selected':'')+dis+'>'+v+'</option>';
  }).join('');
  const isDrift=setup.rule==='drift';
  return '<div class="duelEditor" id="duelEditor">'+
    '<label>赛道<select id="duelRoute">'+opt(Object.values(ROUTES).map(r=>[r.id,r.name]),setup.route)+'</select></label>'+
    '<label>车型<select id="duelVehicle">'+opt(Object.values(VEHICLES).map(v=>[v.id,v.name]),setup.vehicle)+'</select></label>'+
    '<label>天气<select id="duelWeather">'+opt(Object.values(WEATHERS).map(w=>[w.id,w.label]),setup.weather)+'</select></label>'+
    '<label>赛程<select id="duelMode">'+opt([['sprint','短程'],['full','全圈']],setup.mode)+'</select></label>'+
    '<label>玩法<select id="duelRule">'+opt([['race','极速对决（冲线）'],['drift','漂移对决（漂移分）']],isDrift?'drift':'race')+'</select></label>'+
    '<label>人数上限<select id="duelMax">'+opt([[2,'2 人单挑'],[3,'3 人小队'],[4,'4 人派对']],setup.maxPlayers||2,currentPlayers)+'</select></label>'+
    '<label class="duelRulePick">AI 补位混战<select id="duelAi"'+(isDrift?' disabled':'')+'>'+
      opt(Object.entries(AI_LABELS),isDrift?'':(setup.ai||''))+'</select></label>'+
    '</div>';
}

function emoteBar(room){
  const who=room.lastEmote?(room.lastEmote.from==='me'?'你':escapeHtml(room.lastEmote.name||'好友')):'';
  const bubble=room.lastEmote
    ?'<div id="duelBubble" class="duelBubble '+(room.lastEmote.from==='me'?'me':'them')+'">'+who+'：'+escapeHtml(room.lastEmote.text)+'</div>'
    :'<div id="duelBubble" class="duelBubble" hidden></div>';
  const chips=DUEL_EMOTES.map((e,i)=>'<button type="button" class="duelEmote" data-emote="'+e.id+'" title="赛中按 '+(i+1)+' 快捷发送">'+e.text+'</button>').join('');
  return bubble+'<div class="duelEmotes" id="duelEmotes">'+chips+'</div>';
}

function statusStrip(room){
  const link=room.transport==='relay'?'🟡 中继':'🟢 直连';
  const rtt=room.rtt!=null?' · '+room.rtt+' ms':'';
  const openSlots=room.capacity()-room.playerCount();
  const inviteChip=!room.closed&&openSlots>0
    ?'<button type="button" class="duelInviteMini" id="lobbyCopyCode" title="复制邀请链接继续拉好友入房">房间 '+room.code+'（'+room.playerCount()+'/'+room.capacity()+'）复制</button>'
    :'<span class="duelCap">'+room.playerCount()+'/'+room.capacity()+' 人'+(room.aiCount()?' + '+room.aiCount()+' AI':'')+'</span>';
  const totalPlayed=room.wins.mine+room.wins.theirs+room.wins.draws;
  const scoreLabel=(room.lastResult?.party??room.isPartyMode())
    ?'本房夺冠 <b>'+room.wins.mine+'</b> / '+totalPlayed+' 局'
    :'本房战绩 <b>'+room.wins.mine+' : '+room.wins.theirs+'</b>'+(room.wins.draws?'（平 '+room.wins.draws+'）':'');
  const score=totalPlayed>0?'<span class="duelScore">'+scoreLabel+'</span>':'';
  return '<div class="duelStatus"><span class="duelNet">'+link+rtt+'</span>'+inviteChip+score+'</div>';
}

function copyText(text,hintEl,label){
  navigator.clipboard?.writeText ? navigator.clipboard.writeText(text).then(()=>{
    if(hintEl)hintEl.textContent=label+'已复制，发给好友即可。';
  }).catch(manual) : manual();
  function manual(){
    if(!hintEl)return;
    hintEl.textContent='请选择并复制下方内容：';
    const field=document.createElement('input');
    field.value=text;field.readOnly=true;field.className='manualCopy';hintEl.append(field);field.select();
  }
}

// All peer-supplied strings (driver nicknames) pass through readDriverName + escapeHtml.
export function friendScreens({dialog,exit,connect,openChallenge,getNick=()=>'',setNick=()=>{},timeString}){
  function entry(setup,invitation='',initialTab=''){
    const join=parseRoom(invitation);
    let pickedRule=setup.rule==='drift'?'drift':'race';
    let pickedMax=setup.maxPlayers||4;
    let pickedAi=setup.ai||'';
    const buildSetup=()=>{
      const out={route:setup.route,vehicle:setup.vehicle,weather:setup.weather,mode:setup.mode};
      if(pickedRule==='drift')out.rule='drift';
      if(pickedMax>2)out.maxPlayers=pickedMax;
      if(pickedAi&&pickedRule!=='drift')out.ai=pickedAi;
      return out;
    };

    dialog('好友联机与幽灵战书 · 3.5.1',
      '<div class="nickBar"><label for="nickInput">车手署名</label><input id="nickInput" type="text" maxlength="10" autocomplete="off" spellcheck="false" placeholder="输入你的车手昵称（选填）" value="'+escapeHtml(getNick())+'"></div>'+
      '<div class="duelTabs tabs3"><button id="hostTab">创建房间</button><button id="joinTab">加入房间</button><button id="chalTab">幽灵战书</button></div>'+
      '<div id="hostConfig">'+course(buildSetup())+
        '<div class="duelRuleRow"><span>联机玩法</span><button type="button" class="dChip'+(pickedRule==='race'?' on':'')+'" data-duel-rule="race">极速对决</button><button type="button" class="dChip'+(pickedRule==='drift'?' on':'')+'" data-duel-rule="drift">漂移对决</button></div>'+
        '<div class="duelRuleRow"><span>人数上限</span>'+
          [2,3,4].map(n=>'<button type="button" class="dChip'+(pickedMax===n?' on':'')+'" data-duel-max="'+n+'">'+n+(n===4?' 人派对':' 人')+'</button>').join('')+
        '</div>'+
        '<div class="duelRuleRow"><label for="hostAiPick">AI 补位</label><select id="hostAiPick" class="duelSelectInline"'+(pickedRule==='drift'?' disabled':'')+'>'+
          Object.entries(AI_LABELS).map(([k,v])=>'<option value="'+k+'"'+(k===pickedAi?' selected':'')+'>'+v+'</option>').join('')+
        '</select></div>'+
        '<p>2 人到齐即可随时开跑，也可等最多 4 位好友入房，或开启 AI 补满 6 车混战。</p></div>'+
      '<div id="joinConfig" hidden><label for="roomInput">好友的房间码</label>'+
        '<input id="roomInput" type="text" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="160" placeholder="输入 8 位房间码">'+
        '<div id="roomHint" role="status">也可以直接粘贴好友发来的房间邀请链接。</div></div>'+
      '<div id="chalConfig" hidden><label for="chalInput">粘贴幽灵战书链接或战书口令</label>'+
        '<textarea id="chalInput" rows="3" maxlength="4600" spellcheck="false" placeholder="粘贴好友发来的 #challenge=... 战书消息或链接，同车同调校离线迎战"></textarea>'+
        '<div id="chalHint" role="status">提示：在「个人计时 / 漂移大师 / 弯道练习」完赛结算页可一键生成你的幽灵战书。</div></div>'+
      '<label id="relayChoice"><input type="checkbox" id="relayOnly">仅用中继 <small>跨网不稳定时勾选，双方需更新至 3.5.1</small></label>'+
      rules+privacy,
      [['创建房间',()=>connect(true,'',buildSetup())],[back,exit]]);

    const nickEl=$('nickInput');
    const syncNick=()=>setNick(readDriverName(nickEl.value,''));
    nickEl.oninput=syncNick;

    const refreshPreview=()=>{
      const box=$('hostConfig').querySelector('.duelCourse');
      if(box)box.outerHTML=course(buildSetup());
    };
    for(const btn of document.querySelectorAll('[data-duel-rule]')){
      btn.onclick=()=>{
        pickedRule=btn.dataset.duelRule;
        for(const b of document.querySelectorAll('[data-duel-rule]'))b.classList.toggle('on',b===btn);
        $('hostAiPick').disabled=pickedRule==='drift';
        refreshPreview();
      };
    }
    for(const btn of document.querySelectorAll('[data-duel-max]')){
      btn.onclick=()=>{
        pickedMax=Number(btn.dataset.duelMax);
        for(const b of document.querySelectorAll('[data-duel-max]'))b.classList.toggle('on',b===btn);
        refreshPreview();
      };
    }
    $('hostAiPick').onchange=e=>{pickedAi=e.target.value;refreshPreview();};

    const input=$('roomInput');
    input.value=join;
    function submitJoin(){
      syncNick();
      const code=parseRoom(input.value);
      if(!code){
        $('roomHint').textContent='房间码应为 8 位字母或数字，请检查后重试。';
        input.focus();return;
      }
      connect(false,code,null,$('relayOnly').checked);
    }

    const chalInput=$('chalInput');
    function submitChallenge(){
      syncNick();
      const decoded=decodeChallenge(chalInput.value);
      if(!decoded){
        $('chalHint').textContent='未识别到有效的幽灵战书，请粘贴完整的 #challenge=... 链接或战书全文。';
        chalInput.focus();return;
      }
      openChallenge?.(decoded);
    }

    function switchTab(tab){
      $('hostTab').setAttribute('aria-pressed',String(tab==='host'));
      $('joinTab').setAttribute('aria-pressed',String(tab==='join'));
      $('chalTab').setAttribute('aria-pressed',String(tab==='chal'));
      $('hostConfig').hidden=tab!=='host';
      $('joinConfig').hidden=tab!=='join';
      $('chalConfig').hidden=tab!=='chal';
      $('relayChoice').hidden=tab==='chal';
      if(tab==='join'){
        $('primary').textContent='加入房间';
        $('primary').onclick=submitJoin;
      }else if(tab==='chal'){
        $('primary').textContent='解析并迎战';
        $('primary').onclick=submitChallenge;
      }else{
        $('primary').textContent='创建房间';
        $('primary').onclick=()=>{syncNick();connect(true,'',buildSetup(),$('relayOnly').checked);};
      }
    }
    $('hostTab').onclick=()=>switchTab('host');
    $('joinTab').onclick=()=>{switchTab('join');input.focus();};
    $('chalTab').onclick=()=>{switchTab('chal');chalInput.focus();};
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();submitJoin();}};
    input.oninput=()=>{
      const code=parseRoom(input.value);
      if(code)input.value=code;
      $('roomHint').textContent=code?'房间码已填好，点「加入房间」连接。':'也可以直接粘贴好友发来的房间邀请链接。';
    };
    chalInput.oninput=()=>{
      const ok=Boolean(decodeChallenge(chalInput.value));
      $('chalHint').textContent=ok?'已识别到幽灵战书！点击「解析并迎战」查看详情。':'请粘贴包含 #challenge=... 的战书消息或链接。';
    };
    switchTab(initialTab||(join?'join':'host'));
  }

  function waiting(room){
    dialog('等待好友加入','<div class="roomTicket"><small>房间码　/　1 / '+room.capacity()+' 人等待中</small>'+
      '<strong id="roomCode">'+room.code+'</strong>'+
      '<div class="inviteActions"><button id="copyCode">复制房间码</button><button id="copyInvite">复制邀请链接</button></div>'+
      '<div id="copyHint" role="status">请保持游戏在前台。好友打开 3.5.1，点「加入房间」输入房间码。</div></div>'+
      course(room.setup)+privacy,[['取消房间',exit]]);
    $('copyCode').onclick=()=>copyText(room.code,$('copyHint'),'房间码');
    $('copyInvite').onclick=()=>copyText(inviteRoot+room.code,$('copyHint'),'邀请链接');
  }

  function renderPartyResult(room,isDrift){
    const stamp=t=>t==null?'未完赛':timeString(t);
    const board=room.finalStandings();
    const medals=['🥇','🥈','🥉'];
    return '<div class="partyBoard">'+board.map((row,i)=>{
      const badge=medals[i]||('P'+(i+1));
      const mark=isDrift
        ?(row.drift+' 分 <small>'+stamp(row.finish)+'</small>')
        :stamp(row.finish);
      return '<div class="partyRow'+(row.me?' me':'')+(row.isAi?' ai':'')+'">'+
        '<span class="pRank">'+badge+'</span>'+
        '<span class="pName">'+escapeHtml(row.name)+'</span>'+
        '<b class="pMark">'+mark+'</b></div>';
    }).join('')+'</div>';
  }

  function connected(room,rematch=false){
    const party=room.lastResult?.party??room.isPartyMode();
    let result='',title=room.playerCount()>2?'派对大厅（'+room.playerCount()+'/'+room.capacity()+' 人）':'好友已入场';
    const isDrift=room.lastResult?.drift??(room.setup?.rule==='drift');
    if(rematch){
      const out=room.outcome();
      if(party){
        const myRow=room.finalStandings().find(r=>r.me);
        const place=myRow?myRow.rank:room.playerCount();
        title=out==='win'?'🏆 全场第 1 · 夺得头名！':out==='draw'?'并列头名！':'完赛 · 全场第 '+place+' 名';
        result=renderPartyResult(room,isDrift);
      }else{
        const board=room.finalStandings();
        const {finish:me,drift:myD}=board.find(row=>row.me);
        const {finish:them,drift:thD,shortName}=board.find(row=>!row.me);
        const peerName=escapeHtml(shortName||'好友');
        title=out==='draw'?'并列打平':out==='win'?(isDrift?'漂移制霸 · 你赢了':'你赢了'):(isDrift?peerName+' 赢得漂移对决':peerName+' 获胜');
        const stamp=t=>t==null?'未完赛':timeString(t);
        if(isDrift){
          const diff=Math.abs(myD-thD);
          result='<div class="duelResult"><span>你<b>'+myD+' 分</b><small>'+stamp(me)+'</small></span><em>'+
            (diff===0?'同分':'差 '+diff+' 分')+'</em><span>'+peerName+'<b>'+thD+' 分</b><small>'+stamp(them)+'</small></span></div>';
        }else{
          const gap=me!==null&&them!==null?Math.round(me*100)-Math.round(them*100):null;
          result='<div class="duelResult"><span>你<b>'+stamp(me)+'</b></span><em>'+
            (gap==null?'超时':(Math.abs(gap)/100).toFixed(2)+' s')+'</em><span>'+peerName+'<b>'+stamp(them)+'</b></span></div>';
        }
      }
    }
    if(room.closed){
      dialog(title,statusStrip(room)+result+'<p>房间连接已结束。</p>',[[back,exit]]);return;
    }
    const action=rematch?'再来一局':'准备发车';
    const editor=room.host?hostEditor(room.setup,room.playerCount()):course(room.setup);
    const roster=room.roster();
    const pairCards=roster.map(p=>{
      const dot=p.paint?'<i class="pSwatchMini" style="background:'+escapeHtml(p.paint)+'"></i>':'';
      const label=p.me?'你（'+escapeHtml(p.name)+'）':escapeHtml(p.name);
      return '<span>'+dot+label+'　<b>'+(p.ready?'已准备':'待准备')+'</b></span>';
    }).join('');
    const aiChip=room.aiCount()>0?'<div class="aiFillNotice">🤖 已开启 '+AI_LABELS[room.setup.ai]+'（自动补 '+room.aiCount()+' 辆同级 AI 赛车同场争冠）</div>':'';

    dialog(title,statusStrip(room)+'<div id="lobbyCopyHint" class="micro" style="margin-bottom:6px"></div>'+
      result+editor+aiChip+
      '<div class="duelPair'+(roster.length>2?' party':'')+'">'+pairCards+'</div>'+
      emoteBar(room)+
      '<p>'+(rematch?'房主可直接换图/换车/调 AI，下一局自动轮换发车位。':room.host?'全员准备后立即同步发车；未满员时好友仍可凭房间码继续加入。':'房主修改赛道、人数或 AI 补位将实时同步，全员准备后发车。')+'</p>',
      [[room.awaitingRoster?'正在同步名单…':room.mine?'等待全员准备…':action,()=>room.ready()],['离开房间',exit]]);

    $('primary').disabled=room.awaitingRoster||room.mine;
    if($('lobbyCopyCode')){
      $('lobbyCopyCode').onclick=()=>copyText(inviteRoot+room.code,$('lobbyCopyHint'),'房间邀请链接');
    }
    if(room.host&&$('duelEditor')){
      const pushSetup=()=>{
        const rule=$('duelRule').value;
        const maxPlayers=Number($('duelMax').value)||2;
        const ai=$('duelAi').value;
        $('duelAi').disabled=rule==='drift';
        const next={
          route:$('duelRoute').value,
          vehicle:$('duelVehicle').value,
          weather:$('duelWeather').value,
          mode:$('duelMode').value
        };
        if(rule==='drift')next.rule='drift';
        if(maxPlayers>2)next.maxPlayers=maxPlayers;
        if(ai&&rule!=='drift')next.ai=ai;
        room.updateSetup(next);
      };
      for(const id of ['duelRoute','duelVehicle','duelWeather','duelMode','duelRule','duelMax','duelAi']){
        $(id).onchange=pushSetup;
      }
    }
    for(const btn of $('duelEmotes').querySelectorAll('[data-emote]')){
      btn.onclick=()=>room.emote(btn.dataset.emote);
    }
  }

  function challengePreview(chal,onAccept,onCancel){
    const r=ROUTES[chal.route],v=VEHICLES[chal.vehicle],w=getWeather(chal.weather),t=getTune(chal.tune);
    const evLabel={time:'个人计时',drift:'漂移大师',practice:'弯道练习'}[chal.eventType]||'个人计时';
    const segLabel=chal.eventType==='practice'
      ?(r.practice[['carousel','garden','finale'].indexOf(chal.sector)]?.name||r.practice[0].name)
      :(chal.mode==='full'?'全圈 '+(r.length/1000).toFixed(2)+' km':'短程 '+(r.sprint/1000).toFixed(1)+' km');
    const upg=chal.upgrades,tot=(upg.motor||0)+(upg.brake||0)+(upg.tyre||0)+(upg.aero||0);
    const targetMark=chal.eventType==='drift'
      ?(chal.drift+' 分 <small>完赛 '+timeString(chal.time)+'</small>')
      :timeString(chal.time);
    dialog('⚔ 收到好友幽灵战书',
      '<div class="chalCard">'+
        '<div class="chalChallenger"><i class="pSwatchMini" style="background:'+escapeHtml(chal.paint)+'"></i><b>'+escapeHtml(chal.name)+'</b> 发起的纪录挑战</div>'+
        '<div class="chalTarget"><span>挑战目标成绩</span><strong>'+targetMark+'</strong></div>'+
        '<div class="rows">'+
          '<div>赛道 / 赛程<b>'+r.name+' · '+segLabel+'</b></div>'+
          '<div>指定座驾<b>'+v.name+' · '+w.label+'</b></div>'+
          '<div>玩法模式<b>'+evLabel+'</b></div>'+
          '<div>公平同调校<b>'+t.label+'底盘 · 改装 Lv.'+tot+'/12</b></div>'+
        '</div>'+
      '</div>'+
      '<p>本场将临时借用与挑战者完全一致的车型、天气、底盘与改装等级公平较量（不影响你的车库存档），赛道上实时显示对方全息幽灵车！</p>',
      [['⚔ 同车迎战幽灵',onAccept],[back,onCancel]]);
  }

  function showEmote(from,text,name=''){
    const el=$('duelBubble');
    if(!el)return;
    el.hidden=false;
    el.className='duelBubble '+(from==='me'?'me':'them');
    el.textContent=(from==='me'?'你':(name||'好友'))+'：'+text;
  }

  return {entry,waiting,connected,challengePreview,showEmote,copyText};
}
