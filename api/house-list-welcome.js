// No new subscribers are enrolled unless all welcome configuration is present and enabled.
const {assignWelcome,signatureValid,enabled}=require("../lib/house-list-welcome");
module.exports=async function(req,res){
  if(req.method!=="POST") return res.status(405).end();
  if(!enabled()) return res.status(503).end();
  try {
    const chunks=[]; let size=0;
    for await(const chunk of req){const buf=Buffer.from(chunk);size+=buf.length;if(size>1024*1024)return res.status(413).end();chunks.push(buf);}
    const raw=Buffer.concat(chunks);
    if(!signatureValid(raw,req.headers.signature,process.env.MAILERLITE_WEBHOOK_SECRET))return res.status(401).end();
    const event=JSON.parse(raw.toString("utf8"));
    if(!["subscriber.created","subscriber.active","subscriber.updated","subscriber.added_to_group"].includes(event.type))return res.status(204).end();
    if(event.type==="subscriber.added_to_group"&&String(event.group?.id)!=="196410869247116743")return res.status(204).end();
    await assignWelcome(event.subscriber?.id);
    return res.status(204).end();
  }catch(error){console.error("House List webhook retry required",{status:error.status||0});return res.status(503).end();}
};
module.exports.config={api:{bodyParser:false}};
