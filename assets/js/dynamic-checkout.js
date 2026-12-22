/* Clean House of Hendler dynamic checkout: address entered once, EasyPost rate updates in place. */
(() => {
  const CART_KEY = "hoh-cart-rebuild";
  const STRIPE_PUBLISHABLE_KEY = "pk_live_51U8UJRKEDXkXigZmaUO0gBl9CBatEAQ3keZAAC5scQD8nCIzDuMUUy48By2uPzq2R0lFALO4IzV1NJsldHLtrP3g00NaUyX9Wy";
  const API_BASE = ["houseofhendler.com", "www.houseofhendler.com"].includes(window.location.hostname)
    ? "https://house-of-hendler-website.vercel.app"
    : "";
  let checkout;
  let actions;
  let sessionId = "";
  let shippingReady = false;
  let canConfirm = false;
  let lastSignature = "";
  let timer;

  function product(id){ return window.SITE_CONFIG?.products?.find((p) => p.id === id) || null; }
  function loadCart(){ try { const v=JSON.parse(localStorage.getItem(CART_KEY)||"{}"); return v&&typeof v==="object"&&!Array.isArray(v)?v:{}; } catch(_){ return {}; } }
  function cartItems(){ return Object.entries(loadCart()).map(([productId,quantity])=>({productId,quantity:Number(quantity),product:product(productId)})).filter((x)=>x.product&&x.quantity>0); }
  function minderCount(items){ return items.reduce((sum,item)=>sum+item.quantity*(item.productId==="trio"?3:1),0); }
  function showError(message){ const el=document.getElementById("checkout-error"); if(!el)return; el.textContent=message||""; el.hidden=!message; }
  function updatePay(){ const b=document.getElementById("pay-button"); if(b)b.disabled=!(shippingReady&&canConfirm&&actions); }
  function renderCart(){ const items=cartItems(); const list=document.getElementById("checkout-items"); const summary=document.getElementById("checkout-summary"); if(!items.length){ list.innerHTML='<p>Your cart is empty. <a class="checkout-link" href="shop.html">Return to the shop</a>.</p>'; summary.textContent=""; return false; } list.innerHTML=items.map((item)=>`<div class="checkout-item"><div><div class="checkout-item-name">${item.product.name}</div><div>${item.product.price} × ${item.quantity}</div></div><strong>${item.quantity}</strong></div>`).join(""); const count=minderCount(items); summary.textContent=`${items.reduce((n, item) => n + item.quantity, 0)} item(s) in this order.`; return true; }
  function signature(value){ const a=value?.address||{}; return [value?.name,a.line1,a.line2,a.city,a.state,a.postal_code,a.country].map((v)=>String(v||"").trim().toLowerCase()).join("|"); }
  function api(path){ return `${API_BASE}${path}`; }

  async function serverUpdate(shippingDetails){
    const status=document.getElementById("shipping-status");
    shippingReady=false; updatePay(); showError(""); status.textContent="Calculating USPS shipping…";
    const response=await fetch(api("/api/update-dynamic-shipping"),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({checkout_session_id:sessionId,shipping_details:shippingDetails})});
    const result=await response.json();
    if(!response.ok||result.type==="error") throw new Error(result.message||"We couldn't calculate shipping for this address.");
    shippingReady=true;
    status.textContent=`${result.shipping?.service||"USPS shipping"}: $${Number(result.shipping?.amount||0).toFixed(2)}`;
    updatePay();
    return {type:"object",value:{succeeded:true}};
  }

  async function init(){
    const loading=document.getElementById("checkout-loading");
    const form=document.getElementById("checkout-form");
    const payload=cartItems().map(({productId,quantity})=>({productId,quantity}));
    if(!payload.length){ loading.textContent="Add an item to your cart to check out."; return; }
    try {
      let welcome={};
      try {
        const entered=JSON.parse(sessionStorage.getItem("hoh-welcome-checkout")||"{}");
        if(entered.welcomeCode && entered.welcomeEmail) welcome={welcomeCode:entered.welcomeCode,welcomeEmail:entered.welcomeEmail};
      } catch(_) {}
      const response=await fetch(api("/api/create-dynamic-checkout"),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({items:payload,...welcome})});
      const data=await response.json();
      if(response.status===409 && /stock|inventory|availability|sold out/i.test(data.error||"")) { window.location.replace("cart.html?stock=changed"); return; }
      if(!response.ok||!data.clientSecret||!data.sessionId) throw new Error(data.error||"Unable to start checkout.");
      sessionId=data.sessionId;
      // The validated customer is bound to this Stripe session; show the discount before payment.
      if(welcome.welcomeCode) {
        // Only display amounts already calculated by Stripe; never alter the payable amount.
        const summary=document.getElementById("welcome-summary");
        if(summary) summary.hidden=false;
        const savings=data.welcomeSavings;
        const panel=document.getElementById("welcome-savings");
        const fields=["welcome-subtotal","welcome-discount","welcome-discounted-subtotal"].map(id=>document.getElementById(id));
        if(panel && fields.every(Boolean) && Number.isSafeInteger(savings?.subtotalCents) &&
          Number.isSafeInteger(savings?.discountCents) && savings.discountCents>0 && savings.discountCents<=savings.subtotalCents){
          const money=cents=>"$"+(cents/100).toFixed(2);
          fields[0].textContent=money(savings.subtotalCents);
          fields[1].textContent="−"+money(savings.discountCents);
          fields[2].textContent=money(savings.subtotalCents-savings.discountCents);
          panel.hidden=false;
          if(summary) summary.hidden=true;
        }
      }
      const stripe=Stripe(STRIPE_PUBLISHABLE_KEY);
      checkout=stripe.initCheckoutElementsSdk({clientSecret:data.clientSecret});
      const load=await checkout.loadActions();
      if(load.type!=="success") throw new Error(load.error?.message||"Unable to load checkout.");
      actions=load.actions;

      const contact=checkout.createContactDetailsElement(); contact.mount("#contact-details-element");
      const shippingAddress=checkout.createShippingAddressElement(); shippingAddress.mount("#shipping-address-element");
      const payment=checkout.createPaymentElement(); payment.mount("#payment-element");

      checkout.on("change",(session)=>{ canConfirm=Boolean(session.canConfirm); updatePay(); });
      shippingAddress.on("change",(event)=>{
        clearTimeout(timer);
        if(!event.complete){ shippingReady=false; document.getElementById("shipping-status").textContent="Shipping will calculate automatically after your address is complete."; updatePay(); return; }
        timer=setTimeout(async()=>{
          try {
            const valueResult=await shippingAddress.getValue();
            if(!valueResult.complete) return;
            const next=signature(valueResult.value);
            if(!next||next===lastSignature) return;
            lastSignature=next;
            await actions.runServerUpdate(()=>serverUpdate(valueResult.value));
          } catch(error){ shippingReady=false; document.getElementById("shipping-status").textContent="Shipping could not be calculated yet."; showError(error?.message||"Please check the address and try again."); updatePay(); }
        },450);
      });

      document.getElementById("pay-button").addEventListener("click",async()=>{
        const button=document.getElementById("pay-button"); button.disabled=true; button.textContent="Processing…"; showError("");
        let shippingUnmounted=false;
        try {
          if(!shippingReady) throw new Error("Please wait for shipping to finish calculating.");
          shippingAddress.unmount();
          shippingUnmounted=true;
          const result=await actions.confirm();
          if(result?.type==="error") throw new Error(result.error?.message||"Payment could not be completed.");
        }
        catch(error){
          if(shippingUnmounted){
            try { shippingAddress.mount("#shipping-address-element"); } catch(_) {}
          }
          showError(error?.message||"Payment could not be completed. Please try again.");
          button.textContent="Pay securely";
          updatePay();
        }
      });

      loading.hidden=true; form.hidden=false; canConfirm=Boolean(actions.getSession().canConfirm); updatePay();
    } catch(error){ console.error(error); loading.textContent=error?.message||"Unable to load secure checkout."; }
  }

  document.addEventListener("DOMContentLoaded",()=>{ if(renderCart()) init(); });
})();
