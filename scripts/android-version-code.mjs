import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

// Reserve 100 codes per prerelease phase: alpha < RC < stable for each SemVer.
// 0.1.5-rc.4 -> 105504; 0.1.5 -> 105900; 0.1.6-alpha.1 -> 106101.
export const androidVersionCode = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|rc)\.(\d+))?$/.exec(version)
  if (!match) throw new Error(`Unsupported Android release version: ${version}`)
  const [, majorText, minorText, patchText, phase, revisionText] = match
  const [major, minor, patch] = [majorText, minorText, patchText].map(Number)
  const revision = revisionText ? Number(revisionText) : 0
  if (
    ![major, minor, patch, revision].every(Number.isSafeInteger) ||
    minor > 99 ||
    patch > 99 ||
    revision > 99 ||
    (phase && revision < 1)
  ) {
    throw new Error(`Android versionCode range exceeded for ${version}`)
  }
  const phaseCode = phase === 'alpha' ? 100 : phase === 'rc' ? 500 : 900
  const code = major * 10_000_000 + minor * 100_000 + patch * 1_000 + phaseCode + revision
  if (code < 1 || code > 2_100_000_000) {
    throw new Error(`Android versionCode is outside Google Play range: ${code}`)
  }
  return code
}

export const androidTauriConfig = (version) => ({
  bundle: { android: { versionCode: androidVersionCode(version) } },
})

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const version = process.argv[2] ?? JSON.parse(fs.readFileSync('package.json', 'utf8')).version
    process.stdout.write(JSON.stringify(androidTauriConfig(version)))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
