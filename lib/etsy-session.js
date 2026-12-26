'use strict';
const {randomBytes,createCipheriv}=require('node:crypto');
const {decryptTokens}=require('./etsy-readonly');
const {refreshToken}=require('./etsy-oauth');
const STORAGE='hoh:etsy:authorization:v1:tokens', LOCK=STORAGE+':refresh-lock';
function encryptTokens(value,encodedKey){
 const key=Buffer.from(encodedKey||'','base64url');
 if(key.length!==32)throw Error('invalid-token-key');
 const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);
 const data=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);
 return [iv,c.getAuthTag(),data].map(b=>b.toString('base64url')).join('.');
}
async function session(env,{command,refresh=refreshToken,now=()=>Date.now()}){
 if(env.VERCEL_ENV!=='production'||!env.ETSY_API_KEY||!env.ETSY_SHARED_SECRET||!env.ETSY_TOKEN_ENCRYPTION_KEY)throw Error('etsy-session-unavailable');
 const decode=raw=>decryptTokens(raw,env.ETSY_TOKEN_ENCRYPTION_KEY);
 const credentials=(tokens,refreshed)=>({key:env.ETSY_API_KEY,secret:env.ETSY_SHARED_SECRET,tokens,refreshed});
 let stored=await command(['GET',STORAGE]),old=decode(stored);
 if(old.expiresAt>now()+120000)return credentials(old,false);
 const nonce=randomBytes(24).toString('hex');
 if(await command(['SET',LOCK,nonce,'NX','PX',60000])!=='OK')throw Error('etsy-refresh-in-progress');
 let success=false;
 try{
  stored=await command(['GET',STORAGE]);old=decode(stored);
  if(old.expiresAt>now()+120000){success=true;return credentials(old,false);}
  if(typeof old.refreshToken!=='string'||!old.refreshToken.startsWith(old.userId+'.'))throw Error('invalid-refresh-identity');
  const grant=await refresh(env.ETSY_API_KEY,old.refreshToken);
  if(!grant.accessToken?.startsWith(old.userId+'.')||!grant.refreshToken?.startsWith(old.userId+'.')||!Number.isSafeInteger(grant.expiresAt)||grant.expiresAt<=now()+120000)throw Error('invalid-refresh-response');
  const next={...old,...grant};
  const saved=await command(['EVAL',"if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~=ARGV[2] then return 0 end; redis.call('SET',KEYS[1],ARGV[3]);return 1",2,STORAGE,LOCK,stored,nonce,encryptTokens(next,env.ETSY_TOKEN_ENCRYPTION_KEY)]);
  if(saved!==1)throw Error('etsy-refresh-storage-conflict');
  success=true;return credentials(next,true);
 }finally{
  // Do not immediately retry an ambiguous token exchange; the lease expires.
  if(success)await command(['EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end;return 0",1,LOCK,nonce]).catch(()=>{});
 }
}
module.exports={session,encryptTokens,STORAGE,LOCK};
