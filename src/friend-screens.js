import {ROUTES} from './routes.mjs';
import {VEHICLES} from './vehicles.mjs';
import {getWeather} from './weather.mjs';
import {parseRoom} from './friend-room.mjs';

const $=id=>document.getElementById(id);
const inviteRoot='https://cy642.github.io/su7-max-nordschleife/?v=3.3#room=';
const rules='<p class="duelRules">双方使用同款原厂车，互不碰撞。禁用回溯与改装，不计入个人纪录。先冲线后，对方还有 30 秒完赛。</p>';
const privacy='<p class="duelNote">优先 P2P 直连，受限网络自动切换加密中继。直连时好友可能看到你的公网 IP，请只和信任的朋友分享房间码。</p>';
const back='返回车库';
function course(setup){
  const r=ROUTES[setup.route],long=setup.mode==='full';
  return '<div class="duelCourse"><span>'+r.name+'<small>'+VEHICLES[setup.vehicle].name+'　·　'+
    getWeather(setup.weather).label+'</small></span><b>'+(long?'全圈':'短程')+' '+(long?r.length:r.sprint)/1000+' km</b></div>';
}

// The only dynamic strings rendered as markup come from our local setup
// tables, generated room codes and validated numbers. Never render peer HTML.
export function friendScreens({dialog,exit,connect,timeString}){
  function entry(setup,invitation=''){
    const join=parseRoom(invitation);
    dialog('好友赛', '<div class="duelTabs"><button id="hostTab">创建房间</button><button id="joinTab">加入房间</button></div>'+
      '<div id="hostConfig">'+course(setup)+'<p>使用当前车库的车型、赛道、天气和赛程。返回车库可以更改。</p></div>'+
      '<div id="joinConfig"><label for="roomInput">好友的房间码</label>'+
      '<input id="roomInput" type="text" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="160" placeholder="输入 8 位房间码">'+
      '<div id="roomHint" role="status">也可以粘贴好友发来的邀请链接。</div></div>'+rules+privacy,
      [['创建房间',()=>connect(true,'',setup)],[back,exit]]);
    const input=$('roomInput');
    input.value=join;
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
      $('primary').onclick=guest?submit:()=>connect(true,'',setup);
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
    if(rematch){
      const {localFinish:me,otherFinish:them}=room;
      const gap=me!==null&&them!==null?Math.round(me*100)-Math.round(them*100):null;
      title=gap===0?'并列冲线':me!==null&&(them===null||me<them)?'你赢了':'好友获胜';
      const stamp=t=>t==null?'未完赛':timeString(t);
      result='<div class="duelResult"><span>你<b>'+stamp(me)+'</b></span><em>'+
        (gap==null?'超时':(Math.abs(gap)/100).toFixed(2)+' s')+'</em><span>好友<b>'+stamp(them)+'</b></span></div>';
    }
    if(room.closed){
      dialog(title,result+'<p>好友已离开，房间已关闭。</p>',[[back,exit]]);return;
    }
    const action=rematch?'再来一局':'准备发车';
    dialog(title,result+course(room.setup)+
      '<div class="duelPair"><span>你　<b>'+(room.mine?'已准备':'待准备')+'</b></span><span>好友　<b>'+
      (room.theirs?'已准备':'待准备')+'</b></span></div>'+
      '<p>'+(rematch?'下一局交换左右发车位。':'两人都准备好后，赛道加载完成即开始倒计时。')+'</p>'+
      (rematch?'':rules),
      [[room.mine?'等待好友准备…':action,()=>room.ready()],['离开房间',exit]]);
    $('primary').disabled=room.mine;
  }
  return {entry,waiting,connected};
}
