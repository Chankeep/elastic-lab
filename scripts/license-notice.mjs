import { readFileSync } from 'node:fs'

export function readLicenseNotices() {
  const project = readFileSync(new URL('../LICENSE', import.meta.url), 'utf8').trim()
  const three = readFileSync(new URL('../licenses/three-MIT.txt', import.meta.url), 'utf8').trim()

  return `ELASTIC LAB\n${project}\n\nThree.js\n${three}\n`
}
