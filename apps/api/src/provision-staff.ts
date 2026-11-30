import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { z } from 'zod'
import { loginBody } from './contract.ts'
import { hashPassword } from './credentials.ts'

const config = z.object({
  DATABASE_URL: z.string().min(1),
  STAFF_TENANT_ID: z.guid(),
  STAFF_EMAIL: loginBody.shape.email,
  STAFF_PASSWORD: loginBody.shape.password,
  STAFF_ROLE: z.enum(['operator', 'reviewer']).default('operator'),
}).safeParse(process.env)

if (!config.success) throw new Error('Set valid staff provisioning variables and DATABASE_URL.')

const env = config.data
const pool = new Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 2_000 })
try {
  await pool.query(
    'INSERT INTO echosign.staff (id, tenant_id, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
    [randomUUID(), env.STAFF_TENANT_ID, env.STAFF_EMAIL, await hashPassword(env.STAFF_PASSWORD), env.STAFF_ROLE],
  )
  process.stdout.write('Staff account created.\n')
} catch {
  process.stderr.write('Staff account could not be created. Check database access and email uniqueness.\n')
  process.exitCode = 1
} finally {
  await pool.end()
}
