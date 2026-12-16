'use strict';
const {randomBytes, createHash, timingSafeEqual} = require('node:crypto');
const AUTH = 'https://www.etsy.com/oauth/connect';
const TOKEN = 'https://api.etsy.com/v3/public/oauth/token';
// Least privilege for order ingestion and listing quantity updates.
const SCOPES = Object.freeze(['listings_r', 'listings_w', 'transactions_r']);
function createAttempt(clientId, redirectUri) {
  if (!clientId || !/^https:\/\//.test(redirectUri)) throw new Error('Etsy OAuth configuration missing');
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const query = new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:redirectUri,scope:SCOPES.join(' '),state,code_challenge:challenge,code_challenge_method:'S256'});
  return {url:AUTH+'?'+query.toString(), state, verifier, redirectUri, expiresAt:Date.now()+600000};
}
function validState(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  const a=Buffer.from(expected), b=Buffer.from(received);
  return a.length > 0 && a.length===b.length && timingSafeEqual(a,b);
}
async function tokenRequest(params, fetcher=fetch) {
  const response = await fetcher(TOKEN,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params).toString(),signal:AbortSignal.timeout(10000)});
  if(!response.ok) {console.warn('Etsy token endpoint HTTP status',response.status);throw new Error('Etsy authorization token exchange failed');}
  const data=await response.json();
  if(typeof data.access_token!=='string'||typeof data.refresh_token!=='string'||!Number.isFinite(data.expires_in)||data.expires_in<=0)throw new Error('Invalid Etsy token response');
  return {accessToken:data.access_token,refreshToken:data.refresh_token,expiresAt:Date.now()+data.expires_in*1000};
}
// A caller MUST consume the state atomically in a server-side store before exchange.
async function exchangeCode({clientId,code,state,attempt},fetcher) {
  if(!attempt||attempt.expiresAt<=Date.now()||!validState(attempt.state,state)||typeof code!=='string'||!code)throw new Error('Invalid or expired Etsy authorization attempt');
  return tokenRequest({grant_type:'authorization_code',client_id:clientId,redirect_uri:attempt.redirectUri,code,code_verifier:attempt.verifier},fetcher);
}
async function refreshToken(clientId, refreshToken, fetcher) {
  if(!clientId||!refreshToken) throw new Error('Missing Etsy refresh credentials');
  return tokenRequest({grant_type:'refresh_token',client_id:clientId,refresh_token:refreshToken},fetcher);
}
module.exports={createAttempt,validState,exchangeCode,refreshToken,SCOPES};
