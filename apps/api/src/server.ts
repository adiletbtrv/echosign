import { app } from './runtime.ts'

const { HOST, PORT } = process.env

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void app.close() })
}

try {
  const address = await app.listen({ host: HOST ?? '127.0.0.1', port: Number(PORT ?? 3000) })
  process.stdout.write(`EchoSign API listening at ${address}\n`)
} catch {
  process.stderr.write('EchoSign API could not start.\n')
  await app.close()
  process.exitCode = 1
}
