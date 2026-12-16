'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createAttempt,validState,exchangeCode,refreshToken,SCOPES}=require('../lib/etsy-oauth');
test('OAuth URL uses unique state and verified PKCE challenge',()=>{
 const a=createAttempt('mock-client','https://example.com/api/etsy-callback');
 const b=createAttempt('mock-client','https://example.com/api/etsy-callback');
 const params=new URL(a.url).searchParams;
 assert.notEqual(a.state,b.state);assert.notEqual(a.verifier,b.verifier);
 assert.equal(params.get('code_challenge'),createHash('sha256').update(a.verifier).digest('base64url'));
 assert.equal(params.get('code_challenge_method'),'S256');assert.equal(params.get('scope'),SCOPES.join(' '));assert.ok(!a.url.includes(a.verifier));
 assert.equal(validState(a.state,b.state),false);assert.equal(validState(a.state,a.state),true);
});
test('rejects incorrect or expired state before exchange',async()=>{
 const a=createAttempt('mock-client','https://example.com/api/etsy-callback');
 const fail=()=>{throw new Error('unexpected network call')};
 await assert.rejects(exchangeCode({clientId:'mock-client',code:'code',state:'bad',attempt:a},fail),/Invalid or expired/);
 await assert.rejects(exchangeCode({clientId:'mock-client',code:'code',state:a.state,attempt:{...a,expiresAt:0}},fail),/Invalid or expired/);
});
test('exchange and refresh use server-side POST and preserve token rotation',async()=>{
 const a=createAttempt('mock-client','https://example.com/api/etsy-callback');
 const result={ok:true,json:async()=>({access_token:'test_access',refresh_token:'new_refresh',expires_in:3600})};
 const t=await exchangeCode({clientId:'mock-client',code:'code',state:a.state,attempt:a},async(url,o)=>{
  assert.equal(url,'https://api.etsy.com/v3/public/oauth/token');assert.equal(o.method,'POST');const p=new URLSearchParams(o.body);
  assert.equal(p.get('code_verifier'),a.verifier);assert.equal(p.get('grant_type'),'authorization_code');return result;
 });
 assert.equal(t.refreshToken,'new_refresh');
 const r=await refreshToken('mock-client',t.refreshToken,async(_,o)=>{const p=new URLSearchParams(o.body);assert.equal(p.get('grant_type'),'refresh_token');assert.equal(p.get('refresh_token'),t.refreshToken);return result});
 assert.equal(r.accessToken,'test_access');
});
