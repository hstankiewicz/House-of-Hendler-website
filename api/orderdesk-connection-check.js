const hold="\nif redis.call('HEXISTS',KEYS[2],ARGV[3])==1 then return 1 end\nif (redis.call('GET',KEYS[3]) or '0')~=ARGV[4] then return -2 end\nlocal caps=cjson.decode(ARGV[1]);local items=cjson.decode(ARGV[2])\nfor _,i in ipairs(items) do\n if not caps[i.productId] or caps[i.productId]-tonumber(redis.call('HGET',KEYS[1],i.productId) or '0')<i.quantity then return 0 end\nend\nfor _,i in ipairs(items) do redis.call('HINCRBY',KEYS[1],i.productId,i.quantity) end\nredis.call('HSET',KEYS[2],ARGV[3],ARGV[2]);return 1";
const clear="\nlocal raw=redis.call('HGET',KEYS[2],ARGV[1]);if not raw then return 0 end\nif ARGV[2]~='' and redis.call('HGET',KEYS[3],ARGV[1])~=ARGV[2] then return -1 end\nfor _,i in ipairs(cjson.decode(raw)) do redis.call('HINCRBY',KEYS[1],i.productId,-i.quantity) end\nredis.call('HDEL',KEYS[2],ARGV[1]);redis.call('HDEL',KEYS[3],ARGV[1]);redis.call('INCR',KEYS[4]);return 1";
module.exports=async(req,res)=>{
 const e=process.env;
 if(e.VERCEL_ENV!=='preview'||e.VERCEL_GIT_COMMIT_REF!=='orderdesk-ledger-probe-20261218')return res.status(404).end();
 const prefix='hoh:isolated-test:'+require('crypto').randomUUID();
 const [p,h,s,v]=['p','h','s','v'].map(k=>prefix+':'+k);
 async function cmd(...body){
 const r=await fetch(e.KV_REST_API_URL,{method:'POST',headers:{Authorization:'Bearer '+e.KV_REST_API_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await r.json();if(!r.ok||data.error)throw Error('redis');return data.result}
 const add=id=>cmd('EVAL',hold,3,p,h,v,'{"green":1}','[{"productId":"green","quantity":1}]',id,'0');
 const done=session=>cmd('EVAL',clear,4,p,h,s,v,'test',session);
 try{
 const results=[await add('test'),await add('test'),await add('other'),await cmd('HGET',p,'green')];
 await cmd('HSET',s,'test','session');
 results.push(await done('wrong'),await done('session'),await done('session'),await add('late'),await cmd('HGET',p,'green'));
 return res.json({results});
 }catch{return res.status(503).json({failed:true})}finally{await cmd('DEL',p,h,s,v)}
};