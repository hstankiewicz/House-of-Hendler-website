/* Preview only. Reads existing rendered sold-out labels; never modifies purchase buttons,
   calls inventory services, collects addresses, or sends email. Remove before production release. */
document.addEventListener('DOMContentLoaded', () => {
  function update() {
    const buttons = Array.from(document.querySelectorAll('.product-card a.btn,[data-exit-zero-buy]'));
    for (const button of buttons) {
      if (button.closest('.hoh-restock-preview')) continue;
      const slot = button.nextElementSibling;
      const existing = slot && slot.matches('.hoh-restock-preview') ? slot : null;
      const soldOut = button.textContent.trim().toLowerCase() === 'sold out';
      if (!soldOut) { if (existing) existing.remove(); continue; }
      if (existing) continue;
      const detail = document.createElement('details');
      detail.className = 'hoh-restock-preview';
      detail.innerHTML = '<summary class="btn btn-outline-navy">Email Me When Back in Stock</summary><div class="restock-panel"><label>Email address<input type="email" placeholder="your@email.com" disabled></label><button type="button" class="btn btn-pink" disabled>Notify Me</button><p>Visual preview only — no email is collected or sent.</p></div>';
      button.insertAdjacentElement('afterend', detail);
    }
  }
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return; scheduled = true;
    requestAnimationFrame(() => { scheduled = false; update(); });
  });
  const main = document.querySelector('main');
  if (main) observer.observe(main, {subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['aria-disabled']});
  update();
});
