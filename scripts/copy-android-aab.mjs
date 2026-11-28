import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const androidAabCandidates = (root) => [
  path.join(
    root,
    'src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab',
  ),
  path.join(root, 'src-tauri/gen/android/app/build/outputs/bundle/release/app-release.aab'),
]

export const verifyAndroidAab = (source, run = execFileSync) => {
  // jarsigner can exit 0 on an *unsigned* archive; require its positive result.
  let verification
  try {
    verification = run('jarsigner', ['-verify', source], { encoding: 'utf8' })
  } catch {
    throw new Error('Release AAB signature verification failed (jarsigner required).')
  }
  if (!/\bjar verified\./i.test(verification)) {
    throw new Error('Release AAB is unsigned or unverifiable; refusing to publish it.')
  }
}

export const copyAndroidAab = (root, verify = verifyAndroidAab) => {
  const candidates = androidAabCandidates(root)
  const source = candidates.find((candidate) => fs.existsSync(candidate))
  if (!source) throw new Error(`Could not find the release AAB; checked:\n${candidates.join('\n')}`)

  verify(source)

  const destination = path.join(root, 'dist/constellation-android-release-arm64-v8a.aab')
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.copyFileSync(source, destination)
  const hash = createHash('sha256').update(fs.readFileSync(destination)).digest('hex')
  fs.writeFileSync(`${destination}.sha256`, `${hash}  ${path.basename(destination)}\n`)
  return destination
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(`Copied Android AAB to ${copyAndroidAab(process.cwd())}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
