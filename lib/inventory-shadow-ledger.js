'use strict';
// Isolated replacement ledger. No network calls, marketplace writes, or changes
// to checkout. A future importer must use canonical source IDs and a verified baseline.
const {expand, validateStock, applyAdjustment} = require('./inventory-sync-plan');
const CHANNELS = new Set(['stripe-checkout','stripe-invoice','etsy','faire']);
const integer = n => Number.isSafeInteger(n) && n >= 0;
const sorted = value => Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));
function baseline(stock, cutoffMs) {
  if (!integer(cutoffMs) || cutoffMs === 0) throw new Error('Invalid verified baseline cutoff');
  return {schema:1, cutoffMs, revision:0, stock:validateStock(stock), orders:{}, reviews:{}};
}
function orderIdentity(order) {
  if (!CHANNELS.has(order.channel) || typeof order.orderId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(order.orderId)) throw new Error('Invalid canonical order identity');
  return order.channel+':'+order.orderId;
}
function validateState(state) {
  if (!state || state.schema !== 1 || !integer(state.cutoffMs) || !integer(state.revision) || !state.orders || !state.reviews) throw new Error('Ledger is not initialized');
  validateStock(state.stock);
}
function review(state,key,reason) {
  if (state.reviews[key] === reason) return {state,status:'review',reason};
  return {state:{...state,revision:state.revision+1,reviews:{...state.reviews,[key]:reason}},status:'review',reason};
}
function recordPaidOrder(state, order) {
  validateState(state);
  const key=orderIdentity(order);
  if (!integer(order.paidAtMs) || order.paidAtMs === 0) return review(state,key,'missing-payment-time');
  if (order.paidAtMs <= state.cutoffMs) return {state,status:'before-baseline'};
  if (order.paymentStatus !== 'paid') return {state,status:'not-paid'};
  return recordCommitment(state,order,key,{paidAtMs:order.paidAtMs});
}
// Faire wholesale inventory is reserved on a verified order, independently
// of the eventual retailer payment or brand payout.
function recordFaireCommitment(state,order){
  validateState(state);
  const key=orderIdentity(order);
  if(order.channel!=='faire')throw new Error('Invalid Faire commitment');
  if(!integer(order.committedAtMs)||order.committedAtMs===0)return review(state,key,'missing-commitment-time');
  if(order.committedAtMs<=state.cutoffMs)return {state,status:'before-baseline'};
  if(order.commitmentStatus!=='confirmed')return review(state,key,'unverified-commitment');
  return recordCommitment(state,order,key,{committedAtMs:order.committedAtMs,source:'faire-wholesale-reservation'});
}
function recordCommitment(state,order,key,timing){
  if(state.reviews[key]==='cancellation-or-return-needs-review') return {state,status:'review',reason:state.reviews[key]};
  let lines;
  try { lines=sorted(expand(order.items)); } catch { return review(state,key,'unmapped-or-invalid-items'); }
  const previous=state.orders[key];
  if (previous) {
    if (JSON.stringify(previous.lines) !== JSON.stringify(lines)) return review(state,key,'conflicting-duplicate');
    return {state,status:'duplicate'};
  }
  let stock;
  try { stock=applyAdjustment(state.stock,Object.entries(lines).map(([productId,quantity])=>({productId,quantity})),-1); }
  catch { return review(state,key,'insufficient-stock'); }
  const reviews={...state.reviews}; delete reviews[key];
  return {state:{...state,stock,reviews,revision:state.revision+1,orders:{...state.orders,[key]:{lines,...timing}}},status:'applied'};
}
// A refund or cancellation is not proof that physical stock has been returned.
// Flag rather than silently putting items back on sale.
function flagCancellation(state, order) {
  validateState(state);
  return review(state,orderIdentity(order),'cancellation-or-return-needs-review');
}
function compareSnapshot(state, observedStock) {
  validateState(state);
  const observed=validateStock(observedStock);
  return Object.keys(state.stock).filter(id=>state.stock[id]!==observed[id]).map(productId=>({productId,expected:state.stock[productId],observed:observed[productId],difference:observed[productId]-state.stock[productId]}));
}
// State is stored as one value, so order identity, counts and review status commit
// together. Caller supplies a dedicated shadow-store CAS adapter, never live stock.
async function transact(store, transform, maxAttempts=5) {
  if (!integer(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new Error('Invalid retry budget');
  for(let attempt=0; attempt<maxAttempts; attempt++) {
    const raw=await store.read();
    if(typeof raw!=='string') throw new Error('Shadow ledger is not initialized');
    const state=JSON.parse(raw);
    const result=transform(state);
    if(result.state===state) return result;
    if(await store.compareAndSet(raw,JSON.stringify(result.state))) return result;
  }
  throw new Error('Shadow ledger contention; retry without changing live inventory');
}
// Redis adapter is deliberately bound to a separate shadow namespace and never
// uses checkout keys. Pass an authorized command transport explicitly.
function shadowStore(command, runId) {
  if (typeof command !== 'function' || typeof runId!=='string' || !/^[A-Za-z0-9_-]{1,80}$/.test(runId)) throw new Error('Invalid shadow store configuration');
  const key='hoh:inventory:shadow:v1:'+runId;
  return {
    async initialize(state) { validateState(state); return (await command(['SET',key,JSON.stringify(state),'NX']))==='OK'; },
    read:()=>command(['GET',key]),
    async compareAndSet(expected,next) {
      const script="if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; redis.call('SET',KEYS[1],ARGV[2]); return 1";
      return (await command(['EVAL',script,1,key,expected,next]))===1;
    }
  };
}
module.exports={baseline, recordPaidOrder, recordFaireCommitment, flagCancellation, compareSnapshot, transact, shadowStore};
