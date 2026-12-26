'use strict';
const {createHash}=require('node:crypto');
const {catalog}=require('./inventory-sync-plan');
// Verified live Etsy listing inventory, Dec 25, 2026; no inferred title
// matches. Each row binds listing + product identity, SKU, shared product ID.
const rows=[
 ['129130d84b9b2668','5d7837034dfbc2b5','HH-TO-BT','tortoise-blonde',2],
 ['129130d84b9b2668','75d05e7b3fa84146','HH-TO-CT','tortoise-classic',0],
 ['9ebbb374b9cbb333','0d74f8070057e8b0','HOH-BUN-PNK','pink',100],
 ['9ebbb374b9cbb333','f143d9f07644c4f1','HOH-BUN-GRN-01','green',100],
 ['9ebbb374b9cbb333','54b40bd1a60bef15','HOH-BUN-BLU','blue',97],
 ['458e59b5281f0c3e','bd83da9d93f56484','HOH-CAB','parlor-curio-cabinet',45],
 ['4fa557ffd2a71e65','cb9d0c23d0a4566d','HOH-EXIT-ZERO','exit-zero',72],
 ['0564695bff5f7568','4379b4ee3a739253','HOH-LAMP','parlor-accent-lamp',26],
 ['b1cb7f8074415e70','762fa4d08058db1b','HOH-LAN-PNK','parlor-lantern-pink',24],
 ['b1cb7f8074415e70','12c2e09c7df0910b','HOH-LAN-GRN','parlor-lantern-green',28],
 ['b1cb7f8074415e70','dfa78899d4b773b1','HOH-LAN-BLU','parlor-lantern-navy',28],
 ['30dcdbb43b8ac7e4','1b5690da42ce96e8','HOH-PAG-GRN','parlor-pagoda-frame-green',26],
 ['30dcdbb43b8ac7e4','4002de8273fb8871','HOH-PAG-PNK','parlor-pagoda-frame-pink',32],
 ['30dcdbb43b8ac7e4','991bd596d444952a','HOH-PAG-BLU','parlor-pagoda-frame-navy',23]
].map(([listing,product,sku,productId,observedQuantity])=>Object.freeze({listing,product,sku,productId,observedQuantity}));
const map=Object.freeze(Object.fromEntries(rows.map(r=>[r.listing+':'+r.product,r])));
function hashId(value){return /^[1-9][0-9]{0,19}$/.test(String(value))?createHash('sha256').update(String(value)).digest('hex').slice(0,16):null}
function resolveHashed({listing,product,sku,quantity}){
 const match=map[listing+':'+product];
 if(!match||sku&&sku!==match.sku||!Number.isSafeInteger(quantity)||quantity<=0)throw Error('Unmapped or conflicting Etsy line');
 return {productId:match.productId,quantity};
}
function resolveLine(t){return resolveHashed({listing:hashId(t.listing_id),product:hashId(t.product_id),sku:t.sku,quantity:t.quantity})}
function observedSnapshot(){
 const stock=Object.fromEntries(Object.keys(catalog).map(k=>[k,0]));
 for(const r of rows)stock[r.productId]=r.observedQuantity;
 return stock;
}
// A receipt creation timestamp is not proof of payment time. Existing verified
// baseline identities must be seeded before any importer can apply stock.
function normalizeReceipt(receipt){
 if(!/^[1-9][0-9]{0,19}$/.test(String(receipt?.receipt_id)))throw Error('Invalid Etsy receipt identity');
 const identity={channel:'etsy',orderId:String(receipt.receipt_id)};
 if(receipt.is_paid!==true||!['paid','completed'].includes(String(receipt.status||'').toLowerCase())||!Array.isArray(receipt.transactions)||receipt.transactions.length===0)return {...identity,status:'review',reason:'unverified-payment-or-state'};
 const txs=receipt.transactions;
 if(txs.some(t=> !/^[1-9][0-9]{0,19}$/.test(String(t.transaction_id)))||new Set(txs.map(t=>String(t.transaction_id))).size!==txs.length)return {...identity,status:'review',reason:'duplicate-or-invalid-transaction'};
 try{return {...identity,status:'requires-baseline-and-payment-time',items:txs.map(resolveLine)}}
 catch{return {...identity,status:'review',reason:'unmapped-or-conflicting-line'}}
}
module.exports={rows,map,hashId,resolveHashed,resolveLine,observedSnapshot,normalizeReceipt};
