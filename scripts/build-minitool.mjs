import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { zipSync } from 'fflate'
import { readLicenseNotices } from './license-notice.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const output = join(project, '.local', 'minitool')
const outdir = join(output, 'build')
const foley = await readFile(join(project, 'src/audio/assets/material-foley.mp3'))
if (foley.byteLength > 100 * 1024) throw new Error('The embedded foley bank must be at most 100 KiB.')

const bundle = await build({
  absWorkingDir: project,
  entryPoints: { app: 'src/main.ts' },
  outdir,
  assetNames: 'art/[name]',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome61', 'es2017'],
  minify: true,
  legalComments: 'inline',
  banner: { js: `/*!\n${readLicenseNotices()}*/` },
  loader: { '.webp': 'file', '.mp3': 'empty' },
  define: {
    __MINITOOL__: 'true',
    __MINITOOL_FOLEY__: JSON.stringify(foley.toString('base64')),
    'import.meta.env.DEV': 'false',
  },
  write: false,
})

const allowed = new Set(['index.html', 'app.css', 'app.js', 'art/duck.webp', 'art/jelly.webp', 'art/metal.webp', 'art/silicone.webp'])
const files = { 'index.html': await readFile(join(project, 'minitool/index.html')) }
for (const file of bundle.outputFiles) {
  const name = relative(outdir, file.path).split(sep).join('/')
  if (!allowed.has(name)) throw new Error(`Unexpected build output: ${name}`)
  files[name] = file.contents
}
for (const name of allowed) {
  if (!files[name]) throw new Error(`Missing build output: ${name}`)
}

const archive = zipSync(files, { level: 9 })
if (archive.byteLength > 10 * 1024 * 1024) throw new Error('The mini-tool ZIP exceeds the 10 MiB limit.')

for (const [name, content] of Object.entries(files)) {
  const path = join(outdir, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}
const zipPath = join(output, 'elastic-lab-xiaohongshu.zip')
await writeFile(zipPath, archive)
console.log(`${zipPath} (${(archive.byteLength / 1024).toFixed(1)} KiB, ${allowed.size} files)`)
