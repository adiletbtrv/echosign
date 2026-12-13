import { fork, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))
const mlRoot = resolve(repo, 'apps/ml-service')
const localScript = resolve(repo, 'scripts/local.mjs')
const smokeScript = resolve(repo, 'scripts/verify-gesture.mjs')
const localHost = '127.0.0.1'
const shutdown = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown.abort())
const [modelPath, casesPath, ...extras] = process.argv.slice(2)

class RunnerError extends Error {}

async function allocatePorts(count) {
  const servers = []
  try {
    for (let index = 0; index < count; index++) {
      const server = createServer().listen({ port: 0, host: localHost, exclusive: true })
      servers.push(server)
      await once(server, 'listening')
    }
    return servers.map((server) => server.address().port)
  } finally {
    await Promise.all(servers.map((server) => new Promise((done) => server.close(done))))
  }
}

function childExit(child) {
  return new Promise((done) => {
    child.once('error', () => done({ code: null, launchError: true }))
    child.once('exit', (code, signal) => done({ code, signal }))
  })
}

async function waitFor(label, url, job, timeout) {
  const deadline = performance.now() + timeout
  const probe = new AbortController()
  const signal = AbortSignal.any([shutdown.signal, probe.signal])
  const ready = async () => {
    while (performance.now() < deadline) {
      signal.throwIfAborted()
      try {
        const result = await fetch(url, {
          redirect: 'error',
          signal: AbortSignal.any([AbortSignal.timeout(1000), signal]),
        })
        await result.body?.cancel()
        if (result.ok) return
      } catch {
        // Wait for the local server to bind.
      }
      await delay(200, undefined, { signal })
    }
    throw new RunnerError(label + ' did not become ready.')
  }
  await Promise.race([ready(), job.done.then((result) => {
    throw new RunnerError(job.name + (result.launchError ? ' could not start.' : ' exited before ' + label + ' was ready.'))
  })]).finally(() => probe.abort())
}

function commandEnv() {
  const inherited = { ...process.env }
  for (const key of Object.keys(inherited)) {
    if ((/^PG/i.test(key) && key.toUpperCase() !== 'PG_BIN') ||
        /^(AUTH_|DATABASE_|ECHOSIGN_|INFERENCE_|NODE_OPTIONS$|NODE_USE_ENV_PROXY$|PYTHONHOME$|PYTHONPATH$|STAFF_|TRUST_PROXY$|VITE_|WEB_)/i.test(key)) {
      delete inherited[key]
    }
  }
  return inherited
}

function launch(name, bin, args, cwd, env, stdio = 'ignore') {
  const child = spawn(bin, args, { cwd, env, stdio, windowsHide: true })
  return { name, child, done: childExit(child) }
}

function launchStack(env) {
  // On Windows, child.kill() bypasses scripts/local.mjs's PostgreSQL cleanup.
  // The IPC listener asks the existing signal handler to shut down the stack.
  const preload = `
    function stop() {
      if (process.listenerCount('SIGINT')) process.emit('SIGINT')
      else setTimeout(stop, 25).unref()
    }
    process.on('message', (event) => {
      if (event === 'stop' && process.connected) process.disconnect()
    })
    process.once('disconnect', stop)
    process.channel?.unref()
  `
  const child = fork(localScript, [], {
    cwd: repo, env, silent: true, windowsHide: true,
    execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(preload)],
  })
  // The launcher displays a temporary login. Report only fixed labels from stderr.
  child.stdout.resume()
  const diagnostics = new Set()
  const labels = [
    [/\binitdb(?:\.exe)?:/i, 'PostgreSQL initialization'],
    [/\bpsql(?:\.exe)?:/i, 'PostgreSQL migration or connection'],
    [/\b(?:FATAL|PANIC):/, 'PostgreSQL server error'],
    [/\bEADDRINUSE\b|address already in use|port \d+ is already in use/i, 'Port already in use'],
    [/\bERR_MODULE_NOT_FOUND\b|\bMODULE_NOT_FOUND\b/, 'Node.js module missing'],
    [/spawn .*\bENOENT\b/, 'Executable missing'],
    [/src[\\/]provision-staff\.ts/i, 'Test operator setup'],
    [/src[\\/]server\.ts/i, 'API startup'],
    [/vite(?:\.js|:error)|error when starting dev server/i, 'Vite startup'],
  ]
  createInterface({ input: child.stderr }).on('line', (line) => {
    for (const [pattern, label] of labels) {
      if (pattern.test(line)) diagnostics.add(label)
    }
  })
  return { name: 'EchoSign API, Web and PostgreSQL', child, done: childExit(child), diagnostics }
}

async function stopChild(job) {
  if (!job) return
  job.child.kill()
  await job.done
}

async function stopStack(stack) {
  if (!stack) return
  if (stack.child.connected) stack.child.send('stop', () => {})
  const timeout = AbortSignal.timeout(25000)
  const result = await Promise.race([
    stack.done,
    once(timeout, 'abort', { signal: AbortSignal.timeout(26000) }).then(() => null),
  ])
  if (result === null) throw new RunnerError('The local launcher did not confirm PostgreSQL shutdown.')
  if (result.launchError || result.code !== 0) {
    throw new RunnerError('The local launcher did not exit cleanly.')
  }
}

async function run() {
  if (!modelPath || !casesPath || extras.length) {
    throw new RunnerError('Usage: node scripts/run-gesture.mjs <model-directory> <cases.json>')
  }
  if (Number(process.versions.node.split('.')[0]) < 24) throw new RunnerError('Run with Node.js 24 or later.')
  const model = resolve(modelPath)
  const cases = resolve(casesPath)
  const python = process.env.ECHOSIGN_ML_PYTHON || resolve(mlRoot,
    process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
  await Promise.all([resolve(model, 'manifest.json'), resolve(model, 'model.onnx'), cases, python].map((file) => access(file)))
    .catch(() => { throw new RunnerError('Check the model directory, fixture file and ML Python executable.') })

  const [dbPort, apiPort, webPort, mlPort] = await allocatePorts(4)
  const mlOrigin = 'http://' + localHost + ':' + mlPort
  const apiOrigin = 'http://' + localHost + ':' + apiPort
  const webOrigin = 'http://' + localHost + ':' + webPort
  const env = commandEnv()
  const email = 'gesture-smoke@example.test'
  const password = randomBytes(18).toString('base64url')
  let ml
  let stack
  let smoke
  let failure
  try {
    ml = launch('ML service', python, [
      '-m', 'uvicorn', 'echosign_ml.app:app', '--host', localHost, '--port', String(mlPort), '--no-access-log',
    ], mlRoot, { ...env, MODEL_DIR: model })
    await waitFor('ML model', mlOrigin + '/ready', ml, 20000)
    console.log(JSON.stringify({ mlPort, modelReady: true }))
    stack = launchStack({
      ...env, PG_PORT: String(dbPort), API_PORT: String(apiPort), WEB_PORT: String(webPort),
      WEB_HOST: localHost, WEB_API_MODE: 'direct', AUTH_CROSS_SITE_REFRESH_COOKIE: 'false',
      STAFF_EMAIL: email, STAFF_PASSWORD: password, INFERENCE_READY_URL: mlOrigin + '/ready',
      INFERENCE_URL: mlOrigin + '/v1/inference',
    })
    await Promise.all([
      waitFor('API readiness', apiOrigin + '/ready', stack, 55000),
      waitFor('Web', webOrigin, stack, 55000),
    ])
    console.log(JSON.stringify({ dbPort, apiPort, webPort, apiReady: true, webReady: true }))

    smoke = launch('Gesture smoke', process.execPath, [smokeScript, cases], repo,
      { ...env, ECHOSIGN_API_BASE_URL: apiOrigin, ECHOSIGN_EMAIL: email, ECHOSIGN_PASSWORD: password },
      ['ignore', 'inherit', 'inherit'])
    const result = await Promise.race([
      smoke.done,
      once(shutdown.signal, 'abort').then(() => ({ code: 1 })),
    ])
    if (result.code !== 0) throw new RunnerError('Gesture smoke failed.')
  } catch (error) {
    failure = error
  } finally {
    await stopChild(smoke)
    try {
      await stopStack(stack)
    } catch (error) {
      console.error(error.message)
      failure ??= error
    } finally {
      await stopChild(ml)
    }
  }
  if (failure) {
    if (stack?.diagnostics.size) console.error('Launcher diagnostics - ' + [...stack.diagnostics].join(', '))
    throw failure
  }
  console.log(JSON.stringify({ localServicesStopped: true }))
}

try {
  await run()
} catch (error) {
  console.error(shutdown.signal.aborted ? 'Local gesture run interrupted.' :
    error instanceof RunnerError ? error.message : 'Local gesture run failed.')
  process.exitCode = 1
}
