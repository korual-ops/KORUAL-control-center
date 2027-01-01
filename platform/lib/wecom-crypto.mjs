/* WeCom smart-robot callback crypto (JSON protocol).
 *
 * The official docs use the classic WeCom AES-256-CBC message format with an
 * empty receiveid for enterprise smart robots. We keep it in one small module
 * so the webhook handler can stay about delivery and queueing.
 */
import crypto from 'node:crypto';

export function decodeAesKey(encodingAesKey) {
  if (typeof encodingAesKey !== 'string' || encodingAesKey.length !== 43) return null;
  const key = Buffer.from(encodingAesKey + '=', 'base64');
  return key.length === 32 ? key : null;
}

export function computeSignature(token, timestamp, nonce, encrypt) {
  const parts = [token, timestamp, nonce, encrypt].map((v) => String(v ?? '')).sort();
  return crypto.createHash('sha1').update(parts.join('')).digest('hex');
}

export function verifySignature(params) {
  const expected = computeSignature(params.token, params.timestamp, params.nonce, params.encrypt);
  const provided = String(params.msgSignature || '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(provided)) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(provided, 'utf8'));
}

function stripPadding(buf) {
  if (!buf.length) throw new Error('EMPTY_PLAINTEXT');
  const pad = buf[buf.length - 1];
  if (pad < 1 || pad > 32 || pad > buf.length) throw new Error('BAD_PADDING');
  for (let i = buf.length - pad; i < buf.length; i += 1) {
    if (buf[i] !== pad) throw new Error('BAD_PADDING');
  }
  return buf.subarray(0, buf.length - pad);
}

export function decryptWeCom({ encrypt, aesKey, receiveId = '' }) {
  if (!aesKey) throw new Error('AES_KEY_MISSING');
  let cipherText;
  try {
    cipherText = Buffer.from(String(encrypt || ''), 'base64');
  } catch (error) {
    throw new Error('BAD_BASE64');
  }
  if (!cipherText.length || cipherText.length % 16 !== 0) throw new Error('BAD_CIPHERTEXT');
  let decrypted;
  try {
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, aesKey.subarray(0, 16));
    decipher.setAutoPadding(false);
    decrypted = Buffer.concat([decipher.update(cipherText), decipher.final()]);
  } catch (error) {
    throw new Error('DECRYPT_FAILED');
  }
  const plain = stripPadding(decrypted);
  if (plain.length < 20) throw new Error('BAD_PAYLOAD');
  const msgLength = plain.readUInt32BE(16);
  if (msgLength > plain.length - 20) throw new Error('BAD_LENGTH');
  const message = plain.subarray(20, 20 + msgLength).toString('utf8');
  const actualReceiveId = plain.subarray(20 + msgLength).toString('utf8');
  if (actualReceiveId !== String(receiveId || '')) throw new Error('RECEIVE_ID_MISMATCH');
  return message;
}

export function encryptWeCom({ plaintext, aesKey, receiveId = '', random }) {
  if (!aesKey) throw new Error('AES_KEY_MISSING');
  const message = Buffer.from(String(plaintext ?? ''), 'utf8');
  const prefix = Buffer.alloc(16);
  if (Buffer.isBuffer(random) && random.length === 16) random.copy(prefix);
  else if (Buffer.isBuffer(random)) throw new Error('BAD_RANDOM');
  else crypto.randomFillSync(prefix);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(message.length, 0);
  const raw = Buffer.concat([prefix, length, message, Buffer.from(String(receiveId || ''), 'utf8')]);
  const pad = 32 - (raw.length % 32);
  const padded = Buffer.concat([raw, Buffer.alloc(pad, pad)]);
  const cipher = crypto.createCipheriv('aes-256-cbc', aesKey, aesKey.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
}
