import crypto from 'node:crypto';
console.log('WA_ENC_KEY=' + crypto.randomBytes(32).toString('hex'));
console.log('JWT_SECRET=' + crypto.randomBytes(48).toString('hex'));
