'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {preflight,candidateKey}=require('../lib/inventory-cutover-preflight');
const B=require('../lib/inventory-baseline-20261226.json');
const {paidInvoiceEvent}=require('../lib/replacement-checkout');
test('current tracker seed is 599 sellable units; unavailable sources never initialize live stock',async()=>{
 assert.equal(Object.values(B.stock).reduce((a,b)=>a+b,0),599);
 const writes=[];
 const command=async args=>{if(args[0]==='SET'){writes.push(args[1]);return 'OK'}if(args[0]==='HLEN')return 0;if(args[0]==='HMGET')return args.slice(2).map(()=>null);return null};
 const r=await preflight({command,env:{},authorize:async()=>{throw Error('unavailable')},fetchImpl:async()=>{throw Error('network-disabled')},now:()=>Date.parse('2026-12-26T15:00:00Z')});
 assert.equal(r.candidateReady,false);assert.equal(writes.includes(candidateKey),false);assert.ok(writes.includes(candidateKey+':report'));
});
test('approved invoice uses one verified payment identity and rejects installment ambiguity',()=>{
 const o={id:'in_mock',livemode:true,status:'paid',currency:'usd',created:100,total:1400,amount_paid:1400,metadata:{hoh_orderdesk_stock:'new_unreserved'}};
 const lines=[{description:'Palm Green Palm Bunny Needle Minder — Wholesale',quantity:1,amount:1400}];
 const p={status:'paid',amount_paid:1400,payment:{type:'payment_intent',payment_intent:'pi_mock'}};
 assert.equal(paidInvoiceEvent(o,lines,p).paymentId,'pi_mock');
 assert.throws(()=>paidInvoiceEvent(o,lines,{...p,amount_paid:700}));
});
