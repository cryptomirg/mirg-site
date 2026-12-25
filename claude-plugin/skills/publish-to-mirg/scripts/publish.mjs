#!/usr/bin/env node
// Publish a web game or app you built to Mirg (https://mirg.ai): free to play, no ads, on a link
// anyone can open. Run it from your project's folder:   node publish.mjs        (--help for options)
//
// What it does, so you can check it before you run it:
//  1. Finds the finished website in the folder: index.html, or a build folder such as dist/.
//  2. Prints every file it will send, before it sends any. It never sends node_modules, .env files,
//     anything hidden or private key files, and it leaves out documents and archives that the code does
//     not mention. For a page called something else, or one lying in Downloads, Documents, the Desktop or
//     the home folder, it sends only that page and the files it mentions.
//     It looks for common kinds of secret keys and stops if it finds one; it cannot know them all.
//  3. The first time, prints an address on mirg.ai where the maker signs in and presses Allow. This
//     file never sees a password. The key it gets can only publish. It is kept in
//     ~/.config/mirg/publish.json (Windows: %APPDATA%\mirg\publish.json) and is never printed.
//  4. Uploads those files, notes the link in .mirg/publish.json in the project (so the next run
//     updates the same link), and prints the link.
// It talks only to Mirg's server (the SERVER address below) and the upload links that server gives
// it. It runs no other program, except your browser for step 3, and `npm run build` with --build.
// One file, nothing to install, Node 18 or newer. Exit codes: 0 published, 1 something to fix,
// 2 waiting for a person to press Allow (then run the same command again).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SERVER = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co/functions/v1/api'

const HELP = `Publish a web game or app to Mirg (https://mirg.ai): free to play, no ads.

  node publish.mjs [folder] [options]        the folder is this one unless you name another
  node publish.mjs snake.html [options]      only that page and the files it mentions

  --title "Fox Run"      its name (otherwise the page's <title>)
  --description "..."    one or two sentences (otherwise the page's own, or Mirg writes one)
  --tags fox,arcade      up to 5
  --app                  list it as an app, not a game (--game undoes that)
  --unlisted             only people with the link can find it (--listed undoes that)
  --remix                let other people on Mirg copy it and make their own version
  --picture shot.jpg     its picture in the gallery (a JPG)
  --include notes.txt    also send a file or folder it left out (as often as you need)
  --build                run "npm run build" first
  --new                  make a new link instead of updating the one from last time
  --update <link>        update this game of yours (one that was published from a terminal)
  --yes                  don't ask "Publish?" in a terminal
  --json                 print one JSON object, for scripts
  --start-link           only connect this computer: print the address to approve, then stop
  --wait <seconds>       how long to wait for that approval
  --logout               forget the key kept on this computer
`

// ---------- what may be uploaded (docs/publish-api.md, section 5) ----------

const LIMIT_FILES = 1000
const LIMIT_BYTES = 100 * 1024 * 1024
const BUILD_DIRS = ['dist', 'build', 'out', 'www']
/** Never sent, whatever mentions it and whatever --include says. A .key file is one too, unless it is a Keynote file. */
const NEVER = /^(\..*|node_modules|__MACOSX|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|thumbs\.db|desktop\.ini|mirg-publish\.mjs|.*\.(map|log|pem|p12|pfx|p8|jks|keystore))$/i
/** Documents, archives, installers and databases: sent only when the code mentions them by name, or with --include. */
const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key|odt|rtf|csv|txt|md|zip|rar|7z|tar|gz|dmg|pkg|exe|msi|iso|db|sqlite3?|kdbx)$/i
/** Keynote, Pages and Numbers can also save a document as a folder. */
const isDocument = (name) => DOCUMENT.test(name) || /\.(key|pages|numbers)\//i.test(name)
/** The files whose mentions of other files count. */
const CODE = /\.(html?|[cm]?js|css|json)$/i
/** Settings files under any name: ".env.local", "prod.env", "env.local", "my.env.production". */
const ENV_FILE = /^(.*\.env(\.[\w-]+)?|env(\.(local|dev|development|prod|production|test|staging|example|sample|bak))?)$/i
const MIRG_FILES = ['mirg-share.json', 'mirg-thumb.jpg']
/** Names Mirg's server accepts (safePath in supabase/functions/_shared/share.ts). */
const SAFE_PATH = /^[\w.\- ()@+,/]+$/
/** The part of a game's link that names it (SLUG in the same file). */
const SLUG = /^[a-z0-9-]{3,64}$/

/** Text that looks like a secret key. The same list as SECRET_PATTERNS in supabase/functions/_shared/remix.ts. */
const SECRET_PATTERNS = [
  { name: 'Anthropic', source: 'sk-ant-[A-Za-z0-9_-]{20,}' },
  { name: 'OpenAI', source: 'sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}' },
  { name: 'Google', source: 'AIza[0-9A-Za-z_-]{35}' },
  { name: 'Google OAuth', source: 'GOCSPX-[A-Za-z0-9_-]{20,}' },
  { name: 'Stripe', source: '(?:sk|rk)_live_[0-9A-Za-z]{20,}' },
  { name: 'AWS', source: '(?:AKIA|ASIA)[0-9A-Z]{16}' },
  { name: 'GitHub', source: '(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})' },
  { name: 'Slack', source: 'xox[abprs]-[A-Za-z0-9-]{10,}' },
  { name: 'Hugging Face', source: 'hf_[A-Za-z0-9]{30,}' },
  { name: 'Replicate', source: 'r8_[A-Za-z0-9]{30,}' },
  { name: 'Groq', source: 'gsk_[A-Za-z0-9]{40,}' },
  { name: 'SendGrid', source: 'SG\\.[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{30,}' },
  { name: 'Supabase', source: 'sb_secret_[A-Za-z0-9_-]{20,}' },
  { name: 'Supabase service_role', source: 'eyJ[A-Za-z0-9_-]{10,200}\\.[A-Za-z0-9_-]{0,500}(?:c2VydmljZV9yb2xl|NlcnZpY2Vfcm9sZ|zZXJ2aWNlX3JvbG)' },
  { name: 'Discord webhook', source: 'discord(?:app)?\\.com/api/webhooks/[0-9]+/[A-Za-z0-9_-]{20,}' },
  { name: 'Private key', source: '-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY' }
]

// ---------- small helpers ----------

/** Something the maker can fix: what is wrong, and what to do. Exit code 1. */
class Problem extends Error {
  constructor(type, message, fix = '', files = []) {
    super(message)
    Object.assign(this, { type, fix, files })
  }
}
/** Waiting for a person to press Allow. Exit code 2. */
class NeedsPerson extends Error {
  constructor(message, link) {
    super(message)
    this.link = link
  }
}

let json = false
/** Written at once, never held back: a coding agent may only see what was printed before it stopped looking. */
function write(fd, text) {
  let bytes = Buffer.from(text)
  while (bytes.length) {
    try {
      bytes = bytes.subarray(fs.writeSync(fd, bytes))
    } catch (err) {
      if (err.code === 'EPIPE') return
      if (err.code !== 'EAGAIN') throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
}
/** Without control characters, which a file's name or a page's title could use to change what a terminal shows. */
const plain = (text) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
/** For people. With --json it goes to stderr, so stdout holds only the JSON. */
const say = (text = '') => write(json ? 2 : 1, plain(text) + '\n')

const linkOf = (slug) => `https://mirg.ai/play?g=${slug}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`
const size = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const as = (handle) => (handle ? ` as @${handle}` : '')
const some = (list, most = 3) => (list.length > most ? `${list.slice(0, most).join(', ')} and ${list.length - most} more` : list.join(', '))

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function options(argv) {
  const text = ['title', 'description', 'tags', 'picture', 'wait', 'include', 'update']
  const flags = ['app', 'game', 'unlisted', 'listed', 'remix', 'build', 'new', 'yes', 'json', 'start-link', 'logout', 'help']
  const out = { folder: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '-y') out[arg === '-h' ? 'help' : 'yes'] = true
    else if (!arg.startsWith('-')) {
      if (out.folder !== null) throw new Problem('usage', `Only one folder can be published at a time ("${out.folder}" and "${arg}").`, 'Put quotes around a name with spaces.')
      out.folder = arg
    } else {
      const [, name, given] = /^--?([^=]+)(?:=([\s\S]*))?$/.exec(arg) ?? []
      if (flags.includes(name) && given === undefined) out[name] = true
      else if (text.includes(name)) {
        const value = given ?? argv[++i]
        if (value === undefined) throw new Problem('usage', `--${name} needs something after it.`)
        out[name] = name === 'include' ? [...(out.include ?? []), value] : value
      } else throw new Problem('usage', `There is no option ${arg}.`, 'Run with --help to see them all.')
    }
  }
  if (out.wait !== undefined && !(Number(out.wait) >= 0)) throw new Problem('usage', '--wait needs a number of seconds.')
  if (out.update !== undefined) {
    // The link as people have it (mirg.ai/play?g=fox-run-abc12), the one it plays on, or only its name.
    const slug = /[?&]g=([a-z0-9-]+)/.exec(out.update)?.[1] ?? /play\.mirg\.ai\/([a-z0-9-]+)/.exec(out.update)?.[1] ?? out.update.trim()
    if (!SLUG.test(slug)) throw new Problem('usage', '--update needs the link of a game, such as https://mirg.ai/play?g=fox-run-abc12.')
    if (out.new) throw new Problem('usage', '--update changes a game you have and --new makes another one. Use one of them.')
    out.update = slug
  }
  return out
}

// ---------- finding the finished website ----------

const htmlFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.isDirectory() && /\.html?$/i.test(e.name) && !e.name.startsWith('.')).map((e) => e.name)
/** Whether a folder holds this exact name. A Mac also finds Index.html under "index.html"; Mirg's server does not. */
function has(dir, name = 'index.html') {
  try {
    return fs.readdirSync(dir).includes(name)
  } catch {
    return false
  }
}

/** Whether index.html loads source a browser cannot run until it is built. */
function loadsSource(html, pkg) {
  // JSX that Babel turns into JavaScript in the page itself needs no build.
  const tags = html.replace(/<script\b[^>]*text\/babel[^>]*>/gi, '')
  const loads = [...tags.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi), ...tags.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1].split(/[?#]/)[0])
  if (loads.some((u) => !/^(https?:)?\/\//i.test(u) && /\.(tsx?|jsx|mts|vue|svelte)$/i.test(u))) return true
  return Boolean(pkg?.scripts?.build) && loads.some((u) => /^(\.?\/)?src\//.test(u))
}

/** A build folder's website: dist/, or for Angular a folder or two further in (dist/my-app/browser). */
function builtSite(dir) {
  for (let i = 0; i < 4; i++) {
    if (has(dir)) return dir
    const next = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !NEVER.test(e.name) && (has(path.join(dir, e.name)) || has(path.join(dir, e.name, 'browser')))) : []
    if (next.length !== 1) return null
    dir = path.join(dir, next[0].name)
  }
  return null
}

/** The home folder, as fs.realpathSync gives the others. */
function homeFolder() {
  try {
    return fs.realpathSync(os.homedir())
  } catch {
    return path.resolve(os.homedir())
  }
}
/** Whether a folder is where everything lands: the home folder, or its Desktop, Documents or Downloads (OneDrive and iCloud keep some of them one further in). */
function personal(dir) {
  const home = homeFolder()
  if (dir === home) return true
  const parent = path.dirname(dir)
  return /^(desktop|documents|downloads)$/i.test(path.basename(dir)) && (parent === home || /^(onedrive.*|com~apple~clouddocs)$/i.test(path.basename(parent)))
}

/** The page's code. '' for one that cannot be read, which checkPage explains. */
function pageCode(dir, page = 'index.html') {
  try {
    return decode(page, fs.readFileSync(path.join(dir, page)))
  } catch {
    return ''
  }
}
/** Stops when the page is not a real file: links are not followed, so nothing outside the folder is ever sent. */
function checkPage(dir, page = 'index.html') {
  const at = fs.lstatSync(path.join(dir, page))
  if (at.isSymbolicLink()) throw new Problem('no_index', `${page} in ${dir} is a link to a file somewhere else, and Mirg does not follow links.`, 'Put the file itself there in place of the link, then publish again.')
  if (!at.isFile()) throw new Problem('no_index', `${page} in ${dir} is a folder, not a page.`, 'Name the folder that has the real index.html in it.')
}

/** One page and what it mentions (rule A in docs/publish-api.md). `only` is why the rest of the folder stays here. */
function onePage(dir, page) {
  checkPage(dir, page)
  if (loadsSource(pageCode(dir, page), null)) throw new Problem('needs_build', `${page} loads code a browser cannot run as it is (TypeScript, JSX, Vue or Svelte).`, 'Build it first, then publish the folder the build makes.')
  return { dir, page, built: BUILD_DIRS.slice(0, 3).includes(path.basename(dir).toLowerCase()), project: dir, only: page === 'index.html' ? 'folder' : 'page', personal: personal(dir) }
}

/** The folder to upload, which page is its index.html, and whether a build made it. `page` is one the maker named. */
function findSite(root, page) {
  if (page) return onePage(root, page)
  if (personal(root)) {
    // Nothing is looked for further in: what else is in there is not part of a game.
    const pages = htmlFiles(root)
    if (has(root)) return onePage(root, 'index.html')
    if (pages.length === 1) return onePage(root, pages[0])
    if (pages.length) throw new Problem('no_index', `There are ${pages.length} pages in ${root}.`, `Name the one to publish at the end of the command, such as ${JSON.stringify(pages[0])}.`)
    throw new Problem('no_site', `There is no web page in ${root} itself.`, "Run this from your project's folder, or name it in the command.")
  }
  // A folder that holds one folder is that folder.
  let dir = root
  for (let i = 0; i < 5; i++) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !NEVER.test(e.name))
    if (entries.length !== 1 || !entries[0].isDirectory()) break
    dir = path.join(dir, entries[0].name)
  }
  if (dir !== root && personal(dir)) return findSite(dir)
  const pkg = readJson(path.join(dir, 'package.json'))
  if (has(dir) && !loadsSource(pageCode(dir), pkg)) {
    checkPage(dir)
    return { dir, page: 'index.html', built: BUILD_DIRS.slice(0, 3).includes(path.basename(dir).toLowerCase()), project: dir }
  }

  for (const name of BUILD_DIRS) {
    const inside = builtSite(path.join(dir, name))
    if (inside) {
      checkPage(inside)
      return { dir: inside, page: 'index.html', built: true, project: dir }
    }
  }

  if (pkg?.scripts?.build) {
    const next = pkg.dependencies?.next ?? pkg.devDependencies?.next
    throw new Problem('needs_build', 'This project needs a build first: run `npm run build`, then publish again.', next ? 'For Next.js, set output: "export" in its config first, so the build makes an out/ folder of plain files.' : 'Or add --build to this command and it runs that for you.')
  }
  if (has(dir)) throw new Problem('needs_build', 'index.html loads code a browser cannot run as it is (TypeScript, JSX, Vue or Svelte), and there is no built version here.', 'Build it into a dist folder with an index.html, then publish again.')
  // One page under another name becomes index.html.
  const pages = htmlFiles(dir)
  if (pages.length === 1) return onePage(dir, pages[0])
  if (pages.length) throw new Problem('no_index', `There are ${pages.length} pages here (${some(pages)}) and none is called index.html.`, 'Rename the one that opens first to index.html.')
  // Not at the top: the one folder with a website in it, if there is only one.
  for (let depth = 0, level = ['']; depth < 4 && level.length && level.length < 500; depth++) {
    level = level.flatMap((rel) => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).filter((e) => e.isDirectory() && !NEVER.test(e.name)).map((e) => path.join(rel, e.name)))
    const inside = level.filter((rel) => has(path.join(dir, rel)) || has(path.join(dir, rel), 'package.json'))
    if (inside.length === 1) return findSite(path.join(dir, inside[0]))
    if (inside.length) throw new Problem('no_index', `There is more than one website in ${dir}: ${some(inside, 4)}.`, `Name the one to publish at the end of the command, such as ${JSON.stringify(inside[0])}.`)
  }
  if (has(dir, 'project.godot')) throw new Problem('no_site', 'This is a Godot project, not a finished web game yet.', 'In Godot: Project, Export, Web, with Thread Support off. Save it as index.html in an empty folder, then publish that folder.')
  if (has(path.join(dir, 'ProjectSettings'), 'ProjectSettings.asset')) throw new Problem('no_site', 'This is a Unity project, not a finished web game yet.', 'In Unity: File, Build Profiles, Web, with Decompression Fallback on in the player settings. Then publish the folder it makes.')
  throw new Problem('no_site', `There is no web page in ${dir}.`, 'Mirg publishes games and apps that run in a browser: a folder with an index.html in it.')
}

/** Whether files look like build output (looksBuilt in supabase/functions/_shared/remix.ts, and Next.js and Create React App). */
const looksBuilt = (paths) =>
  paths.some((f) => /\.(pck|unityweb)$/i.test(f) || /(^|\/)Build\/[^/]+\.loader\.js$/.test(f) || /(^|\/)assets\/index-[A-Za-z0-9_-]{8}\.js$/.test(f) || /(^|\/)_next\/static\//.test(f) || /(^|\/)static\/js\/main\.[0-9a-f]{8}\.js$/.test(f))

/** A file's words, or null for one that has none (a picture, a sound, a program). */
function decode(name, bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le', 2)
  // toString only knows the other order, so the pairs are turned round (in a copy).
  const turned = (from) => Buffer.from(bytes.subarray(from, bytes.length - ((bytes.length - from) % 2))).swap16().toString('utf16le')
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return turned(2)
  const head = bytes.subarray(0, 8000)
  if (!head.includes(0)) return bytes.toString('utf8')
  // UTF-16 with no mark at the front: every other byte is zero.
  const zeros = [0, 0]
  head.forEach((b, i) => b === 0 && zeros[i % 2]++)
  const half = head.length / 2
  if (zeros[1] > half * 0.6 && zeros[0] < half * 0.1) return bytes.toString('utf16le')
  if (zeros[0] > half * 0.6 && zeros[1] < half * 0.1) return turned(0)
  // Code with a zero in it is still code.
  return CODE.test(name) || /\.(txt|md|csv|svg|xml|ya?ml|toml|ini|[jt]sx?|mts|vue|svelte|glsl|vert|frag|tmx|py|rb|php|sql|sh)$/i.test(name) ? bytes.toString('utf8') : null
}

/** What code names: its texts in quotes, what is in url(...), and the src and href of tags, when they end like a file's name. */
function mentionsIn(text) {
  const out = new Set()
  const add = (raw) => {
    const name = safeDecode(raw.replace(/\\\//g, '/').replace(/\\$/, '').split(/[?#]/)[0].replace(/&amp;/g, '&').trim())
    if (name.length <= 300 && /[^/]\.\w{1,12}$/.test(name) && !/^([a-z][\w+.-]*:|\/\/)/i.test(name)) out.add(name)
  }
  // Every quote mark may be the one that opens, so an apostrophe before it hides nothing.
  for (const m of text.matchAll(/(["'`])(?=([^\n]{1,2000}?)\1)/g)) {
    add(m[2])
    // "fox.png 1x, fox-big.png 2x", and `${folder}fox.png`.
    if (/[\s,}]/.test(m[2])) for (const part of m[2].split(/[\s,}]+/)) add(part)
  }
  for (const m of text.matchAll(/url\(\s*([^"'()\s][^()\n]{0,300}?)\s*\)/g)) add(m[1])
  for (const m of text.matchAll(/\b(?:src|href|data|poster)\s*=\s*([^"'`\s<>]{1,300})/gi)) add(m[1])
  // A Godot page names its game, and its files are called after it: snake.js, snake.pck, snake.audio.worklet.js.
  for (const m of text.matchAll(/"executable"\s*:\s*"([\w.\- ]+)"/g)) for (const end of GODOT_FILES) out.add(m[1] + end)
  return out
}
const GODOT_FILES = ['.js', '.wasm', '.pck', '.side.wasm', '.worker.js', '.audio.worklet.js', '.audio.position.worklet.js', '.service.worker.js', '.offline.html', '.manifest.json', '.icon.png', '.apple-touch-icon.png', '.png']

/** Whether a .key file is an Apple Keynote file (a zip inside) rather than a private key. */
function isKeynote(full) {
  const four = Buffer.alloc(4)
  const file = fs.openSync(full, 'r')
  try {
    fs.readSync(file, four, 0, 4, 0)
  } finally {
    fs.closeSync(file)
  }
  return four.toString('latin1') === 'PK\x03\x04'
}

/**
 * The files to send, by the three rules in docs/publish-api.md (section 5):
 *  A. One page (site.only): the page and the files it mentions, and what those mention in turn.
 *  B. A website's folder: everything except documents, archives and the like that no code mentions.
 *  C. Never, whatever mentions them: private keys, hidden files, node_modules (NEVER, ENV_FILE, .key).
 * `left` is what --include would send, `never` what nothing sends, `links` how many links were not followed.
 */
function chooseFiles(site, include = []) {
  const self = fileURLToPath(import.meta.url)
  const files = new Map()
  const never = []
  let links = 0

  const refused = (rel, isFile) => {
    const name = rel.split('/').pop()
    return NEVER.test(name) || (isFile && (ENV_FILE.test(name) || (/\.key$/i.test(name) && !isKeynote(path.join(site.dir, rel)))))
  }
  const open = (name) => {
    const full = path.join(site.dir, name)
    return { path: name === site.page ? 'index.html' : name, name, full, size: fs.statSync(full).size }
  }
  const words = (f) => {
    f.body ??= fs.readFileSync(f.full)
    return (f.text ??= decode(f.name, f.body))
  }
  /** Every file from a folder down that may be sent. */
  const walk = (rel, found = []) => {
    for (const entry of fs.readdirSync(path.join(site.dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      // Far too many already: enough to say so.
      if (found.length > LIMIT_FILES * 5) return found
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) links++
      else if (refused(child, entry.isFile())) {
        if (!/^(\.git|\.DS_Store|\.mirg|node_modules|__MACOSX|desktop\.ini|thumbs\.db|mirg-publish\.mjs)$/i.test(entry.name)) never.push(child)
      } else if (entry.isDirectory()) walk(child, found)
      // Not this file itself, when someone saved it in their project.
      else if (entry.isFile() && path.join(site.dir, child) !== self && !MIRG_FILES.includes(child)) found.push(child)
    }
    return found
  }

  // What the maker asked for by name.
  for (const given of include) {
    const at = [path.resolve(site.dir, given), path.resolve(given)].find((p) => fs.existsSync(p))
    if (!at) throw new Problem('include', `--include: there is no ${given} in ${site.dir}.`)
    const rel = path.relative(site.dir, fs.realpathSync(at)).split(path.sep).join('/')
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Problem('include', `--include: ${given} is not inside ${site.dir}, the folder being published.`, 'Move it in there and name it again.')
    const folder = fs.statSync(at).isDirectory()
    if (rel.split('/').some((part, i, all) => refused(all.slice(0, i + 1).join('/'), !folder && i === all.length - 1))) throw new Problem('include', `--include: ${given} is never sent. Private keys, settings, hidden files, logs and source maps stay on this computer.`)
    for (const name of folder ? walk(rel) : [rel]) files.set(name, open(name))
  }
  const asked = new Set(files.keys())

  const found = site.personal ? [] : walk('')
  if (site.only) {
    const folders = new Map()
    /** What is really in a folder, by name. Never looks through a link, or into what is never sent. */
    const inside = (rel) => {
      if (!folders.has(rel)) {
        const cut = rel.lastIndexOf('/')
        const there = !rel || (!NEVER.test(rel.slice(cut + 1)) && inside(cut < 0 ? '' : rel.slice(0, cut)).get(rel.slice(cut + 1))?.isDirectory())
        folders.set(rel, new Map(there ? fs.readdirSync(path.join(site.dir, rel), { withFileTypes: true }).map((e) => [e.name, e]) : []))
      }
      return folders.get(rel)
    }
    /** The file a mention means, or null. "Fox.png" for "fox.png" is found too, so that it can be pointed out. */
    const real = (rel) => {
      const cut = rel.lastIndexOf('/')
      const names = inside(cut < 0 ? '' : rel.slice(0, cut))
      const last = rel.slice(cut + 1)
      const name = names.has(last) ? last : [...names.keys()].find((n) => n.toLowerCase() === last.toLowerCase())
      if (!name || !names.get(name).isFile()) return null
      const child = cut < 0 ? name : `${rel.slice(0, cut)}/${name}`
      if (refused(child, true)) never.push(child)
      else if (!MIRG_FILES.includes(child) && path.join(site.dir, child) !== self) return child
      return null
    }
    const queue = [site.page, ...asked]
    files.set(site.page, open(site.page))
    for (let name = queue.shift(); name !== undefined && files.size <= LIMIT_FILES * 5; name = queue.shift()) {
      const f = files.get(name)
      if (!CODE.test(name) || f.size > LIMIT_BYTES) continue
      for (const mention of mentionsIn(words(f))) {
        // As a browser reads it: from the page, or from the file that says it. "/x" is from the top.
        for (const from of mention.startsWith('/') ? [''] : ['', path.posix.dirname(name)]) {
          const rel = path.posix.normalize(path.posix.join(from, mention)).replace(/^\/+/, '')
          const child = rel.startsWith('..') ? null : real(rel)
          // Another index.html cannot go beside this page, which takes that name.
          if (!child || files.has(child) || (child === 'index.html' && site.page !== child)) continue
          files.set(child, open(child))
          queue.push(child)
        }
      }
    }
  } else {
    for (const name of found) if (!isDocument(name)) files.set(name, open(name))
    checkLimits([...files.values()])
    const papers = found.filter((name) => isDocument(name) && !files.has(name))
    if (papers.length) {
      const named = new Set()
      for (const f of files.values()) if (CODE.test(f.name)) for (const m of mentionsIn(words(f))) named.add(m.split('/').pop())
      for (const name of papers) if (named.has(name.split('/').pop())) files.set(name, open(name))
    }
  }
  const chosen = [...files.values()].sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : a.path < b.path ? -1 : 1))
  checkLimits(chosen)
  for (const f of chosen) words(f)
  return { files: chosen, left: found.filter((name) => !files.has(name)), never: [...new Set(never)], links }
}

function checkLimits(files) {
  if (files.length > LIMIT_FILES - MIRG_FILES.length) {
    const folders = new Map()
    for (const f of files) {
      const top = f.name.includes('/') ? f.name.split('/')[0] + '/' : 'the top folder'
      folders.set(top, (folders.get(top) ?? 0) + 1)
    }
    const most = [...folders].sort((a, b) => b[1] - a[1])[0][0]
    throw new Problem('too_many_files', `There are too many files here: Mirg takes up to ${LIMIT_FILES}. Most of them are in ${most}.`, 'Publish only the finished website: name its folder in the command.')
  }
  const bytes = files.reduce((n, f) => n + f.size, 0)
  if (bytes > LIMIT_BYTES) {
    const big = [...files].sort((a, b) => b.size - a.size).slice(0, 3)
    throw new Problem('too_big', `This is ${size(bytes)}, and Mirg takes up to 100 MB. The biggest: ${big.map((f) => `${f.name} (${size(f.size)})`).join(', ')}.`, 'Make those smaller, or take out what the page does not use.', big.map((f) => f.name))
  }
  const bad = files.filter((f) => f.path.length > 300 || !SAFE_PATH.test(f.path))
  if (bad.length) throw new Problem('bad_name', `${bad.length === 1 ? 'This file name' : 'These file names'} cannot go in a link: ${some(bad.map((f) => f.name))}.`, 'Use letters without accents, numbers, spaces, and - _ . ( ) @ + , and change the name where the code uses it.', bad.map((f) => f.name))
}

/**
 * Whether a Google key is a Firebase web key, which is meant to be public: it sits in a Firebase config,
 * with authDomain or a firebaseapp.com address within 400 characters and no { or } in between (so a
 * secret Gemini key next to the config still counts as secret).
 */
function inFirebaseConfig(text, at, length) {
  const before = text.slice(Math.max(0, at - 400), at).split(/[{}]/).pop()
  const after = text.slice(at + length, at + length + 400).split(/[{}]/)[0]
  return /authDomain|firebaseapp\.com/.test(before + ' ' + after)
}

/**
 * Stops when a file has what looks like a secret key: names the file, line and kind, never the key.
 * Otherwise says whether there is a Firebase config.
 */
function checkSecrets(files, built) {
  const found = []
  let firebase = false
  for (const f of files) {
    if (f.text === null) continue
    // A zero between two letters would hide a key.
    const text = f.text.replace(/\0/g, '')
    for (const p of SECRET_PATTERNS) {
      for (const m of text.matchAll(new RegExp(p.source, 'g'))) {
        // The end of a longer word is not a key: "desk-chair-wooden-with-cushion-low-poly" has "sk-..." in it.
        if (/^[A-Za-z]/.test(m[0]) && p.name !== 'Discord webhook' && /[A-Za-z0-9]/.test(text[m.index - 1] ?? '')) continue
        if (p.name === 'OpenAI' && m[0].startsWith('sk-ant-')) continue
        if (p.name === 'Google' && inFirebaseConfig(text, m.index, m[0].length)) {
          firebase = true
          continue
        }
        const kind = p.name === 'Private key' ? 'a private key' : p.name === 'Discord webhook' ? 'a Discord webhook address' : `${/^[AO]/.test(p.name) ? 'an' : 'a'} ${p.name} key`
        found.push({ file: f.name, line: text.slice(0, m.index).split('\n').length, kind })
        break
      }
    }
  }
  if (!found.length) return { firebase }
  const tips = ['Anyone can read the code of a published page. Take the key out, and make a new one where you got it, because this one may already have been seen.']
  if (built) tips.push('In Vite, everything in .env whose name starts with VITE_ is copied into the build. Take it out there, then build again.')
  if (found.some((f) => f.kind === 'a Google key')) tips.push('If it is a Firebase web key, keep it inside its Firebase config, next to authDomain. There it is allowed.')
  throw new Problem('secret_key', `Not published: ${some(found.map((f) => `${f.file} (line ${f.line}) has what looks like ${f.kind}`), 5)}.`, tips.join('\n'), [...new Set(found.map((f) => f.file))])
}

/** Addresses that start with "/" made relative, where they name a file in the upload: a share lives at play.mirg.ai/<name>/. */
function relative(text, from, known) {
  const up = '../'.repeat(from.split('/').length - 1) || './'
  const real = (target) => {
    try {
      return known.has(decodeURIComponent(target))
    } catch {
      return known.has(target)
    }
  }
  const fix = (all, before, target) => (real(target) ? before + up + target : all)
  return text
    .replace(/(["'`])\/(?!\/)([^"'`<>?#\n]+)/g, fix)
    .replace(/([\s"'`(=,])\/(?!\/)([^\s"'`()<>,?#]+)/g, fix)
    .replace(/(<base\b[^>]*\bhref\s*=\s*)(["'])\/\2/gi, '$1$2./$2')
}

/** The devices an app asks visitors for. The same as appPermissions in site/create.js. */
function appPermissions(code) {
  const out = []
  const screen = /getDisplayMedia/.test(code)
  const media = screen ? /getUserMedia|webkitSpeechRecognition|SpeechRecognition/.test(code) : /getUserMedia|MediaRecorder|webkitSpeechRecognition|SpeechRecognition/.test(code)
  if (media && /audio\s*:|MediaRecorder|SpeechRecognition/.test(code)) out.push('microphone')
  const userMedia = screen ? code.replace(/getDisplayMedia\s*\(\s*\{[^)]*\}\s*\)/g, '') : code
  if (/getUserMedia/.test(code) && /video\s*:/.test(userMedia)) out.push('camera')
  if (/navigator\.geolocation/.test(code)) out.push('geolocation')
  if (screen) out.push('screen')
  return out
}

/** Things that will not stop publishing but may not work for players. */
function warningsFor(files, source, kind, permissions) {
  const out = []
  const known = new Set(files.map((f) => f.path))
  const code = files.filter((f) => f.text !== null && /\.(html?|m?js|css)$/i.test(f.path))
  const scripts = code.filter((f) => /\.m?js$/i.test(f.path))
  const rooted = scripts.filter((f) => [...f.text.matchAll(/["'`]\/(?!\/)([^"'`\s?#<>]+)/g)].some((m) => known.has(m[1])))
  if (rooted.length) {
    out.push(
      source === 'built'
        ? "Pictures or sounds may be missing. In Vite, set base: './' and build again."
        : `Pictures or sounds may be missing: ${some(rooted.map((f) => f.name))} uses addresses that start with "/". Take the "/" off the front of them.`
    )
  }
  const local = code.filter((f) => /\b(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b/i.test(f.text))
  if (local.length) out.push(`${some(local.map((f) => f.name))} calls a server on your own computer (localhost), so that part will not work for players.`)
  const own = code.filter((f) => /["'`]\/api\//.test(f.text))
  if (own.length) out.push(`${some(own.map((f) => f.name))} calls its own server (/api/). Mirg hosts the files, not a server, so that part will not work for players.`)
  const behind = files.filter((f) => /\.(db|sqlite3?|sql|py|rb|php)$/i.test(f.path) || /(^|\/)server\.[cm]?[jt]s$/i.test(f.path))
  if (behind.length) out.push(`${some(behind.map((f) => f.name))} will be uploaded, where anyone can read it, and Mirg does not run it. Move it out of the folder if it should stay private.`)
  const page = files.find((f) => f.path === 'index.html')
  const html = page.text ?? ''
  // What the page itself asks for. A Mac and Windows open "Fox.png" for "fox.png"; the web does not.
  const wanted = [...html.matchAll(/<(?:script|img|audio|video|source|link)\b[^>]*?\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi)]
    .filter((m) => !/\brel\s*=\s*["']?(?:[\w-]+ )*(icon|manifest|apple-touch-icon|preconnect|canonical|alternate)\b/i.test(m[0]))
    .map((m) => safeDecode(m[2].split(/[?#]/)[0].replace(/^\.\//, '')))
  const missing = [...new Set(wanted)].filter((u) => /\.\w+$/.test(u) && !/[${}]/.test(u) && !/^([a-z][\w+.-]*:|\/\/)/i.test(u) && !u.includes('..') && !known.has(u))
  const lower = new Map(files.map((f) => [f.path.toLowerCase(), f.path]))
  for (const u of missing.filter((u) => lower.has(u.toLowerCase())).slice(0, 1)) out.push(`index.html asks for ${u}, and the file is called ${lower.get(u.toLowerCase())}. Capital letters count on the web, so rename one of them.`)
  const gone = missing.filter((u) => !lower.has(u.toLowerCase()))
  if (gone.length) out.push(`index.html uses ${some(gone)}, which is not in the upload. That part will be missing.`)
  if (/GODOT_THREADS_ENABLED\s*=\s*true/.test(html)) out.push('This Godot export uses threads, which will not start on Mirg. Export it again with Thread Support off.')
  if (files.some((f) => /(^|\/)Build\/[^/]+\.(br|gz)$/i.test(f.path))) out.push('This Unity build is compressed in a way that will not start on Mirg. In the player settings turn on Decompression Fallback, then build again.')
  // Games on Mirg may call other sites; apps may not (APP_LIMITS in play-worker/worker.js).
  const hosts = code.flatMap((f) => [...f.text.matchAll(/(?:\bfetch|\baxios(?:\.\w+)?|\.open|\bWebSocket|\bEventSource|\bsendBeacon)\s*\(\s*(?:["'`](?:GET|POST|PUT|PATCH|DELETE)["'`]\s*,\s*)?["'`](?:https?|wss?):\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase())).filter((h) => !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|play\.mirg\.ai)$/.test(h))
  if (kind === 'app' && hosts.length) out.push(`Apps on Mirg cannot contact other websites, so what it gets from ${some([...new Set(hosts)])} will not load.`)
  if (kind === 'game' && permissions.length) out.push(`It uses the ${permissions.join(' and ').replace('geolocation', "player's location")}, which only apps on Mirg can ask for. If this is an app, add --app.`)
  return out
}
function safeDecode(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }
/** Words from a page's code as people read them. */
const readable = (html) => html.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e) => ENTITIES[e]).replace(/\s+/g, ' ').trim()

/** Its name: the page's title, unless that is a starter project's, else the name of the folder (or of the one page). */
function titleFrom(html, root, site) {
  const title = readable(/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '')
  if (title && !/^(vite\b.*|react app|document|untitled.*|create next app|parcel.*|webpack app|index|home|title)$/i.test(title)) return title.slice(0, 80)
  let folder = site.page !== 'index.html' ? site.page.replace(/\.html?$/i, '') : site.personal ? '' : root
  while ([...BUILD_DIRS, 'public', 'src'].includes(path.basename(folder).toLowerCase())) folder = path.dirname(folder)
  const name = path.basename(folder).replace(/[-_]+/g, ' ').trim()
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, 80) || 'My game'
}

/** What the maker wrote about it in the page. */
function describedIn(html) {
  const tag = /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*>/i.exec(html)?.[0] ?? ''
  const text = readable(/\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag)?.[2] ?? '')
  return text.length <= 300 && !/^(web site created using|generated by)/i.test(text) ? text : ''
}

/** A real JPG: Mirg's checks look at the picture, and one saved under the wrong name would not open there. */
function readPicture(file) {
  let bytes
  try {
    bytes = fs.readFileSync(file)
  } catch {
    throw new Problem('picture', `Could not open the picture ${file}.`)
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Problem('picture', `${path.basename(file)} is not really a JPG picture, whatever its name says.`, 'Save it as a JPG. On a Mac: sips -s format jpeg shot.png --out shot.jpg')
  if (bytes.length > 3 * 1024 * 1024) throw new Problem('picture', `${path.basename(file)} is ${size(bytes.length)}. A picture can be up to 3 MB.`, 'Make it smaller: 1280 by 720 is plenty.')
  return bytes
}

/** `npm run build` in the project. What it prints goes to stderr with --json. */
function build(root) {
  if (!readJson(path.join(root, 'package.json'))?.scripts?.build) throw new Problem('build', '--build runs `npm run build`, and this project has no such script.', 'Leave out --build.')
  say('Building with `npm run build`...')
  const done = spawnSync('npm run build', { cwd: root, shell: true, stdio: ['ignore', json ? 2 : 1, 2] })
  if (done.status !== 0) throw new Problem('build', 'The build did not finish, so nothing was published.', has(root, 'node_modules') ? 'Fix what it says above, then publish again.' : 'Run `npm install` first, then publish again.')
}

/** Whether the code changed after the build folder was made. */
function staleBuild(site) {
  const newest = (dir, depth = 0) => {
    let at = 0
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (NEVER.test(e.name) || (depth === 0 && dir === site.project && !['src', 'public', 'app', 'index.html'].includes(e.name))) continue
      const full = path.join(dir, e.name)
      at = Math.max(at, e.isDirectory() ? (depth < 8 ? newest(full, depth + 1) : 0) : e.isFile() ? fs.statSync(full).mtimeMs : 0)
    }
    return at
  }
  return site.dir !== site.project && newest(site.project) > newest(site.dir) + 2000
}

/** Everything ready to send, or a Problem that says why not. */
function prepare(root, page, opts, before) {
  if (opts.build) build(root)
  const site = findSite(root, page)
  const { files, left, never, links } = chooseFiles(site, opts.include)
  const paths = files.map((f) => f.path)
  const source = site.built || looksBuilt(paths) ? 'built' : 'code'
  const { firebase } = checkSecrets(files, source === 'built')
  const known = new Set(paths)
  for (const f of files) {
    if (f.text === null || !/\.(html?|css)$/i.test(f.path)) continue
    const text = relative(f.text, f.path, known)
    if (text === f.text) continue
    // It is saved as UTF-8 now, and the mark at the front says so to the browser if it was something else.
    f.body = Buffer.from(f.body.toString('utf8') === f.text ? text : '\ufeff' + text)
    f.text = text
  }

  const html = files.find((f) => f.path === 'index.html').text ?? ''
  // The name given with --title stays until another one is given.
  const pageTitle = titleFrom(html, root, site)
  const title = (opts.title?.trim() || (before?.named && before.title) || pageTitle).slice(0, 80)
  const code = files.filter((f) => f.text !== null && /\.(html?|m?js)$/i.test(f.path)).map((f) => f.text).join('\n')
  const kind = opts.app || (before?.kind === 'app' && !opts.game) ? 'app' : 'game'
  // On Mirg's own app toolkit (saving, sign-in, AI), a game is hosted like an app: see usesToolkit in create.js.
  const toolkit = code.includes('play.mirg.ai/_mirg/app.js')
  const uses = appPermissions(code)
  const permissions = kind === 'app' || toolkit ? uses : []
  const warnings = warningsFor(files, source, kind === 'app' || toolkit ? 'app' : 'game', uses)
  if (staleBuild(site)) warnings.unshift(`${path.basename(site.dir)}/ is older than your code. If you changed something, build again first (or add --build).`)
  if (firebase) warnings.push('It uses Firebase. In the Firebase console, add play.mirg.ai to the authorized domains (Authentication, then Settings), or signing in will not work for players.')
  if (links) warnings.push(`${count(links, 'link')} to files somewhere else ${links === 1 ? 'was' : 'were'} left out.`)

  const info = kind === 'app' ? { title, elsewhere: true, kind, permissions } : toolkit ? { title, elsewhere: true, kind, shown: 'game', toolkit: true, permissions } : { title, elsewhere: true }
  files.push({ path: 'mirg-share.json', body: Buffer.from(JSON.stringify(info)) })
  const picture = opts.picture !== undefined ? path.resolve(opts.picture) : has(site.dir, 'mirg-thumb.jpg') && fs.lstatSync(path.join(site.dir, 'mirg-thumb.jpg')).isFile() ? path.join(site.dir, 'mirg-thumb.jpg') : null
  if (picture) files.push({ path: 'mirg-thumb.jpg', body: readPicture(picture) })
  const bytes = files.reduce((n, f) => n + f.body.length, 0)
  if (bytes > LIMIT_BYTES) checkLimits([{ name: 'everything together', path: 'x', size: bytes }])
  return { site, files, bytes, left, never, source, title, pageTitle, described: describedIn(html), kind, toolkit, permissions, picture, warnings }
}

/** Every file by name. More than 30: the folders with how many are in each, and the files beside them. */
function listing(files) {
  const names = files.map((f) => f.path)
  if (names.length <= 30) return names
  const folders = new Map()
  for (const name of names) if (name.includes('/')) folders.set(name.split('/')[0], (folders.get(name.split('/')[0]) ?? 0) + 1)
  const loose = names.filter((name) => !name.includes('/'))
  return [...loose.slice(0, 30), ...(loose.length > 30 ? [`and ${loose.length - 30} more beside them`] : []), ...[...folders].map(([name, n]) => `${name}/ (${count(n, 'file')})`)]
}

function summary(root, ready, opts, before, listed) {
  const { site, files, kind } = ready
  const own = files.filter((f) => !MIRG_FILES.includes(f.path))
  say(`${before?.slug ? 'Updating' : 'Publishing'} "${ready.title}" on Mirg, as ${kind === 'app' ? 'an app' : 'a game'}`)
  say(`  Folder   ${path.relative(root, site.dir) || site.dir}${site.page === 'index.html' ? '' : ` (${site.page} becomes index.html)`}`)
  say(`  Upload   ${count(own.length, 'file')}, ${size(ready.bytes)}${site.only ? `: only ${site.page} and the files it mentions, because ${site.only === 'page' ? 'the page is not called index.html' : 'this folder is not a project of its own'}` : ''}`)
  for (const name of listing(own)) say(`             ${name}`)
  if (site.personal) say('  Left out everything else in this folder. If the page needs a file that is not in the list, add --include <file>.')
  else if (ready.left.length) say(`  Left out ${count(ready.left.length, 'file')} that ${site.only ? 'the page does not mention' : 'no code mentions by name'}: ${some(ready.left, 20)}. To send one anyway, add --include ${JSON.stringify(ready.left[0])}.`)
  if (ready.never.length) say(`  Never sent: ${some(ready.never, 10)}`)
  say(`  Shown    ${listed === undefined ? 'as you set it before (--listed or --unlisted changes it)' : listed ? 'in the free gallery at mirg.ai, and by its link (--unlisted for the link only)' : 'only to people with the link'}`)
  say(`  Copying  ${opts.remix ? 'others on Mirg may remix it' : before?.slug ? 'as you set it before' : 'others may not remix it (--remix allows it)'}`)
  if (ready.picture) say(`  Picture  ${ready.picture}`)
  else if (!before?.slug) say('  Picture  none, so the gallery shows its title (--picture shot.jpg adds one)')
  say('  Anyone who can open it can also read these files.')
  for (const w of ready.warnings) say(`  Note: ${w}`)
}

// ---------- Mirg's server ----------

/** Another server only for Mirg's own tests, and only one on this computer: the key never goes anywhere else. */
function server() {
  const other = process.env.MIRG_API
  if (!other) return SERVER
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(other)) throw new Problem('usage', 'MIRG_API is for tests and must be an address on this computer.')
  return other.replace(/\/+$/, '')
}

async function request(url, init, tries, timeout) {
  let last
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) await sleep(500 * 3 ** (attempt - 1))
    try {
      last = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) })
      if (last.status < 500 && last.status !== 429) return last
    } catch (err) {
      last = err
    }
  }
  return last
}

/** One call to Mirg's API. A Problem carries the server's own words, which are safe to show, and its status. */
async function call(route, body, key, { tries = 3, timeout = 30_000 } = {}) {
  const init = { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) }
  const response = await request(server() + route, init, tries, timeout)
  if (response instanceof Error) throw offline(response)
  const data = await response.json().catch(() => ({}))
  if (response.ok) return data
  const problem = new Problem(data?.error?.type ?? 'server', data?.error?.message ?? `Mirg's server had a problem (${response.status}).`, data?.error?.message ? '' : 'Try again in a minute.')
  problem.status = response.status
  if (problem.type === 'not_from_terminal') problem.fix = 'To publish it from here as a separate game, add --new.'
  if (problem.type === 'mirg_share_missing') problem.fix = 'Check the link, and that this computer is connected to the right account. To make a new link, use --new.'
  throw problem
}
/** Why a request got no answer, in a word or two: ENOTFOUND, ECONNREFUSED, TimeoutError. */
const reason = (err) => err.cause?.code ?? (err.name === 'TimeoutError' ? 'no answer in time' : err.message)
const offline = (err) => new Problem('offline', `Could not reach Mirg's server (${reason(err)}).`, `Check the internet connection. If this runs in a sandbox (Codex, Claude Code), it needs permission to reach ${new URL(server()).host}.`)

// ---------- the key on this computer ----------

const keyFile = () => (process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'mirg', 'publish.json') : path.join(os.homedir(), '.config', 'mirg', 'publish.json'))
/** Only what was saved for this server. */
function readKeys() {
  const saved = readJson(keyFile())
  return saved && saved.server === server() ? saved : {}
}
function saveKeys(value) {
  const file = keyFile()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify({ server: server(), ...value }, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(temp, file)
}

function forgetKeys() {
  try {
    saveKeys({})
  } catch {
    // Not writable: there was nothing to forget, or the next run finds out again.
  }
}

/** Which coding agent runs this, for the "Allow" page: only its name, from the variables it sets. */
function agentName() {
  const e = process.env
  if (e.CLAUDECODE) return 'claude-code'
  if (e.CURSOR_AGENT || e.CURSOR_TRACE_ID) return 'cursor'
  if (e.CODEX_SANDBOX || e.CODEX_THREAD_ID || e.CODEX_SANDBOX_NETWORK_DISABLED) return 'codex'
  if (e.GEMINI_CLI) return 'gemini-cli'
  return undefined
}

/** Opens the approval page when there is a browser to open it in. Never fails: the address is printed too. */
function openBrowser(url) {
  if (!/^https:\/\/mirg\.ai\//.test(url) || process.env.SSH_CONNECTION || process.env.CI) return
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]]
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // The address is on the screen.
  }
}

function showLink(link) {
  say()
  say('To publish, the maker connects this computer to their Mirg account (once, and it is free):')
  say(`  1. Open ${link.url}`)
  say(`  2. Sign in, check that the page shows the code ${link.code}, and press Allow.`)
  say()
}

/** The terminal's key: the one kept here, or a new one once the maker presses Allow. Returns { key, handle }. */
async function connect(opts) {
  if (process.env.MIRG_KEY) return { key: process.env.MIRG_KEY, handle: (await call('/publish/whoami', {}, process.env.MIRG_KEY)).handle }
  const saved = readKeys()
  if (saved.key) {
    try {
      return { key: saved.key, handle: (await call('/publish/whoami', {}, saved.key)).handle }
    } catch (err) {
      if (err.status !== 401) throw err
      say('This computer is no longer connected to Mirg (a connection lasts 90 days), so it needs to be connected again.')
      forgetKeys()
    }
  }

  let link = saved.pending?.expiresAt > Date.now() + 5000 ? saved.pending : null
  const poll = async () => {
    const answer = await call('/publish/link/poll', { device: link.device }, null, { tries: 1 })
    if (answer.status !== 'ok' || !answer.key) return null
    try {
      saveKeys({ key: answer.key, handle: answer.handle })
    } catch (err) {
      say(`Could not keep the key in ${keyFile()} (${err.code}), so the next run will ask for approval again.`)
    }
    say(`Connected to Mirg${as(answer.handle)}.`)
    return { key: answer.key, handle: answer.handle }
  }
  const gone = (err) => err.status === 404
  if (link) {
    try {
      const done = await poll()
      if (done) return done
    } catch (err) {
      if (!gone(err)) throw err
      link = null
    }
  }
  const fresh = !link
  if (fresh) {
    const start = await call('/publish/link/start', agentName() ? { agent: agentName() } : {})
    link = { device: start.device, code: start.code, url: start.url, interval: start.interval, expiresAt: Date.now() + Number(start.expiresIn || 900) * 1000 }
    try {
      saveKeys({ pending: link })
    } catch (err) {
      // The next run could not pick up the approval, so it has to happen during this one.
      if (opts['start-link']) throw new Problem('key_file', `Could not write ${keyFile()} (${err.code}).`, 'Allow this program to write there, or run it without --start-link.')
    }
  }
  showLink(link)
  if (fresh) openBrowser(link.url)
  const waiting = new NeedsPerson('Waiting for the maker to press Allow. After that, run the same command again.', link)
  if (opts['start-link']) throw waiting

  // An agent's shell gives up after a minute or two, so without a terminal this stops before that; the
  // approval is picked up by the next run.
  const wait = opts.wait !== undefined ? Number(opts.wait) * 1000 : process.stdin.isTTY ? Infinity : 90_000
  const until = Math.min(link.expiresAt, Date.now() + wait)
  const pause = Math.min(30, Math.max(0.2, Number(link.interval) || 3)) * 1000
  say('Waiting for Allow to be pressed...')
  while (Date.now() + pause <= until) {
    await sleep(pause)
    try {
      const done = await poll()
      if (done) return done
    } catch (err) {
      if (gone(err)) {
        forgetKeys()
        throw new NeedsPerson('That code has run out. Run the same command again for a new one.', null)
      }
      // Anything else (no connection for a moment, a busy server) may pass: keep waiting.
    }
  }
  throw waiting
}

// ---------- publishing ----------

async function upload(start, files) {
  const bodies = new Map(files.map((f) => [f.path, f.body]))
  const total = start.uploads.length
  let done = 0
  let told = Date.now()
  let left = start.uploads.slice()
  let why = ''
  // Each file gets three tries, then whatever is still missing gets another round.
  for (let round = 0; round < 3 && left.length; round++) {
    if (round) await sleep(2000 * round)
    const queue = left
    left = []
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const body = bodies.get(next.path)
        const response = await request(next.url, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-upsert': 'true' }, body }, 3, 60_000 + Math.round(body.length / 20))
        if (response instanceof Error || !response.ok) {
          why = response instanceof Error ? reason(response) : `answer ${response.status}`
          left.push(next)
          continue
        }
        done++
        if (done === total || Date.now() - told > 3000) {
          told = Date.now()
          say(`Uploaded ${done} of ${count(total, 'file')}`)
        }
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker))
  }
  return { missing: left.map((f) => f.path), why }
}

/** Whether people can open it yet: Mirg's automatic check holds some shares for a person to look at. */
async function checkShare(slug) {
  const functions = server().replace(/\/api$/, '')
  const response = await request(`${functions}/play-check?slug=${encodeURIComponent(slug)}`, {}, 1, 45_000)
  const answer = response instanceof Error || !response.ok ? {} : await response.json().catch(() => ({}))
  // Mirg's other checks (a description, the iPhone app) start now rather than on the server's next
  // round. The answer does not matter.
  await request(`${functions}/share-review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug }) }, 1, 5000)
  return { ok: 'live', held: 'held', gone: 'hidden' }[answer.status] ?? 'checking'
}

/**
 * Whether this is still the game that .mirg/publish.json remembers. A copy of a game's folder brings that
 * file along, and publishing the next game from it must not replace the first. When the folder and the
 * title are both different it stops; when only one is, it goes on and says which game it updates.
 */
function sameGame(before, now, warnings) {
  const link = linkOf(before.slug)
  // A folder like Downloads holds any number of games, so being there again says nothing.
  const moved = now.personal || (before.folder !== undefined && (before.folder !== now.place || (before.page ?? 'index.html') !== now.page))
  const renamed = now.given ? now.title !== before.title : now.pageTitle !== (before.pageTitle ?? before.title)
  if (moved && renamed) {
    throw new Problem(
      'which_game',
      `Nothing was published, because this looks like another game. The link kept in this folder is for "${before.title}" (${link})${before.folder && !now.personal ? `, last published from ${before.folder}` : ''}, and this one is called "${now.given ? now.title : now.pageTitle}". Going on would replace "${before.title}".`,
      `For a new game, add --new. To replace "${before.title}" with this one, add --update ${link}`
    )
  }
  if (moved) warnings.push(`This updates "${before.title}" (${link})${now.personal ? '' : `, last published from ${before.folder}${before.page ? '/' + before.page : ''}`}. For a separate game, use --new.`)
  else if (renamed) warnings.push(`This updates "${before.title}" (${link})${now.title === before.title ? '' : `, which is called "${now.title}" from now on`}. For a separate game, use --new.`)
}

async function publish(opts) {
  const start = path.resolve(opts.folder ?? '.')
  let root
  try {
    root = fs.realpathSync(start)
  } catch {
    throw new Problem('no_site', `There is no folder at ${start}.`)
  }
  // One page named by its file: that page and what it mentions. index.html is its whole folder.
  let page
  if (!fs.statSync(root).isDirectory()) {
    if (!/\.html?$/i.test(root)) throw new Problem('usage', `${start} is a file. Name the folder it is in, or a page (.html).`)
    if (path.basename(root) !== 'index.html') page = path.basename(root)
    root = path.dirname(root)
  }
  const person = homeFolder()
  if (root === path.parse(root).root || person.startsWith(root + path.sep)) throw new Problem('no_site', `${root} is not a project's folder.`, "Run this from your project's folder, or name it in the command.")

  // The link from last time, so the same one is updated.
  // Kept beside a build folder rather than in it, since the next build empties it.
  const home = BUILD_DIRS.includes(path.basename(root)) && has(path.dirname(root), 'package.json') ? path.dirname(root) : root
  const memory = path.join(home, '.mirg', 'publish.json')
  const kept = readJson(memory)
  const before = opts.new ? null : opts.update ? { ...(kept?.slug === opts.update ? kept : {}), slug: opts.update } : SLUG.test(kept?.slug ?? '') ? kept : null
  // An update says nothing about the gallery unless asked to: the maker may have hidden the game on mirg.ai.
  // A first upload that stopped half way still has to be put there.
  const chosen = opts.unlisted ? false : opts.listed ? true : undefined
  const listed = chosen ?? (before?.slug && !before.toList ? undefined : true)
  const ready = prepare(root, page, opts, before)
  const { title, pageTitle, kind, toolkit, permissions, source, files, site } = ready
  // Where this game is, without the name of the person whose computer it is.
  const place = (home === person || home.startsWith(person + path.sep) ? '~' + home.slice(person.length) : home).split(path.sep).join('/')
  if (before?.title && !opts.update) sameGame(before, { place, page: site.page, personal: site.personal, title, pageTitle, given: opts.title !== undefined }, ready.warnings)
  if (opts.update && !before.kind && !opts.app && !opts.game) ready.warnings.push('It goes up as a game. If it is an app, run this again with --app.')
  summary(root, ready, opts, before, listed)
  const told = ready.warnings.length

  const { key, handle } = await connect(opts)
  if (process.stdin.isTTY && !opts.yes && !json) {
    const { createInterface } = await import('node:readline/promises')
    const ask = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await ask.question(`Publish${as(handle)}? (y/n) `)
    ask.close()
    if (!/^y(es)?$/i.test(answer.trim())) throw new Problem('cancelled', 'Nothing was published.')
  }
  // A link the maker typed has to be one of theirs: /share/start would make a new one instead of saying so.
  if (opts.update) await call('/share/details', { slug: opts.update }, key)

  // As the Share window on mirg.ai sends it (share-form in site/create.js). On an update, what is not
  // said here is left as the maker last set it: the gallery, remixing, tags, the description and the iPhone app.
  // It goes in the gallery only once every file is up (below), so nobody finds half a game there.
  const body = { title, files: files.map((f) => ({ path: f.path, size: f.body.length })), ...(chosen === false ? { listed: false } : {}), kind, toolkit, permissions, source, via: 'cli' }
  if (before?.slug) body.slug = before.slug
  if (opts.tags !== undefined) body.tags = opts.tags.split(',').map((t) => t.trim()).filter(Boolean)
  if (opts.description !== undefined) body.description = opts.description.trim().slice(0, 300)
  const phone = kind === 'app' || toolkit ? { phone: false } : { phone: true, phoneOptOut: false }
  const first = { listed: false, remix: Boolean(opts.remix), ...phone, ...(ready.described && !body.description ? { description: ready.described } : {}) }
  if (!before?.slug) Object.assign(body, first)
  else Object.assign(body, opts.remix ? { remix: true } : {}, before.kind && kind !== before.kind ? phone : {})

  // Not tried twice for a new share: an answer lost on the way would leave a second one behind.
  let share = await call('/share/start', body, key, { tries: before?.slug ? 3 : 1, timeout: 60_000 })
  const updated = share.slug === before?.slug
  // Another account's link, or one taken down: the server made a new one, which needs the first-time choices.
  if (before?.slug && !updated) share = await call('/share/start', { ...body, ...first, slug: share.slug }, key, { timeout: 60_000 })
  // In the gallery: when asked for, and for a new link unless the maker said no, now or last time.
  const wanted = chosen ?? (updated ? Boolean(before.toList) : before?.listed !== false)
  const remember = (unfinished) => {
    const named = opts.title?.trim() ? true : Boolean(before?.named)
    const note = {
      slug: share.slug,
      url: share.url,
      at: new Date().toISOString(),
      title,
      // The page's own title too, when --title gave the game another name: it tells this game from the next one.
      ...(named ? { named, pageTitle } : {}),
      folder: place,
      ...(site.page === 'index.html' ? {} : { page: site.page }),
      listed: chosen ?? (before?.listed !== false),
      kind,
      ...(unfinished ? { unfinished, ...(wanted ? { toList: true } : {}) } : {})
    }
    try {
      fs.mkdirSync(path.dirname(memory), { recursive: true })
      fs.writeFileSync(memory, JSON.stringify(note, null, 2) + '\n')
    } catch (err) {
      ready.warnings.push(`Could not write ${memory} (${err.code}), so the next run will make a new link.`)
    }
  }
  // Written before the upload too: stopped half way, the next run finishes this link.
  remember(true)
  if (before?.slug && !updated) ready.warnings.push('The link kept in this project is not on this account, so it got a new link.')

  const { missing, why } = await upload(share, files)
  if (missing.length) {
    const what = `${count(missing.length, 'file')} did not upload (${some(missing)}; ${why}), so ${share.url} will not work properly yet.${wanted && !(updated && !before.toList) ? ' It is not in the gallery yet either.' : ''}`
    throw new Problem('upload', what, 'Check the connection and run the same command again: it finishes the same link.', missing)
  }
  let inGallery = wanted ? true : updated && chosen === undefined ? undefined : false
  if (wanted) {
    try {
      await call('/share/list', { slug: share.slug, listed: true }, key)
    } catch (err) {
      inGallery = false
      ready.warnings.push(`It opens by its link, but could not be put in the gallery (${err.message}). Run the same command again to finish that.`)
    }
  }
  remember(wanted && !inGallery)
  say('Checking that it opens...')
  const status = await checkShare(share.slug)

  for (const w of ready.warnings.slice(told)) say(`Note: ${w}`)
  say()
  if (status === 'held') say("Uploaded, but not open to players yet: Mirg's automatic check wants a person at Mirg to look at it first. If they approve it, the link starts working:")
  else if (status === 'hidden') say('Uploaded, but Mirg has taken this link down, so players cannot open it:')
  else if (status === 'checking') say("Uploaded. Mirg's automatic check has not answered yet, so open the link to see that it plays:")
  else say(`${updated ? 'Updated' : 'Published'}. Anyone can open it now:`)
  if (!json) say(share.url)
  else write(1, JSON.stringify({ ok: true, status, url: share.url, slug: share.slug, title, updated, ...(inGallery === undefined ? {} : { listed: inGallery }), handle, files: files.length, bytes: ready.bytes, ...(site.only ? { onlyMentioned: true } : {}), leftOut: ready.left.slice(0, 100), warnings: ready.warnings }) + '\n')
}

async function main() {
  const argv = process.argv.slice(2)
  json = argv.includes('--json')
  const opts = options(argv)
  if (opts.help) return write(1, HELP)
  if (opts.logout) {
    fs.rmSync(keyFile(), { force: true })
    return json ? write(1, '{"ok":true,"status":"logged_out"}\n') : say('Done. This computer no longer has a key for Mirg.')
  }
  if (opts['start-link']) {
    const { handle } = await connect(opts)
    return json ? write(1, JSON.stringify({ ok: true, status: 'connected', handle }) + '\n') : say(`This computer is connected to Mirg${as(handle)}. Run the command again without --start-link to publish.`)
  }
  await publish(opts)
}

try {
  if (Number(process.versions.node.split('.')[0]) < 18) throw new Problem('node', `This needs Node 18 or newer, and this is ${process.version}.`, 'Get it at https://nodejs.org')
  await main()
} catch (err) {
  // The exit code is set, not forced, so everything printed gets out first.
  if (err instanceof NeedsPerson) {
    process.exitCode = 2
    if (json) write(1, JSON.stringify({ ok: false, status: 'needs_approval', message: err.message, ...(err.link ? { url: err.link.url, code: err.link.code, expiresIn: Math.round((err.link.expiresAt - Date.now()) / 1000) } : {}) }) + '\n')
    else say(err.message)
  } else {
    process.exitCode = 1
    const known = err instanceof Problem
    const problem = { type: known ? err.type : 'unexpected', message: known ? err.message : `Something went wrong: ${err?.message ?? err}`, fix: known ? err.fix : '', files: known ? err.files : [] }
    if (json) write(1, JSON.stringify({ ok: false, status: 'problem', ...problem }) + '\n')
    else write(2, plain(`\n${problem.message}\n${problem.fix ? problem.fix + '\n' : ''}`))
  }
}
