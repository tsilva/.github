import {createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync,
        hkdfSync, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';

const [recipient, data] = JSON.parse(readFileSync(0, 'utf8'));
const {privateKey, publicKey} = generateKeyPairSync('x25519');
const peer = createPublicKey({key: {kty:'OKP', crv:'X25519', x:recipient.key}, format:'jwk'});
const secret = diffieHellman({privateKey, publicKey:peer});
const aad = Buffer.from(recipient.context);
const key = hkdfSync('sha256', secret, aad, 'host-delivery/v1', 32);
const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', key, iv);
cipher.setAAD(aad);
const payload = JSON.stringify({challenge:recipient.challenge, expires:recipient.expires, data});
const body = Buffer.concat([cipher.update(payload), cipher.final()]);
const encode = b => b.toString('base64url');
process.stdout.write([publicKey.export({format:'jwk'}).x, encode(iv), encode(body),
                      encode(cipher.getAuthTag())].join('.'));
