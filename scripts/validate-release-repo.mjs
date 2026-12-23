import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_MAP = 'plugin/memex/main.js.map'
const REQUIRED_ROOT_FILES = [
    'README.md',
    'LICENSE',
    'manifest.json',
    'versions.json',
    'styles.css',
    '.env.example',
    'plugin/memex/main.js',
    SOURCE_MAP,
    'plugin/memex/manifest.json',
    'plugin/memex/styles.css',
    'source-snapshot/client/touchpoints/obsidian/main.tsx',
]

const FORMATTER_PATHS = [
    'client/src/features/obsidian/result-card-format.ts',
    'client/src/features/obsidian/utils/result-card-format.ts',
]

const REQUIRED_PUBLIC_ENVS = [
    'VITE_OBSIDIAN_SIDEBAR_BASE_URL',
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_ANON_KEY',
    'VITE_FUNCTIONS_URL',
]

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

async function assertFileExists(relativePath) {
    await access(path.join(repoRoot, relativePath))
}

function assertSemver(version) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
        throw new Error(`manifest.json version must be x.y.z, received ${version}`)
    }
}

async function assertFormatterSnapshot() {
    const text = await readFile(path.join(repoRoot, SOURCE_MAP), 'utf8')
    let map
    try {
        map = JSON.parse(text)
    } catch (cause) {
        throw new Error(`${SOURCE_MAP} must contain valid JSON.`, { cause })
    }

    if (
        map?.version !== 3 ||
        !Array.isArray(map.sources) ||
        !map.sources.every((source) => typeof source === 'string')
    ) {
        throw new Error(`${SOURCE_MAP} must be a version 3 source map with source paths.`)
    }

    const formatters = map.sources.filter((source) =>
        path.posix.basename(source) === 'result-card-format.ts',
    )
    if (formatters.length !== 1) {
        throw new Error(`${SOURCE_MAP} must list exactly one result-card-format.ts source.`)
    }

    const formatterPath = FORMATTER_PATHS.find((suffix) =>
        `/${formatters[0]}`.endsWith(`/${suffix}`),
    )
    if (!formatterPath) {
        throw new Error(`${SOURCE_MAP} lists an unknown result-card-format.ts path.`)
    }
    await assertFileExists(`source-snapshot/${formatterPath}`)
}

async function validate() {
    for (const relativePath of REQUIRED_ROOT_FILES) {
        await assertFileExists(relativePath)
    }

    await assertFormatterSnapshot()

    const manifest = JSON.parse(
        await readFile(path.join(repoRoot, 'manifest.json'), 'utf8'),
    )
    const pluginManifest = JSON.parse(
        await readFile(path.join(repoRoot, 'plugin', 'memex', 'manifest.json'), 'utf8'),
    )
    const versions = JSON.parse(
        await readFile(path.join(repoRoot, 'versions.json'), 'utf8'),
    )
    const rootStyles = await readFile(path.join(repoRoot, 'styles.css'), 'utf8')
    const pluginStyles = await readFile(
        path.join(repoRoot, 'plugin', 'memex', 'styles.css'),
        'utf8',
    )
    const envExample = await readFile(
        path.join(repoRoot, '.env.example'),
        'utf8',
    )

    assertSemver(manifest.version)

    if (versions[manifest.version] !== manifest.minAppVersion) {
        throw new Error(
            `versions.json must contain ${manifest.version}: ${manifest.minAppVersion}.`,
        )
    }

    if (JSON.stringify(pluginManifest) !== JSON.stringify(manifest)) {
        throw new Error('plugin/memex/manifest.json must match the root manifest.json.')
    }

    if (pluginStyles !== rootStyles) {
        throw new Error('plugin/memex/styles.css must match the root styles.css.')
    }

    if (await fileExists(path.join(repoRoot, 'main.js'))) {
        throw new Error(
            'main.js should not be committed at the repo root. Attach it to releases instead.',
        )
    }

    for (const envName of REQUIRED_PUBLIC_ENVS) {
        if (!envExample.includes(`${envName}=`)) {
            throw new Error(`.env.example is missing ${envName}`)
        }
    }

    console.log('Release repo validation passed.')
}

async function fileExists(absolutePath) {
    try {
        await access(absolutePath)
        return true
    } catch {
        return false
    }
}

await validate()
