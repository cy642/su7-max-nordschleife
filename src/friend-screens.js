import {ROUTES} from './routes.mjs';
import {VEHICLES} from './vehicles.mjs';
import {WEATHERS,getWeather} from './weather.mjs';
import {DUEL_EMOTES,parseRoom} from './friend-room.mjs';

const $=id=>document.getElementById(id);
const inviteRoot='https://cy642.github.io/su7-max-nordschleife/?v=3.4#room=';
const rules='<p class="duelRules">双方同款原厂车、互不碰撞，支持好友尾流互吸与 3D 鸣笛（H）。禁用回溯与改装，先冲线后对方还有 30 秒完赛。</p>';
const privacy='<p class="duelNote">优先 P2P 直连，受限网络自动切换加密中继。直连时好友可能看到你的公网 IP，请只和信任的朋友分享房间码。</p>';
const back='返回车库';

function course(setup){
  const r=ROUTES[setup.route],long=setup.mode==='full',drift=setup.rule==='drift';
  const tag=drift?'漂移对决':'极速对决';
  return '<div class="duelCourse"><span>'+r.name+'<small>'+VEHICLES[setup.vehicle].name+' · '+
    getWeather(setup.weather).label+' · '+tag+'</small></span><b>'+(long?'全圈':'短程')+' '+(long?r.length:r.sprint)/1000+' km</b></div>';
}

function hostEditor(setup){
  const opt=(entries,cur)=>entries.map(([k,v])=>'<option value="'+k+'"'+(k===cur?' selected':'')+'>'+v+'</option>').join('');
  return '<div class="duelEditor" id="duelEditor">'+
    '<label>赛道<select id="duelRoute">'+opt(Object.values(ROUTES).map(r=>[r.id,r.name]),setup.route)+'</select></label>'+
    '<label>车型<select id="duelVehicle">'+opt(Object.values(VEHICLES).map(v=>[v.id,v.name]),setup.vehicle)+'</select></label>'+
    '<label>天气<select id="duelWeather">'+opt(Object.values(WEATHERS).map(w=>[w.id,w.label]),setup.weather)+'</select></label>'+
    '<label>赛程<select id="duelMode">'+opt([['sprint','短程'],['full','全圈']],setup.mode)+'</select></label>'+
    '<label class="duelRulePick">玩法<select id="duelRule">'+opt([['race','极速对决（冲线）'],['drift','漂移对决（比拼漂移分）']],setup.rule==='drift'?'drift':'race')+'</select></label>'+
    '</div>';
}

function emoteBar(room){
  const bubble=room.lastEmote
    ?'<div id="duelBubble" class="duelBubble '+(room.lastEmote.from==='me'?'me':'them')+'">'+(room.lastEmote.from==='me'?'你：':'好友：')+room.lastEmote.text+'</div>'
    :'<div id="duelBubble" class="duelBubble" hidden></div>';
  const chips=DUEL_EMOTES.map(e=>'<button type="button" class="duelEmote" data-emote="'+e.id+'">'+e.text+'</button>').join('');
  return bubble+'<div class="duelEmotes" id="duelEmotes">'+chips+'</div>';
}

function statusStrip(room){
  const link=room.transport==='relay'?'🟡 中继':'🟢 直连';
  const rtt=room.rtt!=null?' · '+room.rtt+' ms':'';
  const totalPlayed=room.wins.mine+room.wins.theirs+room.wins.draws;
  const score=totalPlayed>0?'<span class="duelScore">本房战绩 <b>'+room.wins.mine+' : '+room.wins.theirs+'</b>'+(room.wins.draws?'（平 '+room.wins.draws+'）':'')+'</span>':'';
  return '<div class="duelStatus"><span class="duelNet">'+link+rtt+'</span>'+score+'</div>';
}

// The only dynamic strings rendered as markup come from our local setup
// tables, generated room codes and validated numbers. Never render peer HTML.
export function friendScreens({dialog,exit,connect,timeString}){
  function entry(setup,invitation=''){
    const join=parseRoom(invitation);
    let pickedRule=setup.rule==='drift'?'drift':'race';
    dialog('好友赛', '<div class="duelTabs"><button id="hostTab">创建房间</button><button id="joinTab">加入房间</button></div>'+
      '<div id="hostConfig">'+course({...setup,rule:pickedRule})+
      '<div class="duelRuleRow"><span>联机玩法</span><button type="button" class="dChip on" data-duel-rule="race">极速对决</button><button type="button" class="dChip" data-duel-rule="drift">漂移对决</button></div>'+
      '<p>建房后也可以在大厅随时换赛道、车型和天气。</p></div>'+
      '<div id="joinConfig"><label for="roomInput">好友的房间码</label>'+
      '<input id="roomInput" type="text" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="160" placeholder="输入 8 位房间码">'+
      '<div id="roomHint" role="status">也可以粘贴好友发来的邀请链接。</div></div>'+rules+privacy,
      [['创建房间',()=>connect(true,'',pickedRule==='drift'?{...setup,rule:'drift'}:setup)],[back,exit]]);
    const input=$('roomInput');
    input.value=join;
    for(const btn of document.querySelectorAll('[data-duel-rule]')){
      btn.onclick=()=>{
        pickedRule=btn.dataset.duelRule;
        for(const b of document.querySelectorAll('[data-duel-rule]'))b.classList.toggle('on',b===btn);
        const box=$('hostConfig').querySelector('.duelCourse');
        if(box)box.outerHTML=course({...setup,rule:pickedRule});
      };
    }
    function submit(){
      const code=parseRoom(input.value);
      if(!code){
        $('roomHint').textContent='房间码应为 8 位字母或数字，请检查后重试。';
        input.focus();return;
      }
      connect(false,code);
    }
    function switchTab(guest){
      $('hostTab').setAttribute('aria-pressed',String(!guest));
      $('joinTab').setAttribute('aria-pressed',String(guest));
      $('hostConfig').hidden=guest;
      $('joinConfig').hidden=!guest;
      $('primary').textContent=guest?'加入房间':'创建房间';
      $('primary').onclick=guest?submit:()=>connect(true,'',pickedRule==='drift'?{...setup,rule:'drift'}:setup);
    }
    $('hostTab').onclick=()=>switchTab(false);
    $('joinTab').onclick=()=>{switchTab(true);input.focus();};
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();submit();}};
    input.oninput=()=>{
      const code=parseRoom(input.value);
      if(code)input.value=code;
      $('roomHint').textContent=code?'房间码已填好，点「加入房间」连接。':'也可以粘贴好友发来的邀请链接。';
    };
    switchTab(!!join);
  }
  function waiting(room){
    dialog('等待好友加入','<div class="roomTicket"><small>房间码　/　1 人等待中</small>'+
      '<strong id="roomCode">'+room.code+'</strong>'+
      '<div class="inviteActions"><button id="copyCode">复制房间码</button><button id="copyInvite">复制邀请链接</button></div>'+
      '<div id="copyHint" role="status">好友打开「好友赛 → 加入房间」，输入上面的房间码。</div></div>'+
      course(room.setup)+privacy,[['取消房间',exit]]);
    function copy(text,label){
      const hint=$('copyHint');
      navigator.clipboard?.writeText ? navigator.clipboard.writeText(text).then(()=>{
        hint.textContent=label+'已复制，发给好友即可。';
      }).catch(manual) : manual();
      function manual(){
        hint.textContent='请选择并复制下方内容';
        const field=document.createElement('input');
        field.value=text;field.readOnly=true;field.className='manualCopy';hint.append(field);field.select();
      }
    }
    $('copyCode').onclick=()=>copy(room.code,'房间码');
    $('copyInvite').onclick=()=>copy(inviteRoot+room.code,'邀请链接');
  }
  function connected(room,rematch=false){
    let result='',title='好友已入场';
    const isDrift=room.setup?.rule==='drift';
    if(rematch){
      const {localFinish:me,otherFinish:them,localDrift:myD,otherDrift:thD}=room;
      const out=room.outcome();
      title=out==='draw'?'并列打平':out==='win'?(isDrift?'漂移制霸 · 你赢了':'你赢了'):(isDrift?'好友赢得漂移对决':'好友获胜');
      const stamp=t=>t==null?'未完赛':timeString(t);
      if(isDrift){
        const diff=Math.abs(myD-thD);
        result='<div class="duelResult"><span>你<b>'+myD+' 分</b><small>'+stamp(me)+'</small></span><em>'+
          (diff===0?'同分':'差 '+diff+' 分')+'</em><span>好友<b>'+thD+' 分</b><small>'+stamp(them)+'</small></span></div>';
      }else{
        const gap=me!==null&&them!==null?Math.round(me*100)-Math.round(them*100):null;
        result='<div class="duelResult"><span>你<b>'+stamp(me)+'</b></span><em>'+
          (gap==null?'超时':(Math.abs(gap)/100).toFixed(2)+' s')+'</em><span>好友<b>'+stamp(them)+'</b></span></div>';
      }
    }
    if(room.closed){
      dialog(title,statusStrip(room)+result+'<p>好友已离开，房间已关闭。</p>',[[back,exit]]);return;
    }
    const action=rematch?'再来一局':'准备发车';
    const editor=room.host?hostEditor(room.setup):course(room.setup);
    dialog(title,statusStrip(room)+result+editor+
      '<div class="duelPair"><span>你　<b>'+(room.mine?'已准备':'待准备')+'</b></span><span>好友　<b>'+
      (room.theirs?'已准备':'待准备')+'</b></span></div>'+
      emoteBar(room)+
      '<p>'+(rematch?'房主可直接换图/换车，下一局交换左右发车位。':room.host?'房主可随时在上方调整赛道、车型、天气或玩法，双方准备即开赛。':'房主修改配置时将实时同步，两人都准备好后立即发车。')+'</p>',
      [[room.mine?'等待好友准备…':action,()=>room.ready()],['离开房间',exit]]);
    $('primary').disabled=room.mine;
    if(room.host&&$('duelEditor')){
      const pushSetup=()=>{
        const rule=$('duelRule').value;
        const next={
          route:$('duelRoute').value,
          vehicle:$('duelVehicle').value,
          weather:$('duelWeather').value,
          mode:$('duelMode').value
        };
        if(rule==='drift')next.rule='drift';
        room.updateSetup(next);
      };
      for(const id of ['duelRoute','duelVehicle','duelWeather','duelMode','duelRule']){
        $(id).onchange=pushSetup;
      }
    }
    for(const btn of $('duelEmotes').querySelectorAll('[data-emote]')){
      btn.onclick=()=>room.emote(btn.dataset.emote);
    }
  }
  function showEmote(from,text){
    const el=$('duelBubble');
    if(!el)return;
    el.hidden=false;
    el.className='duelBubble '+(from==='me'?'me':'them');
    el.textContent=(from==='me'?'你：':'好友：')+text;
  }
  return {entry,waiting,connected,showEmote};
}
