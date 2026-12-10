// Processus de test du verrou : prend le verrou, note son entrée et sa sortie, puis quitte SANS le libérer,
// pour que le suivant doive reprendre un verrou mort. Lancé par cli.spec.ts.
import { appendFileSync } from 'node:fs'

import { acquireLock } from '../cli/config'

const [configFile = '', log = ''] = process.argv.slice(2)
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

const deadline = Date.now() + 30_000
while (Date.now() < deadline) {
  if ('release' in acquireLock(configFile)) {
    appendFileSync(log, `start ${process.pid}\n`)
    sleep(30)
    appendFileSync(log, `end ${process.pid}\n`)
    process.exit(0)
  }
  sleep(5)
}
process.exit(1)
