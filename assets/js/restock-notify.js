/* Restock notification is separate from the cart and inventory writes. */
(() => {
  const buttons = new WeakMap();
  const entries = new Map();
  let enabled = false;
  const base = ['houseofhendler.com','www.houseofhendler.com'].includes(location.hostname)
    ? 'https://house-of-hendler-website.vercel.app' : '';
  let dialog;
  function open(id, name) {
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'hoh-restock-dialog';
      dialog.innerHTML = '<button type="button" class="hoh-restock-close" aria-label="Close">×</button><h2>Worth the Wait</h2><p class="hoh-restock-product"></p><p>A little something to look forward to. We’ll email you when your favorite is back in stock. Availability is checked daily.</p><form><label for="hoh-restock-email">Your email address</label><input id="hoh-restock-email" type="email" name="email" maxlength="254" autocomplete="email" required><button type="submit" class="btn btn-block">Notify Me</button><p class="hoh-restock-status" role="status" aria-live="polite"></p></form><small>One notification when your item returns within 90 days. <a href="privacy.html">Privacy policy</a></small>';
      document.body.append(dialog);
      dialog.querySelector('.hoh-restock-close').addEventListener('click', () => dialog.close());
    }
    const form = dialog.querySelector('form');
    const status = dialog.querySelector('[role="status"]');
    const submit = form.querySelector('button');
    dialog.querySelector('.hoh-restock-product').textContent = name;
    status.textContent = '';
    form.reset();
    submit.disabled = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      status.textContent = 'Saving your request…';
      try {
        const response = await fetch(base + '/api/restock-notifications', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({productId:id,email:form.email.value}), signal:AbortSignal.timeout(12000)
        });
        if (response.status === 409) {
          status.textContent = 'Good news! This item is available again. Refresh the page to shop.';
          return;
        }
        if (!response.ok) throw new Error('Unable to subscribe');
        status.textContent = 'You’re on the list! We’ll email you when it’s back.';
        form.reset();
      } catch (_) {
        status.textContent = 'We couldn’t save your request. Please try again.';
      } finally { submit.disabled = false; }
    };
    if (!dialog.open) dialog.showModal();
    form.email.focus();
  }
  window.HOHRestock = {
    update(purchase, id, soldOut, name) {
      entries.set(purchase,{id,soldOut,name});
      let button = buttons.get(purchase);
      if (!soldOut || !enabled) { if (button) button.hidden = true; return; }
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-outline-navy hoh-restock-button';
        button.textContent = 'Email Me When Back in Stock';
        purchase.insertAdjacentElement('afterend', button);
        buttons.set(purchase,button);
      }
      button.hidden = false;
      button.onclick = () => open(id,name);
    }
  };
  async function readiness(){
    try { const r=await fetch(base+'/api/restock-notifications',{cache:'no-store',signal:AbortSignal.timeout(8000)}); enabled=r.ok&&(await r.json()).ready===true; } catch(_) { enabled=false; }
    for(const [purchase,{id,soldOut,name}] of entries) window.HOHRestock.update(purchase,id,soldOut,name);
  }
  document.addEventListener('DOMContentLoaded',()=>{
    document.querySelectorAll('[data-restock-id]').forEach(purchase=>window.HOHRestock.update(purchase,purchase.dataset.restockId,true,'Tortoise Scallop Thread Organizer — Classic Tortoise'));
    readiness();setInterval(readiness,60000);
  });
})();
