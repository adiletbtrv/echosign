import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export const token = (bytes = 32) => randomBytes(bytes).toString('base64url')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const dummySalt = randomBytes(16)
const dummyKey = randomBytes(64)

function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key))
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derivePassword(password, salt)
  return salt.toString('hex') + ':' + key.toString('hex')
}

export async function verifyPassword(password: string, hash?: string): Promise<boolean> {
  const match = /^([\da-f]{32}):([\da-f]{128})$/.exec(hash ?? '')
  const salt = match ? Buffer.from(match[1]!, 'hex') : dummySalt
  const expected = match ? Buffer.from(match[2]!, 'hex') : dummyKey
  const actual = await derivePassword(password, salt)
  return timingSafeEqual(actual, expected) && match !== null
}
