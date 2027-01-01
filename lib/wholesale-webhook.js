'use strict';
// A provider notification is an untrusted hint until its raw signature and
// the provider's authoritative checkout and payment intent have been checked.
const crypto=require('node:crypto');
function verified(raw,header,secret,now=Math.floor(Date.now()/1000)){
 if(!Buffer.isBuffer(raw)||raw.length>1024*1024||typeof header!=='string'||typeof secret!=='string'||secret.length<16)return false;
 const parts=header.split(',').map(x=>x.split('=')),timestamps=parts.filter(([k])=>k==='t');
 if(timestamps.length!==1||!/^\d+$/.test(timestamps[0][1]))return false;
 const t=Number(timestamps[0][1]);if(!Number.isSafeInteger(t)||Math.abs(now-t)>300)return false;
 const digest=crypto.createHmac('sha256',secret).update(t+'.').update(raw).digest();
 return parts.some(([k,v])=>k==='v1'&&/^[a-f0-9]{64}$/i.test(v)&&crypto.timingSafeEqual(digest,Buffer.from(v,'hex')));
}
async function process({raw,signature,secret,service,clock=Date.now}){
 if(!verified(raw,signature,secret,Math.floor(clock()/1000)))throw Error('INVALID_SIGNATURE');
 const event=JSON.parse(raw.toString('utf8'));
 if(event.livemode!==false||!/^evt_[A-Za-z0-9_]+$/.test(event.id||''))return {status:'ignored'};
 const obj=event.data?.object,id=obj?.id;
 if(!/^cs_test_[A-Za-z0-9_]+$/.test(id||'')||obj.metadata?.sales_channel!=='wholesale_website'||obj.metadata?.hoh_test_record!=='wholesale-review')return {status:'ignored'};
 if(event.type==='checkout.session.expired')return service.paid(id);
 if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type))return service.authorize(id);
 if(event.type==='checkout.session.async_payment_failed')return {status:'awaiting-expiration'};
 return {status:'ignored'};
}
module.exports={verified,process};
