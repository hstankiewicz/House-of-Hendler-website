const test=require('node:test'),assert=require('node:assert/strict');
const {plan,oldClosed}=require('../lib/collected-wall-install');
const {products}=require('../lib/collected-wall-preflight');
const {catalog}=require('../lib/inventory-sync-plan');
const {rows}=require('../lib/etsy-inventory-map');
const {map}=require('../lib/faire-inventory-map');
const E=require('../lib/replacement-stock-engine');
const stock=Object.fromEntries(Object.keys(catalog).filter(id=>!id.startsWith('collected-wall-')).map(id=>[id,10]));
const proof={verified:true,etsy:products.map(p=>({...rows.find(r=>r.productId===p.id),writePayloadReady:true})),faire:products.map(p=>({variant:Object.keys(map).find(v=>map[v][1]===p.id),sku:p.sku,productId:p.id,quantity:p.qty}))};
test('missing collection is never available or projected; installing preserves the existing ledger',()=>{
 let s=E.initial(stock,1);s=E.reserve(s,'hold1',[{productId:'green',quantity:2}]).state;
 assert.equal(E.reserve(s,'hold2',[{productId:products[0].id,quantity:1}]).status,'out-of-stock');
 assert.equal(E.projection(s).etsy.some(x=>x.sku===products[0].sku),false);
 const result=plan(s,{etsy:{old:{id:'1',quantity:{X:5}}},faire:{X:7}},proof);
 assert.equal(result.next.revision,s.revision+1);assert.deepEqual(result.next.holds,s.holds);
 assert.equal(result.nextBook.etsy.old.quantity.X,5);assert.equal(result.nextBook.faire.X,7);
 for(const p of products){assert.equal(result.next.stock[p.id],p.qty);assert.equal(E.projection(result.next).website[p.id],p.qty)}
 assert.equal(E.reserve(result.next,'hold2',[{productId:products[0].id,quantity:1}]).status,'reserved');
 assert.throws(()=>plan(result.next,result.nextBook,proof),/existing-plate-stock/);
 assert.throws(()=>plan(s,{etsy:{},faire:{},pending:{}},proof),/marketplace-baseline/);
});
test('legacy preorder closure must be verified for every route',async()=>{
 await assert.rejects(oldClosed(async()=>({status:200})),/not-closed/);
 await oldClosed(async()=>({status:410}));
});
