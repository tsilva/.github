import {createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';

export const b64 = b => Buffer.from(b).toString('base64url');
export const digest = b => createHash('sha256').update(b).digest('hex');
export const context = env => ['parity-v1', env.GITHUB_REPOSITORY_ID, env.GITHUB_RUN_ID,
  env.GITHUB_RUN_ATTEMPT, env.GITHUB_SHA].join('/');
export const pair = () => generateKeyPairSync('x25519');
export const encode = key => key.export({format:'jwk'}).x;
function derive(privateKey, pub, ctx) {
  assert.match(pub, /^[A-Za-z0-9_-]{43}$/);
  const publicKey = createPublicKey({key: {kty:'OKP', crv:'X25519', x:pub},format:'jwk'});
  const secret = diffieHellman({privateKey, publicKey});
  return hkdfSync('sha256', secret, Buffer.from(ctx), 'parity-envelope/v1', 32);
}
export function seal(recipient, ctx, urls, now = Date.now()) {
  const {privateKey, publicKey} = pair();
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(privateKey,recipient,ctx), nonce);
  cipher.setAAD(Buffer.from(ctx));
  const body = Buffer.concat([cipher.update(JSON.stringify({urls,now})), cipher.final()]);
  return [encode(publicKey),b64(nonce),b64(body),b64(cipher.getAuthTag())].join('.');
}
export function opener(privateKey, ctx) {
  let used = false;
  return (envelope, now = Date.now()) => {
    assert(!used);
    used = true;
    const [pub, iv, text, tag, ...extra] = envelope.split('.');
    assert(!extra.length && Buffer.from(tag,'base64url').length === 16);
    const cipher = createDecipheriv('aes-256-gcm',derive(privateKey,pub,ctx),Buffer.from(iv,'base64url'));
    cipher.setAAD(Buffer.from(ctx));
    cipher.setAuthTag(Buffer.from(tag,'base64url'));
    const obj = JSON.parse(Buffer.concat([cipher.update(Buffer.from(text,'base64url')),cipher.final()]));
    assert(Number.isSafeInteger(obj.now) && obj.now <= now + 5000 && now - obj.now < 90000);
    return obj.urls;
  };
}
