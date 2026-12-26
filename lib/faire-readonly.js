'use strict';
// Only GET requests from the official Faire API. No order acceptance,
// inventory changes, shipping updates, or automatic retries.
const BASE='https://www.faire.com/external-api/v2/';
const TYPES=new Set(['orders','products']);
const COUNT_LIMIT=50;
async function fetchPage(kind,{token,fetchImpl=fetch,cursor,updatedAtMin}={}) {
  if (!TYPES.has(kind)) throw new Error('Unsupported Faire resource');
  if (typeof token!=='string'||!token.trim()) throw new Error('Faire token missing');
  const url=new URL(kind,BASE);
  url.searchParams.set('limit',String(COUNT_LIMIT));
  if(cursor) url.searchParams.set('cursor',cursor);
  if(updatedAtMin) {
    if(!Number.isFinite(Date.parse(updatedAtMin))) throw new Error('Invalid Faire timestamp');
    url.searchParams.set('updated_at_min',new Date(updatedAtMin).toISOString());
  }
  const res=await fetchImpl(url.toString(),{
    method:'GET', headers:{'X-FAIRE-ACCESS-TOKEN':token,'Accept':'application/json'},
    redirect:'error', cache:'no-store',signal:AbortSignal.timeout(15000)
  });
  if(!res.ok) throw new Error('Faire '+kind+' HTTP '+res.status);
  const data=await res.json();
  if(!Array.isArray(data[kind])) throw new Error('Unexpected Faire '+kind+' schema');
  if(data.cursor!=null&&typeof data.cursor!=='string') throw new Error('Invalid Faire cursor');
  return {records:data[kind],cursor:data.cursor||null};
}
// Do not silently truncate a paginated import: the caller must continue
// from nextCursor or reject the incomplete result. Never advance watermark
// until all pages are durably processed. Keep raw customer data out of logs.
async function scan(kind,{maxPages=3,...options}={}) {
  if(!Number.isInteger(maxPages)||maxPages<1||maxPages>10) throw new Error('Invalid Faire page budget');
  const records=[]; let cursor=options.cursor||null; const seen=new Set(cursor?[cursor]:[]);
  for(let page=0;page<maxPages;page++){
    const result=await fetchPage(kind,{...options,cursor});
    records.push(...result.records);
    cursor=result.cursor;
    if(!cursor) return {records,complete:true,nextCursor:null};
    if(seen.has(cursor)) throw new Error('Repeated Faire cursor');
    seen.add(cursor);
  }
  return {records,complete:false,nextCursor:cursor};
}
// Aggregate-only diagnostics; don't expose customer addresses, keys, raw
// response bodies, order IDs or any other personal information.
async function preflight(options) {
  const result={};
  for(const kind of TYPES){
    try {
      const page=await fetchPage(kind,options);
      result[kind]={ok:true,firstPageCount:page.records.length,hasMore:Boolean(page.cursor)};
    } catch(err) {
      const status=String(err.message).match(/^Faire (orders|products) HTTP (\d+)$/);
      result[kind]={ok:false,httpStatus:status?Number(status[2]):null};
    }
  }
  return result;
}
module.exports={fetchPage,scan,preflight};
