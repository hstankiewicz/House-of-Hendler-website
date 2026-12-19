module.exports=async(req,res)=>{
res.setHeader('Cache-Control','no-store');
if(process.env.VERCEL_ENV!=='preview'||req.method!=='GET')return res.status(404).end();
const url=process.env.KV_REST_API_URL,token=process.env.KV_REST_API_TOKEN;
if(!url||!token||!process.env.RESEND_API_KEY)return res.status(503).json({error:'Preview credentials missing'});
try{
const lock=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(['SET','hoh:restock:smoke:20261219','attempted','NX','EX',86400]),signal:AbortSignal.timeout(5000)});
const data=await lock.json();
if(!lock.ok||data.error)return res.status(503).json({error:'Redis check failed'});
if(data.result!=='OK')return res.status(409).json({error:'Test already attempted'});
const result=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'hoh-restock-smoke-20261219'},body:JSON.stringify({from:'House of Hendler <heather@houseofhendler.com>',to:['heather@houseofhendler.com'],subject:'House of Hendler — restock notification system test',text:'This is a controlled test of your back-in-stock email delivery. No product inventory, actual customer signup, or order was changed.'}),signal:AbortSignal.timeout(10000)});
const payload=await result.json();
return res.status(result.ok?200:502).json({redisVerified:true,emailAccepted:result.ok,providerStatus:result.status,providerError:result.ok?undefined:String(payload.message||payload.name||'Provider rejected test').slice(0,300)});
}catch(e){return res.status(503).json({error:'Test connection failed'});}
};