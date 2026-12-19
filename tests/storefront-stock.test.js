const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('assets/js/parlor-stock.js','utf8');
function element(href){const attrs=new Map(href?[['href',href]]:[]);return {attrs,textContent:'',set href(v){attrs.set('href',v)},get href(){return attrs.get('href')},getAttribute(k){return attrs.get(k)??null},setAttribute(k,v){attrs.set(k,v)},removeAttribute(k){attrs.delete(k)},hasAttribute(k){return attrs.has(k)},closest(){return null}}}
test('live availability, variant selection, bundle, failure, recovery',async()=>{
 const pink=element('cart.html?add=pink'), trio=element('cart.html?add=trio'), blonde=element('cart.html?add=tortoise-blonde'), exit=element('cart.html?add=exit-zero');exit.setAttribute('data-exit-zero-buy','');
 const parlor=element('cart.html?add=parlor-lantern-green'), image=element(), note=element(), select={value:'parlor-lantern-green',addEventListener(_,fn){this.change=fn}};
 const card={dataset:{},querySelector(k){return {'[data-parlor-color]':select,'[data-parlor-buy]':parlor,'[data-parlor-availability]':note,'img':image,'select':select}[k]}};
 const handlers={}, doc={hidden:false,querySelectorAll(q){return q==='[data-parlor-card]'?[card]:[pink,trio,blonde,exit]},addEventListener(k,fn){handlers[k]=fn}};
 const products=['pink','green','blue','trio','tortoise-blonde','parlor-lantern-green','parlor-lantern-pink'].map(id=>({id,name:id,image:id+'.png'}));
 let data, bad=false, tick;
 const context={window:{SITE_CONFIG:{products}},document:doc,location:{hostname:'houseofhendler.com',href:'https://houseofhendler.com/shop.html'},URL,AbortSignal,setInterval:fn=>{tick=fn},fetch:async()=>({ok:!bad,json:async()=>data})};
 vm.runInNewContext(source,context);
 const snapshot=(p,b,g,l,lp,e)=>({products:Object.fromEntries(Object.entries({pink:p,blue:b,green:g,'tortoise-blonde':l,'parlor-lantern-green':0,'parlor-lantern-pink':lp}).map(([id,available])=>[id,{available}])),exitZeroAvailable:e});
 data=snapshot(0,2,2,5,3,false);
 handlers.DOMContentLoaded();
 await new Promise(setImmediate);
 assert.equal(pink.textContent,'Sold Out');assert.equal(pink.href,undefined);assert.equal(trio.textContent,'Sold Out');assert.equal(blonde.textContent,'Add to Cart');assert.equal(exit.textContent,'Sold Out');assert.equal(parlor.textContent,'Sold Out');
 select.value='parlor-lantern-pink';select.change();assert.equal(parlor.textContent,'Add to Cart');
 data=snapshot(2,2,2,0,0,true);await tick();assert.equal(trio.textContent,'Add to Cart');assert.equal(blonde.textContent,'Sold Out');assert.equal(exit.textContent,'Add to Cart');assert.equal(parlor.textContent,'Sold Out');
 bad=true;await tick();assert.equal(blonde.textContent,'Temporarily Unavailable');assert.equal(blonde.href,undefined);
 bad=false;data=snapshot(2,2,2,8,2,true);await tick();assert.equal(blonde.textContent,'Add to Cart');assert.equal(blonde.href,'cart.html?add=tortoise-blonde');
});
