import {DUELS,isArcade} from './duel-play.mjs';
import {trialUnit,legTime} from './duel-trials.mjs';
import {ROUTES} from './routes.mjs';
import {VEHICLES} from './vehicles.mjs';
import {WEATHERS,getWeather} from './weather.mjs';
import {TUNES,getTune} from './tuning.mjs';
import {DUEL_EMOTES,parseRoom} from './friend-room.mjs';
import {decodeChallenge,escapeHtml,readDriverName} from './ghost-challenge.mjs';

const $=id=>document.getElementById(id);
const inviteRoot='https://cy642.github.io/su7-max-nordschleife/?v=3.5.6#room=';
const rules='<p class="duelRules">碰碰车、道具和炸弹限双人，其余支持 2–4 人。积分赛须完赛，头车冲线后还有 30 秒。赛中按 H 鸣笛，1–6 发送快捷气泡。</p>';
const privacy='<p class="duelNote">请使用游戏昵称，只与信任的好友分享房间码。直连可能向玩家显示公网 IP，广州和公共中继仅转发加密比赛数据，入房时自动测速。</p>';
const back='返回车库';
const ruleIcons={
  race:'M5 21V4h14l-3 5 3 5H5M9 4v10m5-10v10M5 9h11',
  drift:'M4 19c0-8 13-3 13-10q0-3-4-5m-4 16c0-5 12-3 12-11M3 12l2-1m2-2 1-2',
  bumper:'M3 6l6 6-6 6m18-12-6 6 6 6M12 2v4m0 12v4',
  items:'M3 8l9-5 9 5v9l-9 5-9-5zM3 8l9 5 9-5m-9 5v9M8 5l9 5',
  bomb:'M15 8a7.5 7.5 0 1 1-3-2l2-2 4 3-3 3m1-5 2-2m3 2h1M6 14l1-3 2-1',
  radar:'M3 17a10 10 0 1 1 18 0M12 16l5-7M7 17h10M5 10l2 1m5-6v2',
  slalom:'M3 20V4h18v16M8 18l7-5-6-4m0 0h4M9 9l1 4',
  sectors:'M2 18V9h5v9zm7 0V4h6v14zm8 0v-6h5v6z'
};
const AI_LABELS={
  '':'仅好友对决（无 AI）',
  club:'AI 补满 6 车 · 入门',
  sport:'AI 补满 6 车 · 运动',
  expert:'AI 补满 6 车 · 专家',
  master:'AI 补满 6 车 · 大师'
};

function course(setup){
  const r=ROUTES[setup.route],long=setup.mode==='full';
  const tag=DUELS[setup.rule||'race'][0];
  const cap=(setup.maxPlayers||2)+'人房';
  const aiTag=setup.ai?' · '+AI_LABELS[setup.ai].replace('AI 补满 6 车 · ','6车混战/'):'';
  return '<div class="duelCourse"><span>'+r.name+'<small>'+VEHICLES[setup.vehicle].name+' · '+
    getWeather(setup.weather).label+' · '+tag+' · '+cap+aiTag+'</small></span><b>'+(long?'全圈':'短程')+' '+(long?r.length:r.sprint)/1000+' km</b></div>';
}

function hostEditor(room,currentPlayers){
  const setup=room.setup;
  const opt=(entries,cur,minVal=0)=>entries.map(([k,v])=>{
    const dis=typeof k==='number'&&k<minVal?' disabled':'';
    return '<option value="'+k+'"'+(String(k)===String(cur)?' selected':'')+dis+'>'+v+'</option>';
  }).join('');
  const race=!setup.rule||setup.rule==='race',arcade=isArcade(setup.rule);
  return '<div class="duelEditor" id="duelEditor">'+
    '<label>赛道<select id="duelRoute">'+opt(Object.values(ROUTES).map(r=>[r.id,r.name]),setup.route)+'</select></label>'+
    '<label>车型<select id="duelVehicle">'+opt(Object.values(VEHICLES).map(v=>[v.id,v.name]),setup.vehicle)+'</select></label>'+
    '<label>天气<select id="duelWeather">'+opt(Object.values(WEATHERS).map(w=>[w.id,w.label]),setup.weather)+'</select></label>'+
    '<label>赛程<select id="duelMode">'+opt([['sprint','短程'],['full','全圈']],setup.mode)+'</select></label>'+
    '<label>玩法<select id="duelRule">'+opt(Object.entries(DUELS).filter(([k])=>(currentPlayers<=2||!isArcade(k))&&room.supportsRule(k)).map(([k,v])=>[k,v[0]]),setup.rule||'race')+'</select></label>'+
    '<label>人数上限<select id="duelMax"'+(arcade?' disabled':'')+'>'+opt([[2,'2 人单挑'],[3,'3 人小队'],[4,'4 人派对']],setup.maxPlayers||2,currentPlayers)+'</select></label>'+
    '<label class="duelRulePick">AI 补位混战<select id="duelAi"'+(!race?' disabled':'')+'>'+
      opt(Object.entries(AI_LABELS),race?(setup.ai||''):'')+'</select></label>'+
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
  const net=room.network();
  const link=(net.label.endsWith('中继')?'🟡 ':'🟢 ')+net.label;
  const rtt=net.rtt!=null?' · '+net.rtt+' ms':'';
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
    let pickedRule=setup.rule||'race';
    let pickedMax=setup.maxPlayers||4;
    let pickedAi=setup.ai||'';
    const buildSetup=()=>{
      const out={route:setup.route,vehicle:setup.vehicle,weather:setup.weather,mode:setup.mode};
      if(pickedRule!=='race')out.rule=pickedRule;
      if(!isArcade(pickedRule)&&pickedMax>2)out.maxPlayers=pickedMax;
      if(pickedAi&&pickedRule==='race')out.ai=pickedAi;
      return out;
    };

    dialog('好友联机与幽灵战书 · 3.5.6',
      '<div class="nickBar"><label for="nickInput">车手署名</label><input id="nickInput" type="text" maxlength="10" autocomplete="off" spellcheck="false" placeholder="输入你的车手昵称（选填）" value="'+escapeHtml(getNick())+'"></div>'+
      '<div class="duelTabs tabs3"><button id="hostTab">创建房间</button><button id="joinTab">加入房间</button><button id="chalTab">幽灵战书</button></div>'+
      '<div id="hostConfig">'+course(buildSetup())+
        '<div class="duelRuleRow duelChoices" role="group" aria-label="联机玩法"><div>'+
          Object.entries(DUELS).map(([k,[label]])=>'<button type="button" class="dChip" data-duel-rule="'+k+'">'+
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+ruleIcons[k]+'"/></svg>'+label+'</button>').join('')+
        '</div></div><div id="duelBrief" class="duelBrief"></div>'+
        '<div class="duelRuleRow"><span>人数上限</span>'+
          [2,3,4].map(n=>'<button type="button" class="dChip'+(pickedMax===n?' on':'')+'" data-duel-max="'+n+'">'+n+(n===4?' 人派对':' 人')+'</button>').join('')+
        '</div>'+
        '<div class="duelRuleRow"><label for="hostAiPick">AI 补位</label><select id="hostAiPick" class="duelSelectInline"'+(pickedRule==='drift'?' disabled':'')+'>'+
          Object.entries(AI_LABELS).map(([k,v])=>'<option value="'+k+'"'+(k===pickedAi?' selected':'')+'>'+v+'</option>').join('')+
        '</select></div>'+
        '</div>'+
      '<div id="joinConfig" hidden><label for="roomInput">好友的房间码</label>'+
        '<input id="roomInput" type="text" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="160" placeholder="输入 8 位房间码">'+
        '<div id="roomHint" role="status">也可以直接粘贴好友发来的房间邀请链接。</div></div>'+
      '<div id="chalConfig" hidden><label for="chalInput">粘贴幽灵战书链接或战书口令</label>'+
        '<textarea id="chalInput" rows="3" maxlength="4600" spellcheck="false" placeholder="粘贴好友发来的 #challenge=... 战书消息或链接，同车同调校离线迎战"></textarea>'+
        '<div id="chalHint" role="status">提示：在「个人计时 / 漂移大师 / 弯道练习」完赛结算页可一键生成你的幽灵战书。</div></div>'+
      '<label id="relayChoice"><input type="checkbox" id="relayOnly">仅用中继 <small>关闭直连加速。请双方都更新到 3.5.6</small></label>'+
      rules+privacy,
      [['创建房间',()=>connect(true,'',buildSetup())],[back,exit]]);

    const nickEl=$('nickInput');
    const syncNick=()=>setNick(readDriverName(nickEl.value,''));
    nickEl.oninput=syncNick;

    const refreshPreview=()=>{
      const box=$('hostConfig').querySelector('.duelCourse');
      if(box)box.outerHTML=course(buildSetup());
      $('duelBrief').textContent=DUELS[pickedRule][1];
      for(const b of document.querySelectorAll('[data-duel-rule]')){
        const on=b.dataset.duelRule===pickedRule;
        b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on));
      }
      const solo=isArcade(pickedRule);
      for(const b of document.querySelectorAll('[data-duel-max]')){
        b.disabled=solo;
        b.classList.toggle('on',Number(b.dataset.duelMax)===(solo?2:pickedMax));
      }
      $('hostAiPick').value=pickedRule==='race'?pickedAi:'';
      $('hostAiPick').disabled=pickedRule!=='race';
    };
    for(const btn of document.querySelectorAll('[data-duel-rule]')){
      btn.onclick=()=>{
        pickedRule=btn.dataset.duelRule;
        refreshPreview();
      };
    }
    for(const btn of document.querySelectorAll('[data-duel-max]')){
      btn.onclick=()=>{
        pickedMax=Number(btn.dataset.duelMax);
        refreshPreview();
      };
    }
    refreshPreview();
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
      '<div id="copyHint" role="status">请保持游戏在前台。好友打开 3.5.6，点「加入房间」输入房间码。</div></div>'+
      course(room.setup)+privacy,[['取消房间',exit]]);
    $('copyCode').onclick=()=>copyText(room.code,$('copyHint'),'房间码');
    $('copyInvite').onclick=()=>copyText(inviteRoot+room.code,$('copyHint'),'邀请链接');
  }

  function trialResult(room,rule){
    const board=room.finalStandings();
    const finishers=board.filter(r=>r.finish!=null);
    const rows=board.map(r=>{
      const splits=r.marks.map((n,i)=>{
        const val=rule==='sectors'?legTime(r.marks,i):n;
        const best=r.finish!=null&&finishers.every(f=>rule==='sectors'?val<=legTime(f.marks,i):val>=f.marks[i]);
        return '<span class="'+(best?'best':'')+'">'+(rule==='sectors'?(val/100).toFixed(2):val)+'</span>';
      }).join('');
      return '<div class="trialRow'+(r.me?' me':'')+'"><div><strong>P'+r.rank+'　'+escapeHtml(r.name)+'</strong>'+
        '<b>'+r.points+' '+trialUnit(rule)+'</b><small>'+(r.finish==null?'未完赛':timeString(r.finish))+'</small></div>'+
        '<div class="trialMarks">'+splits+'</div></div>';
    });
    return '<div class="trialBoard"><div>'+DUELS[rule][0]+' · '+(rule==='sectors'?'分段用时（秒）':rule==='radar'?'各门车速（km/h）':'各门得分')+'</div>'+rows.join('')+'</div>';
  }

  function recap(room){
    const play=room.play;
    if(!play)return '';
    const details=play.cars.map((c,i)=>(i===(room.host?0:1)?'你':'好友')+(play.bomb?
      '传出 '+play.bomb.passes[i]+' 次 / 引爆 '+play.bomb.bursts[i]+' 次':
      '使用 '+c.uses+' 次 / 命中 '+c.hits+' 次'));
    return '<div class="duelRecap">'+DUELS[play.rule][0]+' · '+details.join('　')+'</div>';
  }

  function renderPartyResult(room,isDrift){
    const stamp=t=>t==null?'未完赛':timeString(t);
    const board=room.finalStandings();
    const medals=['🥇','🥈','🥉'];
    return '<div class="partyBoard">'+board.map(row=>{
      const badge=medals[row.rank-1]||('P'+row.rank);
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
      if(room.lastResult?.trial){
        const me=room.finalStandings().find(r=>r.me);
        title=out==='win'?'夺得头名！':out==='draw'?'并列头名！':me.finish==null?'未完赛':'全场第 '+me.rank+' 名';
        result=trialResult(room,room.lastResult.trial);
      }else if(party){
        const myRow=room.finalStandings().find(r=>r.me);
        const place=myRow?myRow.rank:room.playerCount();
        title=out==='win'?'🏆 全场第 1 · 夺得头名！':out==='draw'?'并列头名！':myRow?.finish==null?'未完赛':'完赛 · 全场第 '+place+' 名';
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
    const editor=room.host?hostEditor(room,room.playerCount()):course(room.setup);
    const roster=room.roster();
    const pairCards=roster.map(p=>{
      const dot=p.paint?'<i class="pSwatchMini" style="background:'+escapeHtml(p.paint)+'"></i>':'';
      const label=p.me?'你（'+escapeHtml(p.name)+'）':escapeHtml(p.name);
      return '<span>'+dot+label+'　<b>'+(p.ready?'已准备':'待准备')+'</b></span>';
    }).join('');
    const aiChip=room.aiCount()>0?'<div class="aiFillNotice">🤖 已开启 '+AI_LABELS[room.setup.ai]+'（自动补 '+room.aiCount()+' 辆同级 AI 赛车同场争冠）</div>':'';

    dialog(title,statusStrip(room)+'<div id="lobbyCopyHint" class="micro" style="margin-bottom:6px"></div>'+
      result+(rematch?recap(room):'')+
      (room.host&&!room.supportsRule('radar')?'<p class="duelNote">有好友使用旧版，更新后重新入房即可选新玩法。</p>':'')+
      '<div class="duelBrief">'+DUELS[room.setup.rule||'race'][1]+'</div>'+editor+aiChip+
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
        $('duelAi').disabled=rule!=='race';
        const next={
          route:$('duelRoute').value,
          vehicle:$('duelVehicle').value,
          weather:$('duelWeather').value,
          mode:$('duelMode').value
        };
        if(rule!=='race')next.rule=rule;
        if(maxPlayers>2&&!isArcade(rule))next.maxPlayers=maxPlayers;
        if(ai&&rule==='race')next.ai=ai;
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
