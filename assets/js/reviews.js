/* Public five-star customer review excerpts. No cart or inventory changes. */
(() => {
  "use strict";
  const reviews = [
    { name:"Erin", quote:"High quality and super strong magnet.", date:"Sep 8, 2026" },
    { name:"Jane", quote:"Great quality and service!", date:"Sep 8, 2026" },
    { name:"Vickie", quote:"Excellent product", date:"Aug 31, 2026" },
    { name:"forest", quote:"Absolutely adorable!", date:"Aug 28, 2026" },
    { name:"julie", quote:"High quality!", date:"Aug 28, 2026" },
    { name:"Corie", quote:"gold details!", date:"Aug 27, 2026" },
    { name:"Meredith", quote:"Shipped in a day.", date:"Aug 27, 2026" },
    { name:"Etsy buyer", quote:"So happy", date:"Aug 27, 2026" }
  ];
  const el = (tag, cls, value) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (value !== undefined) node.textContent = value;
    return node;
  };
  const link = (label, url) => {
    const node = el("a", "hoh-review-link", label);
    node.href = url;
    return node;
  };
  function reviewCard(review, compact=false) {
    const card = el(compact ? "aside" : "article", compact ? "hoh-product-review" : "hoh-review-card");
    const stars=el("p", "hoh-review-stars", "★★★★★");
    stars.setAttribute("aria-label","5 out of 5 stars");
    card.append(stars, el("p","hoh-review-quote", "“" + review.quote + "”"),
      el("p","hoh-review-author", review.name),
      el("p","hoh-review-meta", compact ? "Palm Bunny collection • Etsy" : "Palm Bunny collection • Etsy • " + review.date));
    if(compact) card.append(link("Read more reviews", "reviews.html"));
    return card;
  }
  function render(){
    document.querySelectorAll("[data-hoh-reviews]").forEach(section => {
      const isFull=section.dataset.hohReviews==="all";
      const grid=section.querySelector(".hoh-reviews-grid");
      if(!grid || grid.children.length) return;
      (isFull ? reviews : [reviews[0], reviews[1], reviews[6]]).forEach(review=>grid.append(reviewCard(review)));
    });
    const previews={"Palm Bunny Pink":reviews[0], "Palm Bunny Green":reviews[6], "Palm Bunny Blue":reviews[1]};
    document.querySelectorAll("[data-product-grid] .product-card").forEach(card=>{
      const title=card.querySelector("h3")?.textContent.trim();
      if(Object.prototype.hasOwnProperty.call(previews,title) && !card.querySelector(".hoh-product-review")) card.append(reviewCard(previews[title],true));
    });
  }
  if(document.readyState==="loading") document.addEventListener("DOMContentLoaded",render);
  else render();
})();
