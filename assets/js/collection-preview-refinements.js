/* Presentation-only controls. Existing native selects and stock handlers remain authoritative. */
document.addEventListener('DOMContentLoaded',()=>{
 const detailPaths={"pink":"product-palm-bunny-pink.html","green":"product-palm-bunny-green.html","blue":"product-palm-bunny-blue.html","trio":"product-palm-bunny-trio.html","tortoise-blonde":"product-tortoise-blonde.html","tortoise-classic":"product-tortoise-classic.html","parlor-lantern-green":"product-parlor-lantern-green.html","parlor-lantern-navy":"product-parlor-lantern-navy.html","parlor-lantern-pink":"product-parlor-lantern-pink.html","parlor-pagoda-frame-green":"product-parlor-pagoda-frame-green.html","parlor-pagoda-frame-navy":"product-parlor-pagoda-frame-navy.html","parlor-pagoda-frame-pink":"product-parlor-pagoda-frame-pink.html","parlor-bamboo-chair":"product-parlor-bamboo-chair.html","parlor-curio-cabinet":"product-parlor-curio-cabinet.html","parlor-accent-lamp":"product-parlor-accent-lamp.html"};
 const colors={Green:'#47865B',Navy:'#102E4F',Pink:'#EBAAC0'};
 document.querySelectorAll('[data-parlor-color]').forEach(select=>{
  const group=document.createElement('div');group.className='hoh-swatches';group.setAttribute('role','group');group.setAttribute('aria-label','Color');
  const buttons=[...select.options].map(option=>{
   const button=document.createElement('button');button.type='button';button.setAttribute('aria-label',option.text);
   const dot=document.createElement('span');dot.className='hoh-swatch-dot';dot.style.background=colors[option.text];dot.setAttribute('aria-hidden','true');
   button.append(dot,document.createTextNode(option.text));
   button.addEventListener('click',()=>{select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}));});group.append(button);return [button,option.value];
  });
  const sync=()=>buttons.forEach(([button,value])=>button.setAttribute('aria-pressed',String(select.value===value)));
  select.addEventListener('change',sync);select.insertAdjacentElement('afterend',group);select.hidden=true;select.style.display='none';sync();
 });
 if(document.querySelector('.hoh-product-detail'))return;
 document.querySelectorAll('.product-card').forEach(card=>{
  const info=card.querySelector('.info');if(!info)return;
  const select=card.querySelector('[data-parlor-color]');
  const buy=card.querySelector('[data-parlor-buy],a.btn[href^="cart.html?add="], [data-live-stock-id]');
  const title=info.querySelector('h3')?.textContent.trim();
  const id=()=>select?.value||card.dataset.productId||buy?.dataset.liveStockId||((window.SITE_CONFIG?.products||[]).find(p=>p.name===title)?.id)||({'Blonde Tortoise':'tortoise-blonde','Classic Tortoise':'tortoise-classic'}[title]);
  if(!detailPaths[id()])return;
  const link=document.createElement('a');link.className='hoh-detail-link';link.textContent='View Details';
  const sync=()=>{link.href=detailPaths[id()];link.setAttribute('aria-label','View details: '+(window.SITE_CONFIG.products.find(p=>p.id===id())?.name||title));};
  sync();info.append(link);select?.addEventListener('change',sync);
 });
});
