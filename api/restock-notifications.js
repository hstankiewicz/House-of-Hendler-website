const {ready,products,validEmail,purchasable,signup,getStock,authorized,processQueue}=require('../lib/restock-notifications');
module.exports=async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  const origin=String(req.headers.origin||'');
  if(origin&&!['https://houseofhendler.com','https://www.houseofhendler.com'].includes(origin))return res.status(403).json({error:'Origin not allowed'});
  if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type');}
  if(req.method==='OPTIONS')return res.status(204).end();
  if(req.method==='GET'&&!req.headers.authorization)return res.status(200).json({ready:ready()});
  if(!ready())return res.status(503).json({error:'Restock notifications are not configured'});
  try{
    if(req.method==='GET'){
      if(!authorized(req.headers.authorization))return res.status(401).json({error:'Unauthorized'});
      return res.status(200).json(await processQueue(await getStock()));
    }
    if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
    const id=req.body?.productId;
    const email=typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
    if(typeof id!=='string'||!Object.hasOwn(products,id)||!validEmail(email))return res.status(400).json({error:'Invalid request'});
    const availability=purchasable(id,await getStock());
    if(availability===true)return res.status(409).json({error:'Product is in stock'});
    if(availability!==false)return res.status(503).json({error:'Stock unavailable'});
    const ip=String(req.headers['x-vercel-forwarded-for']||req.headers['x-forwarded-for']||'unknown').split(',')[0].trim();
    if(!await signup(id,email,ip))return res.status(429).json({error:'Please try again later'});
    return res.status(200).json({ok:true});
  }catch(_){return res.status(503).json({error:'Restock service temporarily unavailable'});}
};
