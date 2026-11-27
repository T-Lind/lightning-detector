// LOCAL verification only. Requires wrangler dev and initialized local D1.
import assert from 'node:assert/strict';
import {hmac} from '../src/index.js';
const port=Number(process.env.LIGHTNING_TEST_PORT??8787);
assert.ok(Number.isInteger(port) && port>0 && port<=65535);
const base=`http://127.0.0.1:${port}`,secret='a'.repeat(64),token='b'.repeat(64);
const now=Math.floor(Date.now()/1000),seq=1000+Math.floor(Math.random()*1000000);
const body={v:1,device_id:'yard-1',firmware:'local-test',sent_at:now,rssi:-67,dropped_total:0,rejected_total:0,storage_ok:true,sensor_ok:true,
  events:[{seq,type:'lightning',timestamp:now,distance_raw:17,energy:2000000,battery_mv:3950},
          {seq:seq+1,type:'lightning',timestamp:now-7200,distance_raw:5,energy:1000,battery_mv:3950},
          {seq:seq+2,type:'lightning',timestamp:null,distance_raw:5,energy:1000,battery_mv:3950},
          {seq:seq+3,type:'lightning',timestamp:now+3600,distance_raw:5,energy:1000,battery_mv:3950}]};
async function post(b,signature){const raw=JSON.stringify(b);return fetch(`${base}/api/events`,{method:'POST',headers:{'Content-Type':'application/json','X-Device-Id':'yard-1','X-Signature':signature??await hmac(secret,raw)},body:raw});}
let r=await post(body);assert.equal(r.status,200,await r.clone().text());assert.deepEqual((await r.json()).accepted,[seq,seq+1,seq+2,seq+3]);
r=await post(body);assert.equal(r.status,200); // retransmit same IDs
r=await post({...body,events:[{...body.events[0],energy:42}]});assert.equal(r.status,409); // conflicting reuse
r=await post(body,'0'.repeat(64));assert.equal(r.status,401);
r=await post({...body,sent_at:now-301});assert.equal(r.status,400);
r=await fetch(`${base}/api/status`);assert.equal(r.status,401);
r=await fetch(`${base}/api/status`,{headers:{Authorization:`Bearer ${token}`}});assert.equal(r.status,200);
const status=await r.json();assert.equal(status.latest_distance_raw,17);assert.equal(status.nearest_distance_raw,17);
assert.equal(status.health,'reporting');assert.ok(status.untimed_events>=1);
assert.ok(status.events.some(e=>e.seq===seq+1)); // Recovered old records show up in history, not current activity.
const read={Authorization:`Bearer ${token}`};
const poll=()=>fetch(`${base}/api/status?after=${encodeURIComponent(status.revision)}`,{headers:read});
assert.deepEqual(await (await poll()).json(),{unchanged:true});
// A new, out-of-order observation in the same second advances the poll revision.
r=await post({...body,events:[{...body.events[0],seq:seq-1,type:'noise',distance_raw:null,energy:null}]});
assert.equal(r.status,200);
const updated=await (await poll()).json();assert.notEqual(updated.revision,status.revision);
assert.ok(updated.events.some(e=>e.seq===seq-1));
r=await fetch(`${base}/api/trends?hours=168`);assert.equal(r.status,401);
r=await fetch(`${base}/api/trends?hours=168`,{headers:read});assert.equal(r.status,200);
const trends=await r.json();assert.equal(trends.hours,168);assert.equal(trends.days.length,7);
assert.ok(trends.ranges.some(point=>point.type==='lightning' && point.distance_raw===17));
r=await fetch(`${base}/api/history?before=${seq+4}`,{headers:{Authorization:`Bearer ${token}`}});
const history=await r.json();assert.equal(history.events.filter(e=>e.seq===seq).length,1);
assert.equal(history.events.find(e=>e.seq===seq+3).detected_at,null);
r=await fetch(base);assert.equal(r.status,200);assert.ok((await r.text()).includes('id="login-form"'));
console.log('PASS: local Worker + D1 ingestion, deduplication, conflict rejection, HMAC rejection, replay expiry, private reads, backlog semantics, live polling, static assets.');

{
  const ssid='test-replacement', password='local-only wifi password';
  const queue=(headers, settings={ssid,password})=>fetch(`${base}/api/wifi`,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(settings)});
  const cancel=(id,headers=read)=>fetch(`${base}/api/wifi/${id}`,{method:'DELETE',headers});
  const readStatus=async()=> (await fetch(`${base}/api/status`,{headers:read})).json();
  const loadCommand=async()=>{
    const response=await post({...body,wifi_config:true});assert.equal(response.status,200);
    const {wifi}=await response.json();assert.ok(wifi?.id);assert.match(wifi.sealed,/^[0-9a-f]+$/);return wifi;
  };
  const probe=async(id, signature, sentAt=Math.floor(Date.now()/1000))=>{
    const raw=JSON.stringify({action:'wifi_probe',device_id:'yard-1',id,sent_at:sentAt});
    return fetch(`${base}/api/device/wifi`,{method:'POST',headers:{'Content-Type':'application/json',
      'X-Device-Id':'yard-1','X-Signature':signature??await hmac(secret,raw)},body:raw});
  };
  assert.equal((await queue({})).status,401);
  assert.equal((await queue({Authorization:'Bearer wrong'})).status,401);
  assert.equal((await queue(read,{ssid,password:'short'})).status,400);
  const queued=await queue(read);assert.equal(queued.status,202);
  const firstId=(await queued.json()).id;
  assert.equal((await queue(read)).status,409);
  const pending=await readStatus();
  assert.deepEqual(Object.keys(pending.wifi.change).sort(),['can_cancel','expires_at','id','state']);
  assert.equal(pending.wifi.change.state,'pending');
  assert.equal(pending.wifi.change.can_cancel,true);
  assert.equal(pending.wifi.change.id,firstId);
  assert.equal(JSON.stringify(pending).includes('local-only wifi password'),false);
  assert.equal((await (await post(body)).json()).wifi,undefined); // Old firmware receives no command.
  const first=await loadCommand();
  assert.equal(first.id,firstId);
  assert.equal((await probe(first.id,'0'.repeat(64))).status,401);
  assert.equal((await probe(first.id,undefined,now-301)).status,400);
  const finish=async(id,state)=> (await post({...body,wifi_config:true,wifi_result:{id,state}})).json();
  assert.equal((await cancel(first.id,{})).status,401);
  assert.equal((await cancel(first.id)).status,200);
  assert.equal((await readStatus()).wifi.change,null);
  assert.equal((await probe(first.id)).status,409); // Even delivery before cancellation cannot apply the profile.
  assert.equal((await queue(read)).status,202);
  const second=await loadCommand();
  assert.notEqual(first.id,second.id);
  assert.equal((await cancel(first.id)).status,409); // A stale dashboard cannot cancel a newer change.
  assert.equal((await finish(first.id,'failed')).wifi.id,second.id);
  assert.equal((await finish(second.id,'failed')).wifi,undefined);
  assert.equal((await readStatus()).wifi.change.state,'failed');
  assert.equal((await queue(read)).status,202);
  const third=await loadCommand();
  assert.equal((await finish(third.id,'applied')).wifi.id,third.id); // Cannot apply without a successful probe.
  const beforeProbe=await readStatus();
  assert.equal((await probe(third.id)).status,200);
  const afterProbe=await readStatus();
  assert.notEqual(afterProbe.revision,beforeProbe.revision);
  assert.equal(afterProbe.wifi.change.can_cancel,false);
  assert.equal((await cancel(third.id)).status,409);
  assert.equal((await finish(third.id,'applied')).wifi,undefined);
  assert.equal((await readStatus()).wifi.change.state,'applied');
  console.log('PASS: shared dashboard authorization, sealed delivery, cancellation before verification, signed probe, failure and confirmation.');
}
console.log('Local dashboard has synthetic observations for visual review, including a quarantined future clock.');
