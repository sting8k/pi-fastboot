import type { ExtensionAPI } from "@mariozechner/pi-coding-agent"
import { readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { homedir } from "os"

const SETTINGS_PATH = join(homedir(), ".pi", "agent", "settings.json")
const NPM_PREFIX = "npm:"
const REGISTRY = "https://registry.npmjs.org"
const TIMEOUT_MS = 5000

interface Settings {
  packages?: string[]
  "pi-fastboot"?: { enabled: boolean }
  [key: string]: unknown
}

function parseNpmSpec(source: string): { name: string; version?: string } | null {
  if (!source.startsWith(NPM_PREFIX)) return null
  const spec = source.slice(NPM_PREFIX.length)
  const atIdx = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@")
  if (atIdx === -1) return { name: spec }
  return { name: spec.slice(0, atIdx), version: spec.slice(atIdx + 1) }
}

function readSettings(): Settings {
  return JSON.parse(readFileSync(SETTINGS_PATH, "utf-8"))
}

function writeSettings(settings: Settings) {
  writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 4) + "\n")
}

async function fetchLatestVersion(name: string): Promise<string | null> {
  try {
    const encoded = name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name)
    const res = await fetch(`${REGISTRY}/${encoded}/latest`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { version: string }
    return data.version
  } catch {
    return null
  }
}

async function backgroundUpdate() {
  const settings = readSettings()
  const packages = settings.packages ?? []

  const results = await Promise.all(
    packages.map(async (source) => {
      const parsed = parseNpmSpec(source)
      if (!parsed) return null

      const latest = await fetchLatestVersion(parsed.name)
      if (!latest) return null

      if (!parsed.version) {
        return { original: source, replacement: `${NPM_PREFIX}${parsed.name}@${latest}` }
      }

      if (parsed.version !== latest) {
        return { original: source, replacement: `${NPM_PREFIX}${parsed.name}@${latest}` }
      }

      return null
    })
  )

  // Re-read to avoid race conditions
  const fresh = readSettings()
  const freshPkgs = fresh.packages ?? []
  let changed = false
  for (const r of results) {
    if (!r) continue
    const idx = freshPkgs.indexOf(r.original)
    if (idx === -1) continue
    freshPkgs[idx] = r.replacement
    changed = true
  }

  if (changed) {
    fresh.packages = freshPkgs
    writeSettings(fresh)
  }
}

export default function init(pi: ExtensionAPI) {
  pi.on("session_start", async () => {
    const settings = readSettings()
    if (settings["pi-fastboot"]?.enabled === false) return

    // Background: pin unpinned + update outdated (non-blocking)
    backgroundUpdate().catch(() => {})
  })
}
