'use strict';
// Verified exact Stripe payment IDs from the existing Shipping Queue, 2026-12-26.
// Store only one-way IDs and status; no customer addresses or tracking numbers.
const known=Object.freeze({
  "1cf37131a05c8596395e16dac1de374df0fd142e76e7bc334b98e970ab8265c6": "shipped",
  "bb05b903d50b0cc56487c3106f16854a96c58241e8f9d7ab00714741b5452f71": "shipped",
  "23dde2d0cd020efc2989125b99700e3d6db174e2b1b0c21286bcde60e6a2fd3e": "shipped",
  "c81c39bb4cae288e1c54be146db608646d6ed2927cf160e68a4d1983ab4cc10b": "shipped",
  "841110ac5e05f2ed05dd79ef5dcb331855726d0058576ce76b4f023dfee42dcb": "ready"
});
module.exports={known};
