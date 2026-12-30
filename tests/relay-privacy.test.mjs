import test from 'node:test';
import assert from 'node:assert/strict';
import {roomPrivacy} from '../src/relay-privacy.mjs';

test('relay payloads round-trip only within the invited room',async()=>{
  const [a,b,other]=await Promise.all(['ABCD2345','ABCD2345','ABCD2346'].map(roomPrivacy));
  assert.equal(a.topic,b.topic);
  assert.notEqual(a.topic,other.topic);
  assert.ok(!a.topic.includes('ABCD2345'));
  const msg=JSON.stringify({kind:'hello',name:'森林赛车手',paint:'#08ffff'});
  const first=await a.codec.encode(msg);
  assert.ok(!new TextDecoder().decode(first).includes('森林赛车手'));
  assert.notDeepEqual(first,await a.codec.encode(msg));
  assert.equal(await b.codec.decode(first),msg);
  await assert.rejects(other.codec.decode(first));
  await assert.rejects(a.codec.decode(first.subarray(0,10)));
  const altered=first.slice();
  altered[altered.length-1]^=1;
  await assert.rejects(b.codec.decode(altered));
});
