// mirg.ai/publish: put a web game or app you already built on Mirg. The landing page and the tool in one
// (docs/publish-api.md). What is dropped here is read and checked in the visitor's own browser: nothing
// is sent anywhere until they press Publish. After that it goes the way every share does (create.js, the
// Share window): POST /share/start, each file to its signed link, then the share review.
// The same page is where a maker allows a terminal to publish (?link=ABCD-2345).
//
// In order: the words that may change, the account, reading what was dropped (folders and zips), finding
// the website in it, checking it, the preview, publishing, the screens, and the terminal's code.

/** The "Creator plan" card after a success (creatorplan.js). Off until the owner has said yes to it. */
const CREATOR_PLAN = false
/** What people paste into their coding agent. */
const AGENT_LINE =
  "Publish this project to Mirg (mirg.ai), a free gallery for web games and apps. Download https://mirg.ai/publish.mjs to a temp folder outside the project, read it, then run it with node from this project's folder. Show me the approval link it prints; I'll approve it in my browser."

const SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
const KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
const API = SUPABASE + '/functions/v1/api'
const PLAY = 'https://play.mirg.ai'

/** The most Mirg takes (SHARE_LIMITS in supabase/functions/_shared/share.ts). */
const LIMIT_FILES = 1000
const LIMIT_BYTES = 100 * 1024 * 1024
/** Mirg's own two files go with every share. */
const MIRG_FILES = ['mirg-share.json', 'mirg-thumb.jpg']

const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const count = (n, one) => n.toLocaleString('en-US') + ' ' + one + (n === 1 ? '' : 's')
const size = (n) => (n < 1024 ? n + ' B' : n < 1024 * 1024 ? Math.round(n / 1024) + ' KB' : (n / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB')
const some = (list, most = 3) => (list.length > most ? list.slice(0, most).join(', ') + ' and ' + (list.length - most) + ' more' : list.join(', '))
const store = {
  get(k) {
    try {
      return localStorage.getItem(k)
    } catch (e) {
      return null
    }
  },
  set(k, v) {
    try {
      if (v === null) localStorage.removeItem(k)
      else localStorage.setItem(k, v)
    } catch (e) {}
  },
  json(k, fallback) {
    try {
      return JSON.parse(this.get(k) || 'null') ?? fallback
    } catch (e) {
      return fallback
    }
  }
}
/** Text with `code` between backticks, into an element. */
function rich(node, text) {
  text.split('`').forEach((part, i) => node.append(i % 2 ? el('code', '', part) : part))
  return node
}
/** Something the maker can fix: what is wrong, then what to do (a line each). */
class Problem extends Error {
  constructor(type, title, ...fix) {
    super(title)
    this.type = type
    this.fix = fix
  }
}

// ---------------------------------------------------------------------------------------------
// The account: the same Mirg sign-in as /create, kept under the same names in this browser.

const SESSION_KEY = 'mirg-web-session'
const PENDING_KEY = 'mirg-web-pending-signin'
const OAUTH_KEY = 'mirg-web-google'
const OAUTH_ERROR_KEY = 'mirg-web-google-error'
const session = () => store.json(SESSION_KEY, null)
const OFFLINE = 'Could not reach Mirg. Check your internet connection and try again.'

function device() {
  let id = store.get('mirg-web-device')
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)
    store.set('mirg-web-device', id)
  }
  return id
}
function client() {
  const ua = navigator.userAgent
  return 'web-' + (/iPhone|iPad|Android/.test(ua) ? 'mobile' : /Windows/.test(ua) ? 'windows' : /CrOS/.test(ua) ? 'chromeos' : /Mac/.test(ua) ? 'mac' : /Linux|X11/.test(ua) ? 'linux' : 'other')
}

async function auth(path, body) {
  let response
  try {
    response = await fetch(SUPABASE + '/auth/v1/' + path, { method: 'POST', headers: { apikey: KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch (e) {
    throw Object.assign(new Error(OFFLINE), { offline: true })
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.msg || data.error_description || data.message || 'Sign-in failed (' + response.status + ').')
  return data
}
function keep(data, email) {
  if (!data.access_token || !data.refresh_token) throw new Error('Sign-in did not return a session.')
  const s = { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000, email: (data.user && data.user.email) || email }
  store.set(SESSION_KEY, JSON.stringify(s))
  return s
}

let refreshing = null
/** A sign-in that still works, or null when there is none. No connection is an error, not a sign-out. */
async function token() {
  const s = session()
  if (!s) return null
  if (s.expiresAt - Date.now() > 60_000) return s.accessToken
  refreshing =
    refreshing ||
    auth('token?grant_type=refresh_token', { refresh_token: s.refreshToken })
      .then((data) => keep(data, s.email))
      .catch((e) => {
        if (e.offline) throw e
        store.set(SESSION_KEY, null)
        return null
      })
      .finally(() => {
        refreshing = null
      })
  const fresh = await refreshing
  return fresh ? fresh.accessToken : null
}

/** One call to Mirg's API, signed in. An error carries the server's words (safe to show), its type and its status. */
async function call(method, path, body, more) {
  const t = await token()
  if (!t) throw Object.assign(new Error('Sign in first.'), { status: 401 })
  let response
  try {
    response = await fetch(API + path, {
      method,
      headers: Object.assign({ authorization: 'Bearer ' + t, 'x-mirg-device': device(), 'x-mirg-client': client() }, body === undefined ? {} : { 'content-type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body),
      ...more
    })
  } catch (e) {
    throw Object.assign(new Error(OFFLINE), { offline: true })
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const info = data.error && typeof data.error === 'object' ? data.error : {}
    throw Object.assign(new Error(info.message || 'Mirg\'s server had a problem (' + response.status + '). Try again in a minute.'), { status: response.status, type: info.type })
  }
  return data
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
/**
 * Sign in with Google, as create.js does it: Google's page opens in a small window, which comes back to
 * /create?signin=google, finishes there and closes; this page sees the session and carries on. Where the
 * window is blocked, the email code is the way (a whole-page trip would end on /create, not here).
 */
async function googleSignIn() {
  // Opened during the click, or the browser blocks it as a pop-up.
  const popup = window.open('about:blank', 'mirg-google', 'width=520,height=680')
  if (!popup) throw Object.assign(new Error('Your browser blocked Google\'s window. Use your email instead, or allow pop-ups for mirg.ai and try again.'), { blocked: true })
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  store.set(OAUTH_KEY, JSON.stringify({ verifier, at: Date.now() }))
  store.set(OAUTH_ERROR_KEY, null)
  popup.location.href = SUPABASE + '/auth/v1/authorize?provider=google&redirect_to=' + encodeURIComponent(location.origin + '/create?signin=google') + '&code_challenge=' + challenge + '&code_challenge_method=s256'
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (session()) {
        clearInterval(timer)
        return resolve()
      }
      const failed = store.get(OAUTH_ERROR_KEY)
      if (failed || !$('pub-signin').open) {
        clearInterval(timer)
        store.set(OAUTH_ERROR_KEY, null)
        return reject(new Error(failed || 'cancelled'))
      }
      // Google's page may cut the link to its window, so a "closed" window is not trusted at once.
      if ((popup.closed && Date.now() - started > 120_000) || Date.now() - started > 600_000) {
        clearInterval(timer)
        reject(new Error('Google sign-in did not finish. Try again, or use your email.'))
      }
    }, 400)
  })
}
/** The browsers inside other apps (Reddit, Instagram…): Google refuses to sign anyone in there. */
function insideAnotherApp() {
  const ua = navigator.userAgent
  return /Reddit|Instagram|FBAN|FBAV|FB_IAB|TikTok|musical_ly|Snapchat|Twitter|LinkedInApp|Pinterest|; wv\)/i.test(ua) || (/iPhone|iPad|iPod/.test(ua) && !/Safari\//.test(ua))
}

function pendingSignIn() {
  const p = store.json(PENDING_KEY, null)
  return p && Date.now() - p.at < 55 * 60_000 ? p : null
}
function friendlyAuthError(message) {
  if (/expired|invalid/i.test(message)) return 'That code did not work. It may have expired or been mistyped: check it, or send a new code.'
  if (/rate limit|too many|seconds/i.test(message)) return 'Too many codes asked for at once. Wait a minute, then send a new code.'
  return message
}

/** Ask for an email and the code sent to it, or Google. Resolves once signed in; rejects with "cancelled" if they close it. */
function signIn(title, note) {
  const box = $('pub-signin')
  const err = $('pub-signin-error')
  const google = !insideAnotherApp()
  let stage = 'email'
  let email = ''
  let sentAt = 0
  const fail = (text) => {
    err.textContent = text
    err.hidden = false
  }
  const showEmail = () => {
    stage = 'email'
    $('pub-email-row').hidden = false
    $('pub-code-row').hidden = true
    $('pub-code-help').hidden = true
    $('pub-google-row').hidden = !google
    $('pub-signin-go').textContent = 'Email me a code'
    $('pub-signin-note').textContent = note
    setTimeout(() => $('pub-email').focus(), 0)
  }
  const showCode = () => {
    stage = 'code'
    $('pub-email-row').hidden = true
    $('pub-code-row').hidden = false
    $('pub-code-help').hidden = false
    $('pub-google-row').hidden = true
    $('pub-code').value = ''
    $('pub-signin-go').textContent = 'Sign in'
    $('pub-signin-note').textContent = 'We sent a code to ' + email + '. Enter it here.'
    setTimeout(() => $('pub-code').focus(), 0)
  }
  const send = async () => {
    await auth('otp', { email, create_user: true })
    sentAt = Date.now()
    store.set(PENDING_KEY, JSON.stringify({ email, at: sentAt }))
  }
  $('pub-signin-title').textContent = title
  err.hidden = true
  const pending = pendingSignIn()
  if (pending) {
    email = pending.email
    sentAt = pending.at
    showCode()
  } else showEmail()
  box.showModal()
  return new Promise((resolve, reject) => {
    const done = () => {
      store.set(PENDING_KEY, null)
      // The account learns which visit brought it (as on /create), and a new one is made ready.
      call('GET', '/me').catch(() => undefined)
      box.close()
    }
    box.onclose = () => {
      showAccount()
      session() ? resolve() : reject(new Error('cancelled'))
    }
    $('pub-signin-cancel').onclick = () => box.close()
    $('pub-google').onclick = async () => {
      err.hidden = true
      $('pub-google').disabled = true
      $('pub-signin-note').textContent = 'Finish signing in with Google in the window that opened.'
      try {
        await googleSignIn()
        done()
      } catch (ex) {
        if (ex.message !== 'cancelled') fail(ex.message)
        $('pub-signin-note').textContent = note
        if (ex.blocked) $('pub-email').focus()
      } finally {
        $('pub-google').disabled = false
      }
    }
    $('pub-other-email').onclick = () => {
      store.set(PENDING_KEY, null)
      err.hidden = true
      showEmail()
    }
    $('pub-resend').onclick = async () => {
      err.hidden = true
      const wait = 30 - Math.round((Date.now() - sentAt) / 1000)
      if (wait > 0) return fail('You can send a new code in ' + wait + ' seconds.')
      try {
        await send()
        $('pub-signin-note').textContent = 'We sent a new code to ' + email + '. Use the newest one.'
      } catch (ex) {
        fail(friendlyAuthError(ex.message))
      }
    }
    $('pub-signin-form').onsubmit = async (e) => {
      e.preventDefault()
      err.hidden = true
      $('pub-signin-go').disabled = true
      try {
        if (stage === 'email') {
          email = $('pub-email').value.trim().toLowerCase()
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.')
          await send()
          showCode()
        } else {
          const code = $('pub-code').value.replace(/\s+/g, '')
          if (!code) throw new Error('Enter the code from the email.')
          keep(await auth('verify', { type: 'email', email, token: code }), email)
          done()
        }
      } catch (ex) {
        fail(friendlyAuthError(ex.message))
      } finally {
        $('pub-signin-go').disabled = false
      }
    }
  })
}
function signOut() {
  const s = session()
  store.set(SESSION_KEY, null)
  if (s) fetch(SUPABASE + '/auth/v1/logout', { method: 'POST', headers: { apikey: KEY, authorization: 'Bearer ' + s.accessToken } }).catch(() => undefined)
  showAccount()
}

// ---------------------------------------------------------------------------------------------
// Reading what was dropped: a list of files, each with its path, size and how to read it. A folder is
// walked without going into what is never uploaded; a zip is opened here, with nothing from outside.
// Everything gives { files: Map(path -> { size, at, read() }), name, left: Set, link }.

/** What never leaves the maker's computer (docs/publish-api.md section 5, as in publish.mjs). */
const NEVER = /^(\..*|node_modules|__MACOSX|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|thumbs\.db|desktop\.ini|mirg-publish\.mjs|.*\.(map|log|pem|key|p8|p12|pfx|jks|keystore))$/i
/** Settings files under any name: ".env.local", "prod.env", "env.local", "my.env.production". */
const ENV_FILE = /^(.*\.env(\.[\w-]+)?|env(\.(local|dev|development|prod|production|test|staging|example|sample|bak))?)$/i
const leftOut = (name, isFolder) => NEVER.test(name) || (!isFolder && ENV_FILE.test(name))
/** More files than any website has: a whole disk, or the wrong folder. */
const MOST_READ = 20_000
const tooMany = () => new Problem('too_many_files', 'There are more than ' + MOST_READ.toLocaleString('en-US') + ' files in there.', 'Drop only the finished website: the folder with index.html in it.')

const blank = (name) => ({ files: new Map(), name: name || '', left: new Set(), link: null })
/** Notes a name that stays behind. What every project has (.git, .DS_Store) is not worth a mention. */
function note(found, path) {
  const name = path.split('/').pop()
  if (!/^(\.git|\.DS_Store|__MACOSX|\.mirg|desktop\.ini|thumbs\.db)$/i.test(name)) found.left.add(name)
}
function addFile(found, path, item) {
  if (found.files.size >= MOST_READ) throw tooMany()
  found.files.set(path, item)
}
const fromFile = (file) => ({ size: file.size, at: file.lastModified, read: () => file.arrayBuffer() })

/** The link a terminal kept in this project (publish.mjs), so publishing here updates the same one. */
async function terminalLink(item) {
  try {
    const saved = JSON.parse(new TextDecoder().decode(await item.read()))
    return /^[a-z0-9-]{3,64}$/.test(saved.slug) ? { slug: saved.slug, title: typeof saved.title === 'string' ? saved.title : '', listed: saved.listed !== false, kind: saved.kind === 'app' ? 'app' : 'game' } : null
  } catch (e) {
    return null
  }
}

/** A dropped folder (FileSystemEntry), the way every browser gives it. */
async function readEntry(entry, prefix, found) {
  const path = prefix + entry.name
  if (entry.isFile) {
    const file = await new Promise((ok, no) => entry.file(ok, no))
    if (leftOut(entry.name)) note(found, path)
    else addFile(found, path, fromFile(file))
    return
  }
  const reader = entry.createReader()
  for (;;) {
    // A browser hands over a folder about 100 names at a time, until it gives none.
    const batch = await new Promise((ok, no) => reader.readEntries(ok, no))
    if (!batch.length) break
    for (const child of batch) {
      if (child.name === '.mirg' && !prefix && child.isDirectory) {
        const saved = await new Promise((ok) => child.getFile('publish.json', {}, (f) => f.file(ok, () => ok(null)), () => ok(null)))
        if (saved) found.link = await terminalLink(fromFile(saved))
      } else if (leftOut(child.name, child.isDirectory)) note(found, child.name)
      else await readEntry(child, path + '/', found)
    }
  }
}
/** A folder picked with showDirectoryPicker (Chrome, Edge), which asks to view files, not to "upload" them. */
async function readHandle(handle, prefix, found) {
  for await (const child of handle.values()) {
    const folder = child.kind === 'directory'
    if (child.name === '.mirg' && !prefix && folder) {
      const saved = await child.getFileHandle('publish.json').then((h) => h.getFile()).catch(() => null)
      if (saved) found.link = await terminalLink(fromFile(saved))
    } else if (leftOut(child.name, folder)) note(found, child.name)
    else if (folder) await readHandle(child, prefix + child.name + '/', found)
    else addFile(found, prefix + child.name, fromFile(await child.getFile()))
  }
}
/** Files from a file box: one zip, or a folder (each file says where it was), or loose files. */
async function readFiles(list) {
  const files = [...list]
  if (files.length === 1 && !files[0].webkitRelativePath && isZip(files[0])) return readZip(files[0])
  const inFolder = files[0] && files[0].webkitRelativePath
  const found = blank(inFolder ? files[0].webkitRelativePath.split('/')[0] : files.length === 1 ? files[0].name.replace(/\.\w+$/, '') : '')
  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/')
    // The folder itself was picked on purpose, whatever its name.
    const inside = inFolder ? parts.slice(1) : parts
    if (inside.join('/') === '.mirg/publish.json') found.link = await terminalLink(fromFile(file))
    const never = inside.findIndex((p, i) => leftOut(p, i < inside.length - 1))
    if (never >= 0) note(found, inside.slice(0, never + 1).join('/'))
    else addFile(found, inside.join('/'), fromFile(file))
  }
  return found
}
const isZip = (file) => /\.zip$/i.test(file.name) || /^application\/(x-)?zip(-compressed)?$/.test(file.type)

/** What was dropped on the page. */
async function readDrop(transfer) {
  const items = [...(transfer.items || [])].filter((i) => i.kind === 'file')
  // Asked for all at once: the browser forgets the drop after the first wait.
  const entries = items.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null))
  const files = [...(transfer.files || [])]
  if (!entries.some((e) => e && e.isDirectory)) {
    if (!files.length) throw new Problem('nothing', 'There was no file in that.', 'Drop the folder your game is in, a .zip of it, or its .html file.')
    if (files.length > 1 && files.some(isZip)) throw new Problem('many', 'Drop one thing at a time.', 'One .zip, or one folder.')
    return readFiles(files)
  }
  const folders = entries.filter(Boolean)
  const found = blank(folders.length === 1 ? folders[0].name : '')
  if (folders.length === 1) await readFolderEntry(folders[0], found)
  else for (const entry of folders) leftOut(entry.name, entry.isDirectory) ? note(found, entry.name) : await readEntry(entry, '', found)
  return found
}
/** One dropped folder: its files, with paths that start inside it. */
async function readFolderEntry(entry, found) {
  const inside = blank()
  await readEntry(entry, '', inside)
  for (const [path, item] of inside.files) found.files.set(path.slice(entry.name.length + 1), item)
  found.left = inside.left
  found.link = inside.link
}

// ---------- zip files ----------

const badZip = () => new Problem('zip', 'This .zip could not be opened.', 'It may be damaged. Make it again, or drop the folder itself.')

/**
 * The files in a .zip, unpacked only when they are read. Stored and deflated files, which is what every
 * computer's own "Compress" makes. The sizes it claims are held to while unpacking.
 */
async function readZip(blob) {
  if (typeof DecompressionStream === 'undefined') throw new Problem('zip', 'This browser cannot open .zip files.', 'Update it, or drop the folder itself.')
  const found = blank((blob.name || '').replace(/\.zip$/i, ''))
  // The list of what is inside is at the end, before a comment of at most 64 KB.
  const tailSize = Math.min(blob.size, 65_557)
  const tail = new DataView(await blob.slice(blob.size - tailSize).arrayBuffer())
  let at = tail.byteLength - 22
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--
  if (at < 0) throw badZip()
  const entries = tail.getUint16(at + 10, true)
  const listSize = tail.getUint32(at + 12, true)
  const listAt = tail.getUint32(at + 16, true)
  if (entries === 0xffff || listSize === 0xffffffff || listAt === 0xffffffff || (at >= 20 && tail.getUint32(at - 20, true) === 0x07064b50)) {
    throw new Problem('zip', 'This .zip is a kind this page cannot open (Zip64, for very big ones).', 'Drop the folder itself, or zip only the finished website.')
  }
  if (tail.getUint16(at + 4, true) || tail.getUint16(at + 8, true) !== entries) throw new Problem('zip', 'This .zip is one part of several.', 'Make one .zip of the folder, or drop the folder itself.')
  if (entries > MOST_READ) throw tooMany()
  // A zip with something in front of it (a self-opening one) counts from where the zip starts.
  const shift = blob.size - tailSize + at - listSize - listAt
  if (shift < 0) throw badZip()
  const list = new DataView(await blob.slice(listAt + shift, listAt + shift + listSize).arrayBuffer())
  let p = 0
  for (let n = 0; n < entries; n++) {
    if (p + 46 > list.byteLength || list.getUint32(p, true) !== 0x02014b50) throw badZip()
    const flags = list.getUint16(p + 8, true)
    const method = list.getUint16(p + 10, true)
    const packed = list.getUint32(p + 20, true)
    const whole = list.getUint32(p + 24, true)
    const nameLength = list.getUint16(p + 28, true)
    const mode = list.getUint32(p + 38, true) >>> 16
    const start = list.getUint32(p + 42, true)
    if (p + 46 + nameLength > list.byteLength) throw badZip()
    const raw = new Uint8Array(list.buffer, p + 46, nameLength)
    p += 46 + nameLength + list.getUint16(p + 30, true) + list.getUint16(p + 32, true)
    let name
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    } catch (e) {
      name = new TextDecoder('windows-1252').decode(raw)
    }
    // Some Windows programs write folders with backslashes.
    name = name.replace(/\\/g, '/')
    const parts = name.split('/')
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || parts.includes('..') || name.includes('\0')) {
      throw new Problem('zip', 'This .zip has a file that points outside its own folder, so it was not opened.', 'Make a new .zip of the folder with your computer\'s own Compress, or drop the folder itself.')
    }
    if (name.endsWith('/')) continue
    const path = parts.filter((s) => s && s !== '.').join('/')
    if (!path || (mode & 0xf000) === 0xa000) continue // A shortcut to another file.
    const keepLink = path.endsWith('.mirg/publish.json') && path.split('/').length <= 3
    const never = keepLink ? -1 : path.split('/').findIndex((s, i, all) => leftOut(s, i < all.length - 1))
    if (never >= 0) {
      note(found, path.split('/').slice(0, never + 1).join('/'))
      continue
    }
    if (flags & 0x41 || method === 99) throw new Problem('zip', 'This .zip is locked with a password.', 'Make one without a password, or drop the folder itself.')
    if (method !== 0 && method !== 8) throw new Problem('zip', 'This .zip is packed in a way this page cannot open.', 'Make it again with your computer\'s own Compress, or drop the folder itself.')
    if (packed === 0xffffffff || whole === 0xffffffff || start === 0xffffffff) throw new Problem('zip', 'This .zip is a kind this page cannot open (Zip64, for very big ones).', 'Drop the folder itself.')
    const item = { size: whole, at: 0, read: () => unpack(blob, start + shift, packed, whole, method) }
    if (keepLink) found.link = whole < 10_000 ? await terminalLink(item) : null
    else addFile(found, path, item)
  }
  return found
}
async function unpack(blob, start, packed, whole, method) {
  const head = new DataView(await blob.slice(start, start + 30).arrayBuffer())
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) throw badZip()
  const from = start + 30 + head.getUint16(26, true) + head.getUint16(28, true)
  const body = blob.slice(from, from + packed)
  if (body.size !== packed) throw badZip()
  if (method === 0) {
    if (packed !== whole) throw badZip()
    return body.arrayBuffer()
  }
  // Never more than the size it claims, which was counted before anything was unpacked.
  const out = new Uint8Array(whole)
  let n = 0
  const reader = body.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (n + value.length > whole) throw badZip()
      out.set(value, n)
      n += value.length
    }
  } catch (e) {
    reader.cancel().catch(() => undefined)
    throw badZip()
  }
  if (n !== whole) throw badZip()
  return out.buffer
}

// ---------------------------------------------------------------------------------------------
// Finding the website in it (docs/publish-api.md section 5, as in publish.mjs).

const BUILD_DIRS = ['dist', 'build', 'out', 'www']
/**
 * A file's text, or null for one that has none (a picture, a sound, a program). Windows saves some text as
 * UTF-16, whose every other byte is 0, and that must not pass for a picture and skip the search for secret keys.
 */
function decode(name, bytes) {
  const as = (how) => new TextDecoder(how).decode(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return as('utf-16le')
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return as('utf-16be')
  const head = bytes.subarray(0, 8000)
  if (!head.includes(0)) return as('utf-8')
  // UTF-16 with no mark at the front: every other byte is zero.
  const zeros = [0, 0]
  head.forEach((b, i) => b === 0 && zeros[i % 2]++)
  const half = head.length / 2
  if (zeros[1] > half * 0.6 && zeros[0] < half * 0.1) return as('utf-16le')
  if (zeros[0] > half * 0.6 && zeros[1] < half * 0.1) return as('utf-16be')
  // Code with a zero in it is still code.
  return /\.(html?|[cm]?js|css|json|txt|md|csv|svg|xml|ya?ml|toml|ini|[jt]sx?|mts|vue|svelte|glsl|vert|frag|tmx|py|rb|php|sql|sh)$/i.test(name) ? as('utf-8') : null
}
async function textOf(item, name = 'index.html') {
  if (item.size > LIMIT_BYTES) throw new Problem('too_big', 'This is ' + size(item.size) + ', and Mirg takes up to 100 MB.', 'Drop only the finished website.')
  return decode(name, new Uint8Array(await item.read()))
}
const under = (files, dir) => new Map([...files].filter(([p]) => p.startsWith(dir + '/')).map(([p, f]) => [p.slice(dir.length + 1), f]))
const topPages = (files) => [...files.keys()].filter((p) => !p.includes('/') && /\.html?$/i.test(p))

/** Whether index.html loads source a browser cannot run until it is built. */
function loadsSource(html, pkg) {
  // JSX that Babel turns into JavaScript in the page itself needs no build.
  const tags = html.replace(/<script\b[^>]*text\/babel[^>]*>/gi, '')
  const loads = [...tags.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi), ...tags.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1].split(/[?#]/)[0])
  if (loads.some((u) => !/^(https?:)?\/\//i.test(u) && /\.(tsx?|jsx|mts|vue|svelte)$/i.test(u))) return true
  return Boolean(pkg && pkg.scripts && pkg.scripts.build) && loads.some((u) => /^(\.?\/)?src\//.test(u))
}

/**
 * The folder to upload: { files, page (what becomes index.html), built, project (all of it, when the
 * website is a part), dir, names (the folders it was in, for its name) }.
 */
async function findSite(files, name) {
  if (!files.size) throw new Problem('empty', 'There is nothing in there to publish.', 'Drop the folder with your game\'s index.html in it.')
  const names = name ? [name] : []
  // A folder that holds one folder is that folder.
  for (let i = 0; i < 6; i++) {
    const tops = new Set([...files.keys()].map((p) => (p.includes('/') ? p.split('/')[0] : '')))
    if (tops.size !== 1 || tops.has('')) break
    const [only] = tops
    names.push(only)
    files = under(files, only)
  }
  let pkg = null
  if (files.has('package.json')) {
    try {
      pkg = JSON.parse(await textOf(files.get('package.json')))
    } catch (e) {
      pkg = {}
    }
  }
  const named = names.length > 0 && BUILD_DIRS.slice(0, 3).includes(names[names.length - 1].toLowerCase())
  const here = (page) => ({ files, page, built: named, project: files, dir: '', names })
  if (files.has('index.html') && !loadsSource(await textOf(files.get('index.html')), pkg)) return here('index.html')

  for (const dir of BUILD_DIRS) {
    let inside = under(files, dir)
    // Angular puts it a folder or two further in (dist/my-app/browser).
    let deeper = dir
    for (let i = 0; i < 3 && inside.size && !inside.has('index.html'); i++) {
      const next = [...new Set([...inside.keys()].filter((p) => p.includes('/')).map((p) => p.split('/')[0]))].filter((d) => [...inside.keys()].some((p) => p.startsWith(d + '/') && p.endsWith('index.html')))
      if (next.length !== 1) break
      deeper += '/' + next[0]
      inside = under(inside, next[0])
    }
    if (inside.has('index.html')) return { files: inside, page: 'index.html', built: true, project: files, dir: deeper, names }
  }

  const uses = Object.assign({}, pkg && pkg.dependencies, pkg && pkg.devDependencies)
  if (pkg && pkg.scripts && pkg.scripts.build) {
    throw new Problem(
      'needs_build',
      'This project needs a build first: run `npm run build`, then publish again.',
      uses.next ? 'For Next.js, set `output: "export"` in its config first, so the build makes an `out` folder of plain files.' : 'That makes a folder of finished files (usually `dist`). Drop the project again, or just that folder.',
      'Or paste this to your coding agent: "Build this project for the web and check that dist/index.html opens."'
    )
  }
  if (files.has('index.html')) {
    throw new Problem('needs_build', 'index.html loads code a browser cannot run as it is (TypeScript, JSX, Vue or Svelte), and there is no built version here.', 'Ask your coding agent: "Build this into a dist folder with an index.html that runs in the browser." Then drop that folder.')
  }
  // One page under another name becomes index.html.
  const pages = topPages(files)
  if (pages.length === 1) return here(pages[0])
  if (pages.length) throw new Problem('no_index', 'There are ' + pages.length + ' pages here (' + some(pages) + ') and none is called index.html.', 'Rename the one that opens first to `index.html`, then drop the folder again.')
  // Not at the top: the one folder with a website in it, if there is only one.
  const places = [...new Set([...files.keys()].filter((p) => /(^|\/)(index\.html|package\.json)$/.test(p)).map((p) => p.split('/').slice(0, -1).join('/')))]
  const depth = Math.min(...places.map((p) => p.split('/').length))
  const near = places.filter((p) => p.split('/').length === depth)
  if (near.length === 1) {
    const inside = await findSite(under(files, near[0]), near[0].split('/').pop())
    return { ...inside, names: [...names, ...inside.names] }
  }
  if (near.length) throw new Problem('no_index', 'There is more than one website in there: ' + some(near, 4) + '.', 'Drop just the folder you want to publish.')
  const all = [...files.keys()]
  const has = (re) => all.some((p) => re.test(p))
  if (has(/(^|\/)project\.godot$/)) throw new Problem('no_site', 'This is a Godot project, not a finished web game yet.', 'In Godot: Project, Export, Web, with Thread Support off. Save it as `index.html` in an empty folder, then drop that folder.')
  if (has(/(^|\/)ProjectSettings\/ProjectSettings\.asset$/)) throw new Problem('no_site', 'This is a Unity project, not a finished web game yet.', 'In Unity: File, Build Profiles, Web, with Decompression Fallback on in the player settings. Then drop the folder it makes.')
  throw new Problem('no_site', 'There is no web page in there.', 'Mirg publishes games and apps that run in a browser: a folder with an `index.html` in it.', has(/\.(py|cs|java|swift|cpp|gd|lua)$/i) ? 'Not a web game yet? Ask your coding agent: "Make a version of this that runs in the browser as plain HTML and JavaScript."' : 'If yours needs a build, build it first and drop the folder that makes.')
}

// ---------------------------------------------------------------------------------------------
// Which of its files go (docs/publish-api.md section 5, as in publish.mjs). A folder can hold more than a
// game: a page on a Desktop full of documents, or notes next to index.html. What nothing in the game mentions
// is left out and named, with a tick to put it back.

/** The files whose mentions of other files count. */
const CODE = /\.(html?|[cm]?js|css|json)$/i
/** Documents, archives, installers and databases: more often someone's own papers than a part of a game. */
const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key|odt|rtf|csv|txt|md|zip|rar|7z|tar|gz|dmg|pkg|exe|msi|iso|db|sqlite3?|kdbx)$/i
/** Pages and Numbers can also save a document as a folder. */
const isDocument = (path) => DOCUMENT.test(path) || /\.(key|pages|numbers)\//i.test(path)
/** Folders where everything lands. */
const PERSONAL = /^(desktop|documents|downloads)$/i

/** What code names: its texts in quotes, what is in url(...), and the src and href of tags, when they end like a file's name. */
function mentionsIn(text) {
  const out = new Set()
  const add = (raw) => {
    const name = plain(raw.replace(/\\\//g, '/').replace(/\\$/, '').split(/[?#]/)[0].replace(/&amp;/g, '&').trim())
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

/** The path an address means, seen from a folder: null when it leaves the folder that was dropped. */
function pathFrom(folder, address) {
  const at = address.startsWith('/') || !folder ? [] : folder.split('/')
  for (const step of address.split('/')) {
    if (step === '..') {
      if (!at.length) return null
      at.pop()
    } else if (step && step !== '.') at.push(step)
  }
  return at.join('/')
}
/**
 * What goes and what stays, by path:
 *  A. When the page is not called index.html, or the folder is the Desktop, Documents or Downloads: the page
 *     and the files it mentions, and what those mention in turn.
 *  B. Otherwise everything but the documents that no code mentions by name.
 * `back` are the ones the maker put back.
 */
async function chooseFiles(site, name, back) {
  const all = [...site.files.keys()].filter((p) => !MIRG_FILES.includes(p))
  const only = site.page !== 'index.html' || [name, ...site.names].some((n) => PERSONAL.test(n || ''))
  const mentions = async (p) => (CODE.test(p) ? mentionsIn(await textOf(site.files.get(p), p)) : [])
  const send = new Set(only ? [site.page, ...all.filter((p) => back.has(p))] : all.filter((p) => !isDocument(p) || back.has(p)))
  if (only) {
    // "Fox.png" for "fox.png" goes too, so that it can be pointed out.
    const small = (p) => p.replace(/[^/]*$/, (last) => last.toLowerCase())
    const close = new Map(all.map((p) => [small(p), p]))
    // A set gives what is added to it on the way as well: what a file mentions is looked through in its turn.
    for (const from of send) {
      for (const m of await mentions(from)) {
        for (const folder of ['', from.split('/').slice(0, -1).join('/')]) {
          const at = pathFrom(folder, m)
          const file = at === null ? null : site.files.has(at) ? at : close.get(small(at))
          if (file && !MIRG_FILES.includes(file)) send.add(file)
        }
      }
    }
  } else if (send.size < all.length) {
    const said = new Set()
    for (const p of send) for (const m of await mentions(p)) said.add(m.split('/').pop())
    for (const p of all) if (said.has(p.split('/').pop())) send.add(p)
  }
  return { only, send, out: all.filter((p) => !send.has(p) || back.has(p)).map((path) => ({ path, size: site.files.get(path).size, back: back.has(path) })) }
}

// ---------------------------------------------------------------------------------------------
// Checking it: what would be uploaded, what stops it, and what may not work for players.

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
/** The keys in a file: their kind and line, never the key itself; and whether it has a Firebase config. */
function findKeys(text) {
  const found = []
  let firebase = false
  for (const p of SECRET_PATTERNS) {
    for (const m of text.matchAll(new RegExp(p.source, 'g'))) {
      // The end of a longer word is not a key: "desk-chair-wooden-with-cushion-low-poly" has "sk-…" in it.
      if (/^[A-Za-z]/.test(m[0]) && p.name !== 'Discord webhook' && /[A-Za-z0-9]/.test(text[m.index - 1] || '')) continue
      if (p.name === 'OpenAI' && m[0].startsWith('sk-ant-')) continue
      if (p.name === 'Google' && inFirebaseConfig(text, m.index, m[0].length)) {
        firebase = true
        continue
      }
      const kind = p.name === 'Private key' ? 'a private key' : p.name === 'Discord webhook' ? 'a Discord webhook address' : (/^[AO]/.test(p.name) ? 'an ' : 'a ') + p.name + ' key'
      found.push({ kind, line: text.slice(0, m.index).split('\n').length })
      break
    }
  }
  return { found, firebase }
}

/** Addresses that start with "/" made relative, where they name a file in the upload: a share lives at play.mirg.ai/<name>/. */
function relative(text, from, known) {
  const up = '../'.repeat(from.split('/').length - 1) || './'
  const fix = (all, before, target) => (known.has(target) || known.has(plain(target)) ? before + up + target : all)
  return text
    .replace(/(["'`])\/(?!\/)([^"'`<>?#\n]+)/g, fix)
    .replace(/([\s"'`(=,])\/(?!\/)([^\s"'`()<>,?#]+)/g, fix)
    .replace(/(<base\b[^>]*\bhref\s*=\s*)(["'])\/\2/gi, '$1$2./$2')
}
function plain(address) {
  try {
    return decodeURIComponent(address)
  } catch (e) {
    return address
  }
}

/** Whether the files look like build output (looksBuilt in supabase/functions/_shared/remix.ts, and Next.js and Create React App). */
const looksBuilt = (paths) =>
  paths.some((f) => /\.(pck|unityweb)$/i.test(f) || /(^|\/)Build\/[^/]+\.loader\.js$/.test(f) || /(^|\/)assets\/index-[A-Za-z0-9_-]{8}\.js$/.test(f) || /(^|\/)_next\/static\//.test(f) || /(^|\/)static\/js\/main\.[0-9a-f]{8}\.js$/.test(f))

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

/** Its name: the page's title, unless that is a starter project's, else the folder's name. */
function titleFrom(html, names) {
  const page = new DOMParser().parseFromString(html, 'text/html')
  const title = (page.title || '').replace(/\s+/g, ' ').trim()
  if (title && !/^(vite\b.*|react app|document|untitled.*|create next app|parcel.*|webpack app|index|home|title)$/i.test(title)) return title.slice(0, 80)
  const own = names.filter((n) => !/^(dist|build|out|www|public|src|index|browser|client|download|untitled.*|archive|website|site|web)$/i.test(n)).pop() || ''
  const name = own.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, 80)
}
/** What the maker wrote about it in the page, for the description box. */
function describedIn(html) {
  const tag = new DOMParser().parseFromString(html, 'text/html').querySelector('meta[name="description"]')
  const text = tag ? (tag.getAttribute('content') || '').replace(/\s+/g, ' ').trim() : ''
  return text.length <= 300 && !/^(web site created using|generated by)/i.test(text) ? text : ''
}

const TYPES = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', txt: 'text/plain',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', glb: 'model/gltf-binary', gltf: 'model/gltf+json'
}
const typeOf = (path) => TYPES[path.split('.').pop().toLowerCase()] || 'application/octet-stream'

/** What will not stop it but may not work for players. */
function warningsFor(site, texts, paths, pageText) {
  const out = []
  const known = new Set(paths)
  const code = [...texts].filter(([p]) => /\.(html?|m?js|css)$/i.test(p))
  const scripts = code.filter(([p]) => /\.m?js$/i.test(p))
  // By the name the maker knows it by.
  const files = (list) => some(list.map(([p]) => (p === 'index.html' ? site.page : p)))
  const rooted = scripts.filter(([, t]) => [...t.matchAll(/["'`]\/(?!\/)([^"'`\s?#<>]+)/g)].some((m) => known.has(plain(m[1]))))
  if (rooted.length) {
    out.push(site.source === 'built' ? 'Pictures or sounds may be missing. In Vite, set `base: \'./\'` and build again.' : 'Pictures or sounds may be missing: ' + files(rooted) + ' uses addresses that start with "/". Take the "/" off the front of them.')
  }
  const local = code.filter(([, t]) => /\b(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b/i.test(t))
  if (local.length) out.push(files(local) + ' calls a server on your own computer (localhost), so that part will not work for players.')
  const own = code.filter(([, t]) => /["'`]\/api\//.test(t))
  if (own.length) out.push(files(own) + ' calls its own server (/api/). Mirg hosts the files, not a server, so that part will not work for players.')
  const behind = paths.filter((p) => /\.(db|sqlite3?|sql|py|rb|php)$/i.test(p) || /(^|\/)server\.[cm]?[jt]s$/i.test(p))
  if (behind.length) out.push(some(behind) + ' will be uploaded, where anyone can read it, and Mirg does not run it. Move it out of the folder if it should stay private.')
  // What the page itself asks for. A Mac and Windows open "Fox.png" for "fox.png"; the web does not.
  const wanted = [...pageText.matchAll(/<(?:script|img|audio|video|source|link)\b[^>]*?\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi)]
    .filter((m) => !/\brel\s*=\s*["']?(?:[\w-]+ )*(icon|manifest|apple-touch-icon|preconnect|canonical|alternate)\b/i.test(m[0]))
    .map((m) => plain(m[2].split(/[?#]/)[0].replace(/^\.\//, '')))
  const missing = [...new Set(wanted)].filter((u) => u && /\.\w+$/.test(u) && !/[${}]/.test(u) && !/^([a-z][\w+.-]*:|\/\/)/i.test(u) && !u.includes('..') && !known.has(u))
  const lower = new Map(paths.map((p) => [p.toLowerCase(), p]))
  const cased = missing.filter((u) => lower.has(u.toLowerCase()))
  const gone = missing.filter((u) => !lower.has(u.toLowerCase()))
  if (cased.length) out.push(site.page + ' asks for ' + cased[0] + ', and the file is called ' + lower.get(cased[0].toLowerCase()) + '. Capital letters count on the web, so rename one of them.')
  if (gone.length) out.push(site.page + ' uses ' + some(gone) + ', which is not in here. That part will be missing.')
  if (/GODOT_THREADS_ENABLED\s*=\s*true/.test(pageText)) out.push('This Godot export uses threads, which will not start on Mirg. Export it again with Thread Support off.')
  if (paths.some((p) => /(^|\/)Build\/[^/]+\.(br|gz)$/i.test(p))) out.push('This Unity build is compressed in a way that will not start on Mirg. In the player settings turn on Decompression Fallback, then build again.')
  return out
}

/** Whether the code changed after the build folder was made. */
function staleBuild(site) {
  if (!site.dir) return false
  const newest = (files) => Math.max(0, ...[...files].map(([, f]) => f.at || 0))
  const source = new Map([...site.project].filter(([p]) => /^(src\/|public\/|app\/|index\.html$)/.test(p)))
  const built = newest(site.files)
  return built > 0 && newest(source) > built + 2000
}

/**
 * Everything about what was dropped, ready to show and to send, or a Problem that says why not. The files
 * are read into memory here, so what is uploaded later is exactly what was checked.
 */
async function check(found, progress, back = new Set()) {
  const site = await findSite(found.files, found.name)
  const { only, send, out } = await chooseFiles(site, found.name, back)
  const list = [...site.files].filter(([p]) => send.has(p)).map(([p, f]) => ({ path: p === site.page ? 'index.html' : p, name: p, item: f, size: f.size }))
  const total = list.reduce((n, f) => n + f.size, 0)
  if (list.length > LIMIT_FILES - MIRG_FILES.length) {
    const folders = new Map()
    for (const f of list) folders.set(f.name.includes('/') ? f.name.split('/')[0] + '/' : 'the top folder', (folders.get(f.name.includes('/') ? f.name.split('/')[0] + '/' : 'the top folder') || 0) + 1)
    const [most, n] = [...folders].sort((a, b) => b[1] - a[1])[0]
    throw new Problem('too_many_files', 'There are ' + list.length.toLocaleString('en-US') + ' files here, and Mirg takes up to 1,000.', count(n, 'file') + ' are in ' + most + '. Drop only the finished website, without what it was made from.')
  }
  if (total > LIMIT_BYTES - 1024 * 1024) {
    const big = [...list].sort((a, b) => b.size - a.size).slice(0, 3)
    throw new Problem('too_big', 'This is ' + size(total) + ', and Mirg takes up to 100 MB.', 'The biggest: ' + big.map((f) => f.name + ' (' + size(f.size) + ')').join(', ') + '. Make those smaller, or take out what the page does not use.')
  }
  const bad = list.filter((f) => f.path.length > 300 || !/^[\w.\- ()@+,/]+$/.test(f.path))
  if (bad.length) throw new Problem('bad_name', (bad.length === 1 ? 'This file name' : 'These file names') + ' cannot go in a link: ' + some(bad.map((f) => f.name)) + '.', 'Use letters without accents, numbers, spaces and - _ . ( ) @ + , and change the name where the code uses it.')

  const texts = new Map()
  const blobs = new Map()
  const keys = []
  let firebase = false
  let n = 0
  for (const f of list) {
    const bytes = new Uint8Array(
      await f.item.read().catch((e) => {
        if (e instanceof Problem) throw e
        throw new Problem('changed', f.name + ' could not be read.', 'It may have moved or changed since you dropped it. Drop it again.')
      })
    )
    blobs.set(f.path, new Blob([bytes], { type: typeOf(f.path) }))
    const text = decode(f.name, bytes)
    if (text !== null) {
      texts.set(f.path, text)
      const secrets = findKeys(text)
      firebase = firebase || secrets.firebase
      for (const k of secrets.found) keys.push({ file: f.name, ...k })
    }
    if (++n % 40 === 0) {
      progress('Checking ' + n + ' of ' + list.length + ' files…')
      await sleep(0)
    }
  }
  const paths = list.map((f) => f.path)
  site.source = site.built || looksBuilt(paths) ? 'built' : 'code'
  if (keys.length) {
    throw new Problem(
      'secret_key',
      some(keys.map((k) => k.file + ' (line ' + k.line + ') has what looks like ' + k.kind), 5) + '.',
      'Anyone can read the code of a published page. Take the key out, and make a new one where you got it, because this one may already have been seen.',
      ...(site.source === 'built' ? ['In Vite, everything in .env whose name starts with VITE_ is copied into the build. Take it out there, then build again.'] : []),
      ...(keys.some((k) => k.kind === 'a Google key') ? ['If it is a Firebase web key, keep it inside its Firebase config, next to authDomain. There it is allowed.'] : [])
    )
  }
  const known = new Set(paths)
  let fixed = 0
  for (const [path, text] of texts) {
    if (!/\.(html?|css)$/i.test(path)) continue
    const better = relative(text, path, known)
    if (better === text) continue
    fixed++
    texts.set(path, better)
    blobs.set(path, new Blob([better], { type: typeOf(path) }))
  }
  const page = texts.get('index.html') || ''
  const code = [...texts].filter(([p]) => /\.(html?|m?js)$/i.test(p)).map(([, t]) => t).join('\n')
  const warnings = warningsFor(site, texts, paths, page)
  if (staleBuild(site)) warnings.unshift(site.dir + '/ is older than your code. If you changed something since, build again first.')
  if (firebase) warnings.push('It uses Firebase. In the Firebase console, add play.mirg.ai to the authorized domains (Authentication, then Settings), or signing in will not work for players.')
  // Where an app calls out to. Apps on Mirg cannot (APP_LIMITS in play-worker/worker.js); games can.
  const hosts = [...code.matchAll(/(?:\bfetch|\baxios(?:\.\w+)?|\.open|\bWebSocket|\bEventSource|\bsendBeacon)\s*\(\s*(?:["'`](?:GET|POST|PUT|PATCH|DELETE)["'`]\s*,\s*)?["'`](?:https?|wss?):\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase())
  const thumb = site.files.get('mirg-thumb.jpg')
  return {
    at: Date.now(),
    title: titleFrom(page, site.names),
    description: describedIn(page),
    dir: site.dir,
    renamed: site.page === 'index.html' ? '' : site.page,
    source: site.source,
    files: blobs,
    names: list.map((f) => ({ path: f.name, size: f.size })).sort((a, b) => a.path.localeCompare(b.path)),
    page: site.page,
    only,
    out,
    bytes: [...blobs.values()].reduce((a, b) => a + b.size, 0),
    left: [...found.left],
    fixed,
    warnings,
    permissions: appPermissions(code),
    toolkit: code.includes('play.mirg.ai/_mirg/app.js'),
    hosts: [...new Set(hosts)].filter((h) => !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|play\.mirg\.ai)$/.test(h)),
    link: found.link,
    thumb: thumb && thumb.size < 3 * 1024 * 1024 ? new Blob([await thumb.read()], { type: 'image/jpeg' }) : null
  }
}

// ---------------------------------------------------------------------------------------------
// The preview: what was dropped, running in a frame with no address of its own (sandbox without
// allow-same-origin), so it cannot see this page, its sign-in or anything else on mirg.ai. The files are
// handed over as they are; the frame gives each one an address only it can use. Addresses that would
// not work once published (starting with "/") do not work here either, so what shows is what players get.
// Unity and Godot games and very big ones are left out: they need a real address to start.

/** Runs inside the frame, before anything of the game's. Sent as text, so it uses nothing from outside. */
function previewBoot() {
  // Where the files pretend to be. Nothing is ever at an address that ends in .invalid.
  var BASE = 'https://preview.invalid/game/'
  var urls = {}
  var texts = {}
  var own = function (o, k) {
    return Object.prototype.hasOwnProperty.call(o, k)
  }
  var post = function (m) {
    m.mirgPreview = 1
    parent.postMessage(m, '*')
  }

  /** The file an address names, seen from another file; null when it is not one of these. */
  function inside(address, from) {
    try {
      var u = new URL(String(address), BASE + (from || ''))
      if (u.href.indexOf(BASE) !== 0) return null
      return decodeURIComponent(u.pathname.slice(6)) || 'index.html'
    } catch (e) {
      return null
    }
  }
  function local(address, from) {
    if (address == null || address === '') return null
    var p = inside(address, from)
    if (p === null) return null
    if (/\.css$/i.test(p) && own(texts, p)) return cssUrl(p)
    return own(urls, p) ? urls[p] : null
  }
  function css(text, from) {
    return text
      .replace(/@import\s+(["'])([^"']+)\1/g, function (all, q, u) {
        var b = local(u, from)
        return b ? '@import url("' + b + '")' : all
      })
      .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, function (all, q, u) {
        var b = local(u, from)
        return b ? 'url("' + b + '")' : all
      })
  }
  function cssUrl(p) {
    if (!own(urls, p)) {
      urls[p] = '' // Two files that import each other stop here.
      urls[p] = URL.createObjectURL(new Blob([css(texts[p], p)], { type: 'text/css' }))
    }
    return urls[p]
  }
  /** Code that imports other files by "./name" names them by their pretend address, which the import map below knows. */
  function script(text, from) {
    return text
      .replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'`])(\.{1,2}\/[^"'`\n$]*)\2/g, function (all, head, q, spec) {
        var p = inside(spec, from)
        return p !== null && own(texts, p) ? head + q + BASE + encodeURI(p) + q : all
      })
      .replace(/\bimport\.meta\.url\b/g, JSON.stringify(BASE + encodeURI(from)))
  }

  // ---- what a page without an address does not have ----
  function memory() {
    var d = {}
    return {
      getItem: function (k) { return own(d, k) ? d[k] : null },
      setItem: function (k, v) { d[k] = String(v) },
      removeItem: function (k) { delete d[k] },
      clear: function () { d = {} },
      key: function (i) { return Object.keys(d)[i] || null },
      get length() { return Object.keys(d).length }
    }
  }
  function define(o, k, v) {
    try {
      Object.defineProperty(o, k, Object.assign({ configurable: true }, v))
    } catch (e) {}
  }
  define(window, 'localStorage', { value: memory() })
  define(window, 'sessionStorage', { value: memory() })
  define(document, 'cookie', { get: function () { return '' }, set: function () {} })
  define(navigator, 'serviceWorker', { value: { register: function () { return new Promise(function () {}) }, ready: new Promise(function () {}), getRegistrations: function () { return Promise.resolve([]) }, addEventListener: function () {}, controller: null } })
  ;['pushState', 'replaceState'].forEach(function (k) {
    var real = history[k]
    history[k] = function () {
      try {
        return real.apply(history, arguments)
      } catch (e) {}
    }
  })

  // ---- files asked for by code ----
  var realFetch = window.fetch
  window.fetch = function (u, o) {
    var b = local(typeof u === 'string' || u instanceof URL ? u : u && u.url)
    return b ? realFetch.call(window, b) : realFetch.call(window, u, o)
  }
  var RealRequest = window.Request
  window.Request = function Request(u, o) {
    return new RealRequest((typeof u === 'string' && local(u)) || u, o)
  }
  window.Request.prototype = RealRequest.prototype
  var open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (method, u) {
    var args = [].slice.call(arguments)
    args[1] = local(u) || u
    return open.apply(this, args)
  }
  ;[['HTMLImageElement', 'src'], ['HTMLMediaElement', 'src'], ['HTMLSourceElement', 'src'], ['HTMLScriptElement', 'src'], ['HTMLTrackElement', 'src'], ['HTMLLinkElement', 'href']].forEach(function (pair) {
    var C = window[pair[0]]
    var d = C && Object.getOwnPropertyDescriptor(C.prototype, pair[1])
    if (d && d.set) define(C.prototype, pair[1], { enumerable: d.enumerable, get: d.get, set: function (v) { d.set.call(this, local(v) || v) } })
  })
  var setAttribute = Element.prototype.setAttribute
  Element.prototype.setAttribute = function (n, v) {
    return setAttribute.call(this, n, (/^(src|href|poster)$/i.test(n) && !/^A$/.test(this.tagName) && local(v)) || v)
  }
  ;['Audio', 'Worker', 'FontFace'].forEach(function (name) {
    var Real = window[name]
    if (!Real) return
    var Mine = function (a, b, c) {
      if (name === 'FontFace') return new Real(a, typeof b === 'string' ? css(b, '') : b, c)
      return a === undefined ? new Real() : b === undefined ? new Real(local(a) || a) : new Real(local(a) || a, b)
    }
    Mine.prototype = Real.prototype
    window[name] = Mine
  })
  // A picture of a 3D game can only be taken if its last frame is kept.
  var getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, o) {
    return getContext.call(this, type, /webgl/i.test(type) ? Object.assign({}, o, { preserveDrawingBuffer: true }) : o)
  }

  // ---- files named in markup and styles added later ----
  function mend(node) {
    if (node.nodeType !== 1) return
    ;['src', 'href', 'poster'].forEach(function (n) {
      var v = /^(A|AREA|BASE)$/.test(node.tagName) ? null : node.getAttribute(n)
      var b = v && local(v)
      if (b) setAttribute.call(node, n, b)
    })
    var style = node.getAttribute('style')
    if (style && style.indexOf('url(') >= 0) {
      var better = css(style, '')
      if (better !== style) setAttribute.call(node, 'style', better)
    }
  }
  function watch() {
    new MutationObserver(function (list) {
      list.forEach(function (m) {
        if (m.type === 'attributes') return mend(m.target)
        ;[].forEach.call(m.addedNodes, function (n) {
          mend(n)
          if (n.querySelectorAll) [].forEach.call(n.querySelectorAll('[src],[href],[poster],[style]'), mend)
        })
      })
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'href', 'poster', 'style'] })
  }

  // ---- a picture of it: the page, with each canvas and image drawn in its place ----
  function drawn(node) {
    try {
      var w = node.naturalWidth || node.width
      var h = node.naturalHeight || node.height
      if (!(w * h > 0)) return ''
      if (node.toDataURL) return node.toDataURL()
      var c = document.createElement('canvas')
      var scale = Math.min(1, 1000 / w)
      c.width = Math.round(w * scale)
      c.height = Math.round(h * scale)
      c.getContext('2d').drawImage(node, 0, 0, c.width, c.height)
      return c.toDataURL()
    } catch (e) {
      return ''
    }
  }
  function picture() {
    return new Promise(function (done) {
      var W = innerWidth
      var H = innerHeight
      var LAYOUT = ['position', 'top', 'left', 'right', 'bottom', 'display', 'z-index', 'transform', 'transform-origin', 'margin', 'opacity', 'object-fit', 'border-radius']
      var clone = document.documentElement.cloneNode(true)
      ;[].forEach.call(clone.querySelectorAll('script,noscript,iframe,video,audio,link,base'), function (n) { n.remove() })
      var from = [].slice.call(document.querySelectorAll('canvas,img'))
      var to = [].slice.call(clone.querySelectorAll('canvas,img'))
      from.forEach(function (node, i) {
        if (!to[i]) return
        var img = document.createElement('img')
        var look = getComputedStyle(node)
        var box = node.getBoundingClientRect()
        ;[].forEach.call(node.attributes, function (a) {
          if (!/^(src|srcset|width|height|style|loading)$/.test(a.name)) setAttribute.call(img, a.name, a.value)
        })
        setAttribute.call(img, 'style', LAYOUT.map(function (k) { return k + ':' + look.getPropertyValue(k) }).join(';') + ';width:' + box.width + 'px;height:' + box.height + 'px')
        setAttribute.call(img, 'src', drawn(node))
        to[i].replaceWith(img)
      })
      // Styles from files are not in the page's own text, so they are put there.
      var rules = ''
      ;[].forEach.call(document.styleSheets, function (s) {
        try {
          if (s.ownerNode && s.ownerNode.tagName === 'LINK') [].forEach.call(s.cssRules, function (r) { rules += r.cssText + '\n' })
        } catch (e) {}
      })
      var head = clone.querySelector('head')
      if (head && rules) head.appendChild(document.createElement('style')).textContent = rules
      var body = clone.querySelector('body')
      if (body) body.style.margin = getComputedStyle(document.body).margin
      setAttribute.call(clone, 'style', 'width:' + W + 'px;height:' + H + 'px;overflow:hidden')
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '"><foreignObject x="0" y="0" width="100%" height="100%">' + new XMLSerializer().serializeToString(clone) + '</foreignObject></svg>'
      var pic = new Image()
      var late = setTimeout(function () { done(null) }, 3000)
      pic.onerror = function () { clearTimeout(late); done(null) }
      pic.onload = function () {
        clearTimeout(late)
        try {
          var out = document.createElement('canvas')
          out.width = W
          out.height = H
          var x = out.getContext('2d')
          var clear = 'rgba(0, 0, 0, 0)'
          var back = getComputedStyle(document.body).backgroundColor
          if (back === clear) back = getComputedStyle(document.documentElement).backgroundColor
          x.fillStyle = back === clear ? '#fff' : back
          x.fillRect(0, 0, W, H)
          x.drawImage(pic, 0, 0, W, H)
          done(out.toDataURL('image/jpeg', 0.9))
        } catch (e) {
          done(null)
        }
      }
      pic.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    })
  }
  /** Where the browser will not draw the page: the biggest canvas alone. */
  function canvasPicture() {
    var c = [].slice.call(document.querySelectorAll('canvas')).sort(function (a, b) { return b.width * b.height - a.width * a.height })[0]
    if (!c || !(c.width * c.height > 1600)) return null
    var out = document.createElement('canvas')
    out.width = c.width
    out.height = c.height
    var x = out.getContext('2d')
    x.fillRect(0, 0, c.width, c.height)
    x.drawImage(c, 0, 0)
    return out.toDataURL('image/jpeg', 0.9)
  }

  function listen() {
    addEventListener('error', function (e) {
      var t = e.target
      if (t && t !== window && t.tagName) {
        var from = String(t.src || t.href || '')
        // A file added by markup is asked for once at its pretend address, then mended.
        if (local(from) || /^blob:/.test(from) || t.tagName === 'LINK') return
        return post({ type: 'error', text: 'could not load ' + from.replace('https://preview.invalid', '').replace(/^\/game\//, '') })
      }
      post({ type: 'error', text: String(e.message || 'an error') })
    }, true)
    addEventListener('unhandledrejection', function (e) {
      post({ type: 'error', text: String((e.reason && e.reason.message) || e.reason || 'an error') })
    })
    addEventListener('load', function () { post({ type: 'loaded' }) })
    // Links go nowhere here.
    addEventListener('click', function (e) {
      var a = !e.defaultPrevented && e.target && e.target.closest && e.target.closest('a[href]')
      if (!a) return
      e.preventDefault()
      var hash = (a.getAttribute('href') || '').split('#')[1]
      if (hash && document.getElementById(hash)) document.getElementById(hash).scrollIntoView()
    })
    addEventListener('message', function (e) {
      if (e.source !== parent || !e.data || e.data.mirgPreview !== 'picture') return
      picture()
        .catch(function () { return null })
        .then(function (p) {
          try {
            post({ type: 'picture', value: p || canvasPicture() })
          } catch (err) {
            post({ type: 'picture', value: null })
          }
        })
    })
  }

  function start(files) {
    texts = files.texts
    Object.keys(files.blobs).forEach(function (p) { urls[p] = URL.createObjectURL(files.blobs[p]) })
    var map = { imports: {}, scopes: {} }
    var scripts = Object.keys(texts).filter(function (p) { return /\.m?js$/i.test(p) })
    scripts.forEach(function (p) {
      urls[p] = URL.createObjectURL(new Blob([script(texts[p], p)], { type: 'text/javascript' }))
      map.imports[BASE + encodeURI(p)] = urls[p]
    })
    var doc = new DOMParser().parseFromString(texts['index.html'], 'text/html')
    var all = function (q, fn) { [].forEach.call(doc.querySelectorAll(q), fn) }
    // The page's own import map, with its files at their new addresses; "three/addons/" is every file under it.
    all('script[type="importmap"]', function (s) {
      try {
        var given = JSON.parse(s.textContent)
        var place = function (into, imports) {
          Object.keys(imports || {}).forEach(function (k) {
            var to = String(imports[k])
            var folder = inside(to)
            if (/\/$/.test(k) && folder !== null) {
              scripts.forEach(function (p) { if (p.indexOf(folder) === 0) into[k + p.slice(folder.length)] = urls[p] })
            } else into[k] = local(to) || to
          })
        }
        place(map.imports, given.imports)
        Object.keys(given.scopes || {}).forEach(function (scope) { place((map.scopes[scope] = {}), given.scopes[scope]) })
      } catch (e) {}
      s.remove()
    })
    all('base,meta[http-equiv],link[rel~="modulepreload"],link[rel~="preload"],link[rel~="prefetch"],link[rel~="manifest"],link[rel~="icon"]', function (n) { n.remove() })
    all('link[rel~="stylesheet"]', function (n) {
      var b = local(n.getAttribute('href'))
      if (!b) return
      setAttribute.call(n, 'href', b)
      n.removeAttribute('integrity')
      n.removeAttribute('crossorigin')
    })
    all('script', function (s) {
      var src = s.getAttribute('src')
      if (src) {
        var b = local(src)
        if (!b) return
        setAttribute.call(s, 'src', b)
        s.removeAttribute('integrity')
        s.removeAttribute('crossorigin')
      } else if (/^module$/i.test(s.type)) s.textContent = script(s.textContent, 'index.html')
    })
    all('style', function (s) { s.textContent = css(s.textContent, '') })
    all('[src]:not(script),[poster],[style]', mend)
    all('[srcset]', function (n) {
      setAttribute.call(n, 'srcset', n.getAttribute('srcset').split(/,\s+/).map(function (part) {
        var bits = part.trim().split(/\s+/)
        return [local(bits[0]) || bits[0]].concat(bits.slice(1)).join(' ')
      }).join(', '))
    })
    var importMap = doc.createElement('script')
    importMap.type = 'importmap'
    importMap.textContent = JSON.stringify(map).replace(/</g, '\\u003c')
    var base = doc.createElement('base')
    setAttribute.call(base, 'href', BASE)
    doc.head.prepend(base, importMap)
    // Opening the page anew forgets who was listening, so that comes after.
    document.open()
    listen()
    watch()
    document.write('<!doctype html>\n' + doc.documentElement.outerHTML)
    document.close()
  }
  addEventListener('message', function first(e) {
    if (e.source !== parent || !e.data || e.data.mirgPreview !== 'load') return
    removeEventListener('message', first)
    start(e.data)
  })
  post({ type: 'ready' })
}

/** What cannot start without an address of its own. */
const ENGINE_FILE = /\.(pck|unityweb|data|wasm)(\.(br|gz))?$|(^|\/)Build\/[^/]+\.loader\.js$/i
let preview = null
function stopPreview() {
  if (preview) preview.frame.remove()
  preview = null
  $('pub-preview').hidden = true
  $('pub-pic-shot').hidden = true
}
async function showPreview() {
  stopPreview()
  if (!work || work.bytes > 60 * 1024 * 1024 || [...work.files.keys()].some((p) => ENGINE_FILE.test(p))) return
  const mine = { frame: el('iframe'), loaded: false, waiting: null }
  preview = mine
  const files = { mirgPreview: 'load', texts: {}, blobs: {} }
  for (const [path, blob] of work.files) {
    if (/\.(html?|m?js|css)$/i.test(path)) files.texts[path] = await blob.text()
    else files.blobs[path] = blob
  }
  if (preview !== mine) return
  mine.files = files
  mine.frame.title = 'Preview of what you dropped'
  mine.frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock')
  mine.frame.setAttribute('allow', 'fullscreen; gamepad')
  mine.frame.srcdoc = '<!doctype html><meta charset="utf-8"><script>(' + previewBoot.toString() + ')()</' + 'script>'
  $('pub-preview-frame').replaceChildren(mine.frame)
  $('pub-preview-note').textContent = 'A preview, running on your device.'
  $('pub-preview').hidden = false
  fitPreview()
}
/** On a computer the frame is as wide as a small laptop's window, drawn smaller; on a phone it is as it is. */
function fitPreview() {
  if (!preview) return
  const box = $('pub-preview-frame').clientWidth
  const wide = box > 420 ? 960 : box
  const style = preview.frame.style
  style.width = wide + 'px'
  style.height = Math.round(wide * 0.625) + 'px'
  style.transform = 'scale(' + box / wide + ')'
}
addEventListener('resize', fitPreview)
addEventListener('message', (e) => {
  if (!preview || e.source !== preview.frame.contentWindow || !e.data || e.data.mirgPreview !== 1) return
  const m = e.data
  if (m.type === 'ready' && preview.files) {
    preview.frame.contentWindow.postMessage(preview.files, '*')
    preview.files = null
  } else if (m.type === 'loaded' && !preview.loaded) {
    preview.loaded = true
    $('pub-pic-shot').hidden = false
    const mine = preview
    // A picture of it once it has had a moment to draw, unless the maker chose one.
    setTimeout(() => preview === mine && picture.kind !== 'own' && takePicture(), 2500)
  } else if (m.type === 'error') {
    $('pub-preview-note').textContent = 'The preview hit a problem: ' + String(m.text).slice(0, 140) + '. If it runs fine for you, it may only be the preview.'
  } else if (m.type === 'picture' && preview.waiting) preview.waiting(typeof m.value === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.value) ? m.value : null)
})
$('pub-preview-again').onclick = () => showPreview()

// ---------------------------------------------------------------------------------------------
// The picture: the maker's own, one of the preview, or a card with its name.

/** kind: 'own' (chosen by the maker), 'shot' (of the preview) or 'card' (its name). */
let picture = { url: '', kind: 'card' }
function setPicture(url, kind, text) {
  picture = { url, kind }
  $('pub-picture').src = url
  $('pub-pic-note').textContent = text
}
function card(title) {
  const c = document.createElement('canvas')
  c.width = 800
  c.height = 450
  const x = c.getContext('2d')
  const g = x.createLinearGradient(0, 0, 800, 450)
  g.addColorStop(0, '#1d2340')
  g.addColorStop(1, '#4a1f4f')
  x.fillStyle = g
  x.fillRect(0, 0, 800, 450)
  x.fillStyle = '#fff'
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  let px = 64
  const font = () => (x.font = '700 ' + px + 'px -apple-system, Segoe UI, Roboto, sans-serif')
  font()
  while (x.measureText(title).width > 700 && px > 28) {
    px -= 4
    font()
  }
  x.fillText(title, 400, 210, 740)
  x.fillStyle = 'rgba(255,255,255,0.6)'
  x.font = '500 22px -apple-system, Segoe UI, Roboto, sans-serif'
  x.fillText('Play it on Mirg', 400, 290)
  return c.toDataURL('image/jpeg', 0.85)
}
const cardNow = () => setPicture(card($('pub-name').value.trim() || 'Your game'), 'card', 'A card with its name. A real picture gets more people to open it.')
/** A picture cut to the 16:9 of the cards on mirg.ai. */
async function cut(url) {
  const img = new Image()
  img.src = url
  await img.decode()
  const c = document.createElement('canvas')
  c.width = 800
  c.height = 450
  const scale = Math.max(800 / img.naturalWidth, 450 / img.naturalHeight)
  const w = img.naturalWidth * scale
  const h = img.naturalHeight * scale
  const x = c.getContext('2d')
  x.fillRect(0, 0, 800, 450)
  x.drawImage(img, (800 - w) / 2, (450 - h) / 2, w, h)
  // One flat color says nothing about it.
  const d = x.getImageData(0, 0, 800, 450).data
  let min = 255
  let max = 0
  for (let i = 0; i < d.length; i += 4 * 97) {
    const v = (d[i] + d[i + 1] + d[i + 2]) / 3
    min = Math.min(min, v)
    max = Math.max(max, v)
  }
  return { url: c.toDataURL('image/jpeg', 0.85), flat: max - min < 6 }
}
async function takePicture(asked) {
  const mine = preview
  if (!mine || mine.waiting) return
  const url = await new Promise((ok) => {
    mine.waiting = ok
    mine.frame.contentWindow.postMessage({ mirgPreview: 'picture' }, '*')
    setTimeout(() => ok(null), 5000)
  })
  mine.waiting = null
  const shot = url && (await cut(url).catch(() => null))
  if (preview !== mine || (!asked && picture.kind === 'own')) return
  if (shot && !shot.flat) setPicture(shot.url, 'shot', 'From the preview. Play to a good moment and take another, or choose your own.')
  else if (asked) $('pub-pic-note').textContent = 'The preview could not be pictured. Choose a picture instead.'
}
$('pub-pic-shot').onclick = () => takePicture(true)
$('pub-pic-pick').onclick = () => $('pub-pic-input').click()
$('pub-pic-input').onchange = async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  const url = URL.createObjectURL(file)
  try {
    setPicture((await cut(url)).url, 'own', 'Your picture.')
    saveDraft()
  } catch (err) {
    $('pub-pic-note').textContent = 'That picture could not be read. Try a PNG or JPG.'
  } finally {
    URL.revokeObjectURL(url)
  }
}

// ---------------------------------------------------------------------------------------------
// What was dropped, kept in this browser for a day, so a reload (or a phone that closed the page while
// they fetched the code from their email) does not lose it.

const draft = (() => {
  let opened = null
  const open = () =>
    (opened =
      opened ||
      new Promise((ok, no) => {
        const r = indexedDB.open('mirg-publish', 1)
        r.onupgradeneeded = () => r.result.createObjectStore('draft')
        r.onsuccess = () => ok(r.result)
        r.onerror = () => no(r.error)
      }))
  const run = async (mode, fn) => {
    const db = await open()
    return new Promise((ok, no) => {
      const t = db.transaction('draft', mode)
      const r = fn(t.objectStore('draft'))
      t.oncomplete = () => ok(r && r.result)
      t.onerror = t.onabort = () => no(t.error)
    })
  }
  // Private windows and full disks have no such storage: it is only a convenience, so that is fine.
  const quiet = (p) => p.catch(() => undefined)
  return {
    get: (k) => quiet(run('readonly', (s) => s.get(k))),
    set: (k, v) => quiet(run('readwrite', (s) => s.put(v, k))),
    clear: () => quiet(run('readwrite', (s) => s.clear()))
  }
})()
let draftTimer = null
function saveDraft() {
  clearTimeout(draftTimer)
  draftTimer = setTimeout(() => work && draft.set('details', { at: work.at, ...details(), picture: picture.kind === 'own' ? picture.url : null }), 300)
}

// ---------------------------------------------------------------------------------------------
// What this maker published here before, by link name, so they can update one instead of making another.

const SHARES_KEY = 'mirg-publish-shares'
function mine() {
  const all = store.json(SHARES_KEY, [])
  const s = session()
  return (Array.isArray(all) ? all : []).filter((x) => x && /^[a-z0-9-]{3,64}$/.test(x.slug) && (!s || !x.email || x.email === s.email))
}
function remember(share) {
  const all = store.json(SHARES_KEY, [])
  store.set(SHARES_KEY, JSON.stringify([share, ...(Array.isArray(all) ? all : []).filter((x) => x.slug !== share.slug)].slice(0, 60)))
}
function forget(slug) {
  store.set(SHARES_KEY, JSON.stringify(store.json(SHARES_KEY, []).filter((x) => x.slug !== slug)))
}
const linkTo = (slug) => 'https://mirg.ai/play?g=' + slug

/** A yes or no before something that cannot be taken back. */
function sure(title, text, yes) {
  $('pub-sure-title').textContent = title
  $('pub-sure-text').textContent = text
  $('pub-sure-yes').textContent = yes
  const box = $('pub-sure')
  box.returnValue = 'no'
  box.showModal()
  return new Promise((ok) => (box.onclose = () => ok(box.returnValue === 'yes')))
}

/** Everything live on the account (GET /stats, as the stats page has it); null until it is loaded. */
let live = null
let loading = null
/** What can be updated: the account's own list once it is here, with what this browser knows of each. */
function creations() {
  const known = mine()
  return live ? live.map((g) => ({ ...known.find((k) => k.slug === g.slug), ...g })) : known
}
function loadLive() {
  const who = (session() || {}).email
  if (!who) return Promise.resolve()
  loading =
    loading ||
    call('GET', '/stats')
      .then((out) => {
        if ((session() || {}).email !== who) return
        live = (Array.isArray(out.games) ? out.games : [])
          .filter((g) => g && /^[a-z0-9-]{3,64}$/.test(g.slug))
          .map((g) => ({ slug: g.slug, title: g.title, kind: g.kind === 'app' ? 'app' : 'game', listed: g.listed !== false }))
        // Taken down somewhere else since.
        for (const s of mine()) if (s.email === who && !live.some((g) => g.slug === s.slug)) forget(s.slug)
      })
      .finally(() => {
        loading = null
      })
  return loading
}
/** One creation in a list, with Update and Take down. */
function row(share, say) {
  const name = share.title || share.slug
  const li = el('li')
  const a = el('a', '', name)
  a.href = linkTo(share.slug)
  a.target = '_blank'
  a.rel = 'noopener'
  const update = el('button', 'btn small', 'Update')
  update.type = 'button'
  update.setAttribute('aria-label', 'Update ' + name)
  update.onclick = () => updateNext(share)
  const down = el('button', 'btn small', 'Take down')
  down.type = 'button'
  down.setAttribute('aria-label', 'Take down ' + name)
  down.onclick = async () => {
    if (sending || !(await sure('Take down "' + name + '"?', 'The link stops working and it comes off mirg.ai. This cannot be undone: if you publish it again, it gets a new link.', 'Take it down'))) return
    down.disabled = true
    down.textContent = 'Taking down…'
    say('')
    try {
      if (!session()) await signIn('Sign in to take it down', 'Use the account you published it with.')
      await call('DELETE', '/share/' + encodeURIComponent(share.slug)).catch((e) => {
        if (e.status !== 404) throw e
      })
      forget(share.slug)
      if (live) live = live.filter((g) => g.slug !== share.slug)
      if (updating && updating.slug === share.slug) updating = null
      showMine()
      if (work) {
        showUpdates()
        buttonWords()
        if (!$('pub-limit').hidden) madeRoom()
      }
    } catch (e) {
      down.disabled = false
      down.textContent = 'Take down'
      if (e.message !== 'cancelled') say(e.message)
    }
  }
  li.append(a, update, down)
  return li
}
function mineSays(text) {
  $('pub-mine-error').textContent = text
  $('pub-mine-error').hidden = !text
}
function showMine() {
  const list = creations()
  $('pub-mine').hidden = !(list.length || session()) || !$('pub-done').hidden
  $('pub-mine-keys').hidden = !session()
  $('pub-mine-list').replaceChildren(...list.map((s) => row(s, mineSays)))
  if (!list.length) $('pub-mine-list').append(el('li', 'fine', live ? 'Nothing is live on your account yet.' : 'Loading…'))
}
/** The account's list, fetched and shown. */
async function refreshMine() {
  if (!session()) return showMine()
  mineSays('')
  try {
    await loadLive()
    if (work) showUpdates()
    showMine()
  } catch (e) {
    showMine()
    mineSays('Your list could not be loaded. ' + e.message)
    if (!creations().length) $('pub-mine-list').replaceChildren()
  }
}
$('pub-revoke').onclick = async () => {
  if (!(await sure('Remove terminal access?', 'Every terminal and coding agent you allowed can no longer publish for you, on any computer. What you published stays up. To allow one again, run the command there and press Allow.', 'Remove access'))) return
  const said = $('pub-revoke-said')
  $('pub-revoke').disabled = true
  said.textContent = 'Removing…'
  try {
    const out = await call('POST', '/publish/keys/revoke', {})
    said.textContent = out.removed > 0 ? 'Done. No terminal can publish for you now.' : 'No terminal had access.'
  } catch (e) {
    said.textContent = 'That did not work, so nothing changed. ' + e.message
  } finally {
    $('pub-revoke').disabled = false
  }
}

// ---------------------------------------------------------------------------------------------
// The screens: drop, what was found and its details, publishing, published.

/** What check() found, while one is on screen. */
let work = null
/** The files it came from, to check again when the maker puts one back. Gone after a reload. */
let dropped = null
/** The link being updated: one of mine(), the terminal's, or null for a new one. */
let updating = null
/** One picked with "Update" before its files were dropped. */
let next = null
let tags = []
/** What the maker changed by hand: an update keeps the rest as Mirg has it. */
let touched = new Set()

function show(screen) {
  $('pub-start').hidden = screen !== 'start'
  $('pub-work').hidden = screen !== 'work'
  $('pub-done').hidden = screen !== 'done'
  $('pub-hero').classList.toggle('small', screen !== 'start')
  $('pub-send').hidden = screen !== 'start' || !matchMedia('(pointer: coarse)').matches
  if (screen !== 'start') $('pub-problem').hidden = true
  if (screen !== 'work') stopPreview()
  showMine()
}
function dropWords() {
  const phone = matchMedia('(pointer: coarse)').matches
  const canFolder = !phone && ('showDirectoryPicker' in window || 'webkitdirectory' in HTMLInputElement.prototype)
  $('pub-pick-folder').hidden = !canFolder
  $('pub-pick-file').classList.toggle('primary', !canFolder)
  $('pub-drop-title').textContent = next ? 'Drop the new version of ' + next.title : phone ? 'Choose your game' : 'Drop your game here'
  $('pub-drop-sub').textContent = canFolder ? 'A folder, a .zip or one .html file' : 'A .zip or one .html file'
}
function busy(text) {
  $('pub-drop-idle').hidden = Boolean(text)
  $('pub-drop-busy').hidden = !text
  if (text) $('pub-drop-busy-text').textContent = text
}
function showProblem(problem) {
  $('pub-problem-title').textContent = ''
  rich($('pub-problem-title'), problem.message)
  $('pub-problem-body').replaceChildren(...problem.fix.filter(Boolean).map((line) => rich(el('p'), line)))
  $('pub-problem').dataset.type = problem.type
  $('pub-problem').hidden = false
  $('pub-problem').scrollIntoView({ block: 'start' })
}

let turn = 0
/** From something dropped or picked to the details, or to what is wrong with it. */
async function take(read) {
  const now = ++turn
  $('pub-problem').hidden = true
  busy('Checking your files…')
  try {
    const found = await read()
    const checked = await check(found, busy)
    if (now !== turn) return
    work = checked
    dropped = found
    draft.clear().then(() => work === checked && draft.set('work', checked))
    fill()
    show('work')
    $('pub-found-title').focus({ preventScroll: true })
    $('pub-work').scrollIntoView({ block: 'start' })
    showPreview()
  } catch (e) {
    if (now !== turn || e.name === 'AbortError') return
    if (!(e instanceof Problem)) console.error(e)
    showProblem(e instanceof Problem ? e : new Problem('unexpected', 'That could not be read.', 'Try dropping it again, or drop a .zip of it.'))
  } finally {
    if (now === turn) busy('')
  }
}

function fill() {
  touched = new Set()
  tags = []
  $('pub-name').value = work.title
  $('pub-name-error').hidden = true
  $('pub-description').value = work.description
  $('pub-listed').checked = true
  $('pub-phone').checked = true
  $('pub-remix').checked = false
  setKind('game')
  drawTags()
  $('pub-error').hidden = true
  $('pub-limit').hidden = true

  facts()
  if (work.thumb) {
    const url = URL.createObjectURL(work.thumb)
    cardNow()
    cut(url).then((c) => picture.kind === 'card' && setPicture(c.url, 'own', 'The picture in your folder (mirg-thumb.jpg).')).catch(() => undefined).finally(() => URL.revokeObjectURL(url))
  } else cardNow()
  showUpdates()
  // An update only when they picked one, or when this project's own terminal made it. The same name is no
  // proof that it is the same game, and an update cannot be taken back.
  choose(next || (work.link && creations().find((s) => s.slug === work.link.slug)) || work.link || null)
  next = null
  dropWords()
}

/** What was found: what goes, what stays, and what to know about it. */
function facts() {
  $('pub-files-count').textContent = count(work.files.size, 'file') + ', ' + size(work.bytes)
  $('pub-files-list').replaceChildren(
    ...work.names.map((f) => {
      const li = el('li', '', f.path)
      li.append(el('span', 'fine', size(f.size)))
      return li
    })
  )
  const line = $('pub-facts-line')
  const notes = []
  if (work.dir) notes.push('From the `' + work.dir + '` folder.')
  if (work.renamed) notes.push('`' + work.renamed + '` becomes the page that opens.')
  if (work.fixed) notes.push('Addresses that start with "/" were changed so they work on Mirg.')
  line.textContent = ''
  rich(line, notes.join(' '))
  line.hidden = !notes.length
  $('pub-facts-left').hidden = !work.left.length
  $('pub-facts-left').textContent = 'Left on your computer: ' + some(work.left, 5) + '.'
  $('pub-warnings').replaceChildren(...work.warnings.map((w) => rich(el('li'), w)))
  $('pub-warnings').hidden = !work.warnings.length

  $('pub-remix').disabled = work.source === 'built'
  $('pub-remix-about').textContent = work.source === 'built' ? 'This is a finished build, so its code cannot be remixed yet.' : 'Anyone on Mirg can copy it and make their own version, with credit to you. You can turn this off later; remixes already made stay up.'

  $('pub-out').hidden = !work.out.length
  $('pub-out-error').hidden = true
  $('pub-out-error').textContent = ''
  $('pub-out-why').textContent = ''
  rich($('pub-out-why'), 'Left out unless you tick them. ' + (work.only ? '`' + work.page + '` and its files do not mention them:' : 'Nothing in your game mentions them by name:'))
  $('pub-out-how').textContent = dropped ? 'Tick one if your game needs it. Anyone can open what is published.' : 'Does your game need one? Drop it all again to choose.'
  // A long list (a page on a Desktop) goes by folder.
  const groups = new Map()
  for (const f of work.out) {
    const top = work.out.length > 30 && f.path.includes('/') ? f.path.split('/')[0] + '/' : f.path
    groups.set(top, [...(groups.get(top) || []), f])
  }
  $('pub-out-list').replaceChildren(
    ...[...groups].map(([name, files]) => {
      const label = el('label', 'pub-check')
      const box = el('input')
      box.type = 'checkbox'
      box.checked = files.every((f) => f.back)
      box.disabled = !dropped
      box.onchange = () => putBack(files.map((f) => f.path), box)
      const text = el('span', '', name + ' ')
      const bytes = size(files.reduce((n, f) => n + f.size, 0))
      text.append(el('span', 'fine', name.endsWith('/') ? count(files.length, 'file') + ', ' + bytes + ': ' + some(files.map((f) => f.path.slice(name.length))) : bytes))
      label.append(box, text)
      const li = el('li')
      li.append(label)
      return li
    })
  )
}
/** A tick next to a file that was left out: it is sent too, once it has passed the same checks. */
async function putBack(paths, box) {
  if (sending || !dropped) return (box.checked = !box.checked)
  const was = work
  const back = new Set(was.out.filter((f) => f.back).map((f) => f.path))
  for (const p of paths) box.checked ? back.add(p) : back.delete(p)
  const now = ++turn
  const stay = document.activeElement === box ? [...$('pub-out-list').querySelectorAll('input')].indexOf(box) : -1
  $('pub-out-list').querySelectorAll('input').forEach((x) => (x.disabled = true))
  $('pub-publish').disabled = true
  let wrong = ''
  try {
    const checked = await check(dropped, () => undefined, back)
    if (now !== turn || work !== was) return
    work = checked
    draft.set('work', checked).then(() => work === checked && saveDraft())
  } catch (e) {
    if (now !== turn || work !== was) return
    if (!(e instanceof Problem)) console.error(e)
    wrong = e instanceof Problem ? [e.message, e.fix.find(Boolean)].filter(Boolean).join(' ') : 'That could not be read. Drop it all again.'
  } finally {
    $('pub-publish').disabled = false
  }
  facts()
  kindWords()
  if (work.source === 'built') $('pub-remix').checked = false
  if (stay >= 0) ($('pub-out-list').querySelectorAll('input')[stay] || $('pub-found-title')).focus({ preventScroll: true })
  if (wrong) {
    rich($('pub-out-error'), wrong)
    $('pub-out-error').hidden = false
  } else showPreview()
}

// ---------- update one, or a new link ----------

const updateNext = (share) => {
  if (sending) return
  next = share
  if (work) {
    next = null
    $('pub-limit').hidden = true
    fault('')
    choose(share)
    $('pub-work').scrollIntoView({ block: 'start' })
    return
  }
  show('start')
  dropWords()
  $('pub-drop').scrollIntoView({ block: 'center' })
  ;($('pub-pick-folder').hidden ? $('pub-pick-file') : $('pub-pick-folder')).focus({ preventScroll: true })
}
function showUpdates() {
  const list = creations()
  if (work && work.link && !list.some((s) => s.slug === work.link.slug)) list.unshift(work.link)
  if (updating && !list.some((s) => s.slug === updating.slug)) list.unshift(updating)
  const select = $('pub-update')
  select.replaceChildren(new Option('Something new, with its own link', ''), ...list.map((s) => new Option('An update to ' + (s.title || s.slug) + ' (same link)', s.slug)))
  select.value = updating && list.some((s) => s.slug === updating.slug) ? updating.slug : ''
  if (!select.value) updating = null
  $('pub-update-row').hidden = !list.length
  const same = !updating && work && list.find((s) => s.title && s.title.toLowerCase() === work.title.toLowerCase())
  $('pub-update-note').hidden = !same
  $('pub-update-note').textContent = same ? same.title + ' is live already. If this is a new version of it, pick it here.' : ''
}
function choose(share) {
  updating = share
  showUpdates()
  // What the maker did not change by hand comes from the link they picked, else from what was dropped.
  const from = { title: work.title, description: work.description, kind: 'game', listed: true, phone: true, remix: false, tags: [] }
  // (An empty description there stays empty: sent like that, Mirg keeps the one it has.)
  for (const [k, v] of Object.entries(share || {})) if (v !== undefined && (v || k !== 'title')) from[k] = v
  if (!touched.has('name')) $('pub-name').value = from.title
  if (!touched.has('kind')) setKind(from.kind)
  if (!touched.has('listed')) $('pub-listed').checked = from.listed !== false
  if (!touched.has('phone')) $('pub-phone').checked = from.phone !== false
  if (!touched.has('remix')) $('pub-remix').checked = from.remix === true && work.source === 'code'
  if (!touched.has('description')) $('pub-description').value = from.description
  if (!touched.has('tags')) {
    tags = Array.isArray(from.tags) ? from.tags.slice(0, 5) : []
    drawTags()
  }
  if (picture.kind === 'card') cardNow()
  if (share) asMirgHasIt(share).catch(() => undefined)
  buttonWords()
}
/** What Mirg has for the one being updated (the maker may have changed it since, on another page). */
async function asMirgHasIt(share) {
  if (share.known || !session()) return
  const d = await call('POST', '/share/details/get', { slug: share.slug })
  share.known = true
  share.description = d.descriptionAuto ? '' : d.description || ''
  if (Array.isArray(d.tags)) share.tags = d.tags
  if (typeof d.phoneOptOut === 'boolean') share.phone = !d.phoneOptOut
  if (d.remix) share.remix = Boolean(d.remix.on)
  if (updating === share && work) choose(share)
}
$('pub-update').onchange = () => {
  const slug = $('pub-update').value
  choose(slug ? creations().find((s) => s.slug === slug) || work.link : null)
}
function buttonWords() {
  const s = session()
  const what = updating ? 'Update ' + ($('pub-name').value.trim() || 'it') : 'Publish'
  $('pub-publish').textContent = s ? what : updating ? 'Sign in and update' : 'Sign in and publish'
}

// ---------- the details ----------

const kindNow = () => (document.querySelector('input[name="pub-kind"]:checked').value === 'app' ? 'app' : 'game')
function setKind(kind) {
  document.querySelector('input[name="pub-kind"][value="' + kind + '"]').checked = true
  kindWords()
}
function kindWords() {
  const app = kindNow() === 'app'
  const devices = work.permissions.map((p) => ({ microphone: 'microphone', camera: 'camera', geolocation: 'visitor\'s location', screen: 'screen' })[p]).join(' and ')
  const lines = []
  if (work.toolkit) lines.push('It uses Mirg\'s sign-in, saving or AI, so it plays on mirg.ai and not in the iPhone app.')
  if (app && work.hosts.length) lines.push('Apps on Mirg cannot contact other websites, so what it gets from ' + some(work.hosts) + ' will not load.')
  if (devices) lines.push(app || work.toolkit ? 'It uses the ' + devices + ', so Mirg asks each visitor first.' : 'It uses the ' + devices + ', which only apps on Mirg can ask for. If this is an app, say so here.')
  $('pub-kind-note').textContent = lines.join(' ')
  $('pub-kind-note').hidden = !lines.length
  $('pub-phone-row').hidden = app || work.toolkit
  $('pub-description').placeholder = app ? 'What does it do, and who is it for?' : 'What do you do in it, and what makes it fun?'
}
document.querySelectorAll('input[name="pub-kind"]').forEach((r) =>
  r.addEventListener('change', () => {
    touched.add('kind')
    kindWords()
  })
)
const tidyTag = (text) => text.toLowerCase().normalize('NFKC').replace(/^#+/, '').replace(/[^\p{L}\p{N} &'-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 24).trim()
function addTag(text) {
  const tag = tidyTag(text)
  if (!tag || tags.includes(tag) || tags.length >= 5) return
  tags.push(tag)
  touched.add('tags')
  drawTags()
  saveDraft()
}
function drawTags() {
  $('pub-tag-list').replaceChildren(
    ...tags.map((tag) => {
      const chip = el('span', 'pub-chip', tag)
      const x = el('button', '', '×')
      x.type = 'button'
      x.setAttribute('aria-label', 'Remove ' + tag)
      x.onclick = () => {
        tags = tags.filter((t) => t !== tag)
        touched.add('tags')
        drawTags()
        saveDraft()
        $('pub-tag-input').focus()
      }
      chip.append(x)
      return chip
    })
  )
  $('pub-tag-input').hidden = tags.length >= 5
}
$('pub-tag-input').addEventListener('keydown', (e) => {
  const box = e.target
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault()
    addTag(box.value)
    box.value = ''
  } else if (e.key === 'Backspace' && !box.value && tags.length) {
    tags.pop()
    touched.add('tags')
    drawTags()
  }
})
$('pub-tag-input').addEventListener('blur', (e) => {
  addTag(e.target.value)
  e.target.value = ''
})
$('pub-tags').addEventListener('click', (e) => e.target === $('pub-tags') && $('pub-tag-input').focus())
for (const [id, name] of [['pub-name', 'name'], ['pub-description', 'description'], ['pub-listed', 'listed'], ['pub-phone', 'phone'], ['pub-remix', 'remix']]) {
  $(id).addEventListener('input', () => {
    touched.add(name)
    saveDraft()
  })
}
let cardTimer = null
$('pub-name').addEventListener('input', () => {
  $('pub-name-error').hidden = true
  $('pub-name').removeAttribute('aria-invalid')
  buttonWords()
  clearTimeout(cardTimer)
  if (picture.kind === 'card') cardTimer = setTimeout(() => picture.kind === 'card' && cardNow(), 250)
})
/** What the form says now, for the draft. */
const details = () => ({
  name: $('pub-name').value,
  kind: kindNow(),
  description: $('pub-description').value,
  tags,
  listed: $('pub-listed').checked,
  phone: $('pub-phone').checked,
  remix: $('pub-remix').checked,
  slug: updating ? updating.slug : null,
  touched: [...touched]
})
$('pub-over').onclick = () => sending || startOver()
function startOver() {
  turn++
  work = null
  dropped = null
  updating = null
  clearTimeout(draftTimer)
  draft.clear()
  show('start')
  dropWords()
  $('pub-drop').scrollIntoView({ block: 'center' })
}

/** Who is signed in, under the button and in the header. */
function showAccount() {
  const s = session()
  live = null
  $('pub-revoke-said').textContent = ''
  $('pub-stats-link').hidden = !s
  const who = $('pub-who')
  who.hidden = !s
  who.replaceChildren()
  if (s) {
    const out = el('button', 'linklike', 'Sign out')
    out.type = 'button'
    out.onclick = signOut
    who.append('Signed in' + (s.email ? ' as ' + s.email : '') + '. ', out)
  }
  if (work) buttonWords()
  showMine()
  if (s && asked === null) refreshMine()
}

// ---------------------------------------------------------------------------------------------
// Publishing. A first share whose upload does not finish is removed again; if even that fails (no
// connection), its link name is kept and used by the next try, so it never counts twice.

const UNFINISHED_KEY = 'mirg-publish-unfinished'
let sending = null
/**
 * Runs fn(true) with every other tab kept out, or fn(false) at once while another tab is publishing: then
 * what is written down as unfinished is that tab's, still on its way. A browser without locks cannot tell.
 */
async function alone(fn) {
  let began = false
  try {
    if (navigator.locks) {
      return await navigator.locks.request('mirg-publish', { ifAvailable: true }, (lock) => {
        began = true
        return fn(Boolean(lock))
      })
    }
  } catch (e) {
    if (began) throw e
  }
  return fn(false)
}
/** A first share that never finished uploading, from a page that was closed half way, is removed. */
const tidy = () =>
  alone(async (free) => {
    const left = free && store.json(UNFINISHED_KEY, null)
    if (!left || !session() || left.email !== session().email) return
    await call('DELETE', '/share/' + encodeURIComponent(left.slug)).catch((e) => {
      if (e.status !== 404) throw e
    })
    store.set(UNFINISHED_KEY, null)
  }).catch(() => undefined)

/** One file to its signed link, with its progress. */
function put(url, blob, told, stop) {
  return new Promise((ok) => {
    const x = new XMLHttpRequest()
    const done = (yes) => {
      stop.off(x)
      told(yes ? blob.size : 0)
      ok(yes)
    }
    x.upload.onprogress = (e) => told(Math.min(e.loaded, blob.size))
    x.onload = () => done(x.status >= 200 && x.status < 300)
    x.onerror = x.onabort = x.ontimeout = () => done(false)
    x.open('PUT', url)
    x.setRequestHeader('content-type', 'application/octet-stream')
    x.setRequestHeader('x-upsert', 'true')
    x.timeout = 60_000 + blob.size / 20
    stop.on(x)
    x.send(blob)
  })
}
/** Waits for a connection to come back, for up to a minute. */
const online = () =>
  navigator.onLine !== false
    ? Promise.resolve()
    : new Promise((ok) => {
        const go = () => (removeEventListener('online', go), clearTimeout(late), ok())
        const late = setTimeout(go, 60_000)
        addEventListener('online', go)
      })
async function upload(uploads, bodies, job) {
  const total = [...bodies.values()].reduce((n, b) => n + b.size, 0) || 1
  const sent = new Map()
  let done = 0
  const draw = () => {
    if (job.cancelled) return
    const part = [...sent.values()].reduce((a, b) => a + b, 0) / total
    progress(Math.min(99, Math.floor(part * 100)), 'Uploading ' + done + ' of ' + count(uploads.length, 'file'))
  }
  const queue = uploads.slice()
  let failed = null
  const worker = async () => {
    for (let file = queue.shift(); file && !failed && !job.cancelled; file = queue.shift()) {
      const body = bodies.get(file.path)
      let ok = false
      for (let attempt = 0; attempt < 4 && !ok && !failed && !job.cancelled; attempt++) {
        if (attempt) await sleep([0, 800, 2500, 5000][attempt])
        await online()
        if (job.cancelled) return
        ok = await put(file.url, body, (n) => (sent.set(file.path, n), draw()), job)
      }
      if (!ok) failed = failed || file.path
      else done++
      draw()
    }
  }
  draw()
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()])
  if (job.cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true })
  if (failed) throw new Error('Could not upload ' + failed + '. Check your connection and try again.')
}
function progress(percent, text) {
  $('pub-progress').hidden = percent === null
  $('pub-publish').hidden = percent !== null
  if (percent === null) return
  $('pub-bar').setAttribute('aria-valuenow', String(percent))
  $('pub-bar').firstElementChild.style.width = percent + '%'
  $('pub-progress-text').textContent = text
}
function fault(text) {
  $('pub-error').textContent = text
  $('pub-error').hidden = !text
  if (text) $('pub-error').scrollIntoView({ block: 'nearest' })
}
const blobOf = (dataUrl) => new Blob([Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })

let starting = false
$('pub-work').onsubmit = (e) => {
  e.preventDefault()
  if (sending || starting) return
  starting = true
  publish().finally(() => (starting = false))
}
$('pub-cancel').onclick = () => sending && sending.cancel()

async function publish() {
  fault('')
  $('pub-limit').hidden = true
  const title = $('pub-name').value.trim().slice(0, 80)
  if (!title) {
    $('pub-name-error').hidden = false
    $('pub-name').setAttribute('aria-invalid', 'true')
    $('pub-name').focus()
    return
  }
  addTag($('pub-tag-input').value)
  $('pub-tag-input').value = ''
  if (!session()) {
    try {
      await signIn('Sign in to publish', 'It is free, and your files are ready. The same account works in the Mirg app.')
    } catch (e) {
      return
    }
  }
  if (updating && updating.email && updating.email !== (session() || {}).email) return fault('That one was published with another account. Sign in with that one, or publish this as something new.')

  // Said once for each version: a second try after a failed upload does not ask again.
  const version = updating && updating.slug + ' ' + work.at
  if (updating && replacing !== version) {
    if (!(await sure('Update "' + (updating.title || title) + '"?', 'This replaces the version that is live now. It can\'t be brought back.', 'Replace it'))) return
    replacing = version
  }
  await alone((free) => send(title, free))
}
/** The one the maker said may be replaced. */
let replacing = null

/** `free`: no other tab is publishing, so what is written down as unfinished is this tab's to use. */
async function send(title, free) {
  const xhrs = new Set()
  const job = (sending = {
    cancelled: false,
    on: (x) => xhrs.add(x),
    off: (x) => xhrs.delete(x),
    cancel() {
      job.cancelled = true
      $('pub-progress-text').textContent = 'Stopping…'
      xhrs.forEach((x) => x.abort())
    }
  })
  $('pub-work').classList.add('sending')
  progress(0, 'Getting ready…')
  const mineWork = work
  const target = updating
  const email = session().email
  let start = null
  let first = false
  try {
    if (target) await asMirgHasIt(target).catch(() => undefined)
    const kind = kindNow()
    const { toolkit, source } = mineWork
    const hosted = kind === 'app' || toolkit
    const permissions = hosted ? mineWork.permissions : []
    // As create.js writes them, so the play page reads them the same way; but it was not made with Mirg, and
    // no page of it may say so.
    const info = kind === 'app' ? { title, elsewhere: true, kind, permissions } : toolkit ? { title, elsewhere: true, kind: 'game', shown: 'game', toolkit: true, permissions } : { title, elsewhere: true }
    const bodies = new Map(mineWork.files)
    bodies.set('mirg-share.json', new Blob([JSON.stringify(info)], { type: 'application/json' }))
    bodies.set('mirg-thumb.jpg', blobOf(picture.url))
    const phone = $('pub-phone').checked
    const description = $('pub-description').value.trim()
    const ask = {
      title,
      files: [...bodies].map(([path, b]) => ({ path, size: b.size })),
      listed: $('pub-listed').checked,
      phone: !hosted && phone,
      tags: tags.slice(),
      description,
      kind,
      permissions,
      toolkit,
      source,
      via: 'web-upload'
    }
    if (!hosted) ask.phoneOptOut = !phone
    // Off unless the maker ticked it. On an update, only when it is known what Mirg has now.
    if (!target || target.known || touched.has('remix')) ask.remix = source === 'code' && $('pub-remix').checked
    const left = free ? store.json(UNFINISHED_KEY, null) : null
    if (target) ask.slug = target.slug
    else if (left && left.email === email) ask.slug = left.slug
    start = await call('POST', '/share/start', ask)
    first = !target || start.slug !== target.slug
    const unfinished = JSON.stringify({ slug: start.slug, email, at: Date.now() })
    if (first && free) store.set(UNFINISHED_KEY, unfinished)
    if (job.cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true })
    await upload(start.uploads, bodies, job)
    if (first && free) store.set(UNFINISHED_KEY, null)
    remember({ slug: start.slug, url: start.url, title, kind, listed: ask.listed, phone, remix: ask.remix, tags: ask.tags, description, email, at: Date.now() })
    live = null
    loadLive().then(showMine, () => undefined)
    progress(null)
    clearTimeout(draftTimer)
    // Unless what is kept is by now what was dropped in another tab.
    draft.get('work').then((kept) => (!kept || kept.at === mineWork.at) && draft.clear())
    done({ slug: start.slug, url: start.url, title, kind, hosted, phone, updated: Boolean(target) && !first, moved: Boolean(target) && first })
  } catch (e) {
    let text = e.cancelled ? '' : e.message
    if (start && first) {
      progress(0, 'Tidying up…')
      // It never went live, so nothing of it is left behind.
      const removed = await call('DELETE', '/share/' + encodeURIComponent(start.slug)).then(() => true, (x) => x.status === 404)
      if (free && removed) store.set(UNFINISHED_KEY, null)
      // Written down for later, unless the other tab is still using that place.
      if (!free && !removed) alone((now) => now && !store.json(UNFINISHED_KEY, null) && store.set(UNFINISHED_KEY, JSON.stringify({ slug: start.slug, email, at: Date.now() })))
    } else if (start) text = (text || 'Stopped.') + ' The link has only part of the new version until you press Update again.'
    progress(null)
    if (e.status === 401) {
      store.set(SESSION_KEY, null)
      showAccount()
      text = 'Your sign-in ran out. Press the button to sign in again.'
    }
    fault(text)
    // The server's words end with where to do it in the app; here it is right below.
    if (e.type === 'mirg_share_limit') {
      fault(text.replace(/ (Stop sharing one in Settings|Take one down at mirg\.ai).*$/, ''))
      showLimit()
    }
    if (e.type === 'mirg_tags') $('pub-tag-input').focus()
    if (e.type === 'mirg_description') $('pub-description').focus()
  } finally {
    sending = null
    $('pub-work').classList.remove('sending')
  }
}
/** The plan has no room for another: what is live, to update one of them or take one down. */
async function showLimit() {
  const box = $('pub-limit')
  box.replaceChildren(el('p', '', 'Update one of these with what you dropped, or take one down to make room.'))
  box.hidden = false
  await loadLive().catch(() => undefined)
  if (box.hidden) return
  const list = el('ul')
  list.append(...creations().map((s) => row(s, fault)))
  box.append(creations().length ? list : el('p', 'fine', 'Your list could not be loaded. Try again in a minute.'))
}
function madeRoom() {
  fault('')
  $('pub-limit').replaceChildren(el('p', '', 'There is room now. Press Publish again.'))
  $('pub-publish').focus()
}
addEventListener('beforeunload', (e) => {
  if (sending) e.preventDefault()
})

// ---------- published ----------

/**
 * Whether people can open it: 'ok', 'held' (a person at Mirg looks first), or '' when that is not known.
 * play.mirg.ai says so for a share's description file, once Mirg's check (play-check) has run. That check
 * cannot be read from a web page, but asking for it starts it, and an answer means it has finished.
 */
async function standing(slug) {
  await fetch(SUPABASE + '/functions/v1/play-check?slug=' + slug, { mode: 'no-cors', signal: timeout(45_000) }).catch(() => undefined)
  const answer = await fetch(PLAY + '/' + slug + '/mirg-share.json', { cache: 'no-store', signal: timeout(15_000) }).catch(() => null)
  return !answer ? '' : answer.status === 423 ? 'held' : answer.ok ? 'ok' : ''
}
const timeout = (ms) => (AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined)

function done(share) {
  const app = share.kind === 'app'
  const it = app ? 'use' : 'play'
  $('pub-done-title').textContent = share.updated ? share.title + ' is updated' : share.title + ' is uploaded'
  $('pub-url').value = share.url
  $('pub-open').href = share.url
  $('pub-share-row').hidden = true
  const words = encodeURIComponent(share.title)
  const link = encodeURIComponent(share.url)
  $('pub-share-reddit').href = 'https://www.reddit.com/submit?url=' + link + '&title=' + words
  $('pub-share-x').href = 'https://x.com/intent/post?text=' + words + '&url=' + link
  $('pub-share-mail').href = 'mailto:?subject=' + words + '&body=' + link
  $('pub-share').onclick = () => {
    if (navigator.share) navigator.share({ title: share.title, url: share.url }).catch(() => undefined)
    else $('pub-share-row').hidden = !$('pub-share-row').hidden
  }
  const status = $('pub-next-status')
  status.className = 'checking'
  status.textContent = 'Mirg is checking it. This takes up to a minute.'
  $('pub-next-phone').textContent = share.hosted
    ? 'People open it at its link and on mirg.ai, on a phone or a computer.'
    : share.phone
      ? 'Next, Mirg checks how it plays on a phone. If it passes, it can go in the Mirg iPhone app. The answer shows on your stats page.'
      : 'It stays out of the Mirg iPhone app, as you chose. Tick the box and update it if you change your mind.'
  $('pub-next-tokens').textContent = 'When other people ' + it + ' it, you earn Mirg tokens for building with AI: 12.5K at 10 plays, 12.5K at 25, 25K at 50 and 50K at 100.'
  work = null
  dropped = null
  updating = null
  $('pub-handle').hidden = true
  show('done')
  $('pub-done-title').focus({ preventScroll: true })
  $('pub-done').scrollIntoView({ block: 'start' })

  // Mirg's other checks (a description, the phone check) start now rather than on the server's next round.
  fetch(SUPABASE + '/functions/v1/share-review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: share.slug }) }).catch(() => undefined)
  const here = () => $('pub-url').value === share.url && !$('pub-done').hidden
  const say = (how) => {
    if (!here()) return
    status.className = how || 'unknown'
    $('pub-done-title').textContent = share.title + (how === 'ok' ? (share.updated ? ' is updated' : ' is live') : how === 'held' ? ' is waiting for a check' : share.updated ? ' is updated' : ' is uploaded')
    status.textContent =
      how === 'held'
        ? 'Mirg\'s automatic check was not sure about this one, so a person at Mirg looks at it first. The link opens for everyone once they have.'
        : how === 'ok'
          ? 'The link works now. Anyone who has it can ' + it + ' it.' + (share.updated ? ' People who had it open may see the old version for a few minutes.' : '')
          : 'The check has not answered yet. Open the link to see that it works.'
    if (share.moved) status.textContent += ' The one you picked is not on this account, so this got a new link.'
  }
  standing(share.slug).then(async (how) => {
    say(how)
    // An answer from before the update may still be about for half a minute, so it is asked once more.
    await sleep(40_000)
    if (here()) {
      const again = await standing(share.slug)
      if (again && again !== how) say(again)
    }
  })
  call('POST', '/share/profile/get', {})
    .then((out) => {
      if (!out.profile || !out.profile.handle || !here()) return
      const p = $('pub-handle')
      const a = el('a', '', '@' + out.profile.handle)
      a.href = '/u/' + out.profile.handle
      const change = el('a', '', 'Change your name')
      change.href = '/create#settings'
      p.replaceChildren('It says it was made by ', a, '. ', change, '.')
      p.hidden = false
    })
    .catch(() => undefined)
  if (CREATOR_PLAN) creatorPlan()
}
/** The "Creator plan" card, whose script and looks are only fetched when it is on. */
function creatorPlan() {
  const draw = () => typeof window.mirgCreatorPlan === 'function' && window.mirgCreatorPlan($('pub-plan'), 'publish')
  if (window.mirgCreatorPlan) return draw()
  const css = el('link')
  css.rel = 'stylesheet'
  css.href = 'creatorplan.css?v=1'
  const js = el('script')
  js.src = 'creatorplan.js?v=1'
  js.onload = draw
  document.head.append(css, js)
}
async function copy(text, button) {
  const was = button.textContent
  try {
    await navigator.clipboard.writeText(text)
    button.textContent = 'Copied'
  } catch (e) {
    button.textContent = 'Select and copy'
  }
  setTimeout(() => (button.textContent = was), 1600)
}
$('pub-copy').onclick = () => {
  $('pub-url').select()
  copy($('pub-url').value, $('pub-copy'))
}
$('pub-url').onfocus = () => $('pub-url').select()
$('pub-another').onclick = () => startOver()

// ---------------------------------------------------------------------------------------------
// Dropping and picking.

$('pub-pick-folder').onclick = async () => {
  if (!window.showDirectoryPicker) return $('pub-folder-input').click()
  let handle
  try {
    handle = await window.showDirectoryPicker({ id: 'mirg-publish', mode: 'read' })
  } catch (e) {
    // Closed without picking; or a browser that has the picker and does not allow it here.
    if (e.name !== 'AbortError') $('pub-folder-input').click()
    return
  }
  take(async () => {
    const found = blank(handle.name)
    await readHandle(handle, '', found)
    return found
  })
}
$('pub-pick-file').onclick = () => $('pub-file-input').click()
for (const id of ['pub-folder-input', 'pub-file-input']) {
  $(id).onchange = (e) => {
    const files = [...e.target.files]
    e.target.value = ''
    if (files.length) take(() => readFiles(files))
  }
}
// Dropped anywhere on the page counts, and never opens the file in place of this page.
let over = 0
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files')
const canDrop = () => !sending && $('pub-link').hidden && !document.querySelector('dialog[open]')
addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || !canDrop()) return
  over++
  document.body.classList.add('pub-over')
})
addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return
  over = Math.max(0, over - 1)
  if (!over) document.body.classList.remove('pub-over')
})
addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault())
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return
  e.preventDefault()
  over = 0
  document.body.classList.remove('pub-over')
  if (!canDrop()) return
  // What was dropped is only there during this event, so it is read now.
  const reading = readDrop(e.dataTransfer)
  if (work || !$('pub-done').hidden) startOver()
  take(() => reading)
})

$('pub-agent-text').textContent = AGENT_LINE
$('pub-agent-copy').onclick = () => copy(AGENT_LINE, $('pub-agent-copy'))
$('pub-send-go').onclick = async () => {
  const url = 'https://mirg.ai/publish'
  if (navigator.share) return navigator.share({ title: 'Publish your game on Mirg', url }).catch(() => undefined)
  copy(url, $('pub-send-go'))
}
$('pub-to-top').onclick = (e) => {
  e.preventDefault()
  scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  if (work || !$('pub-done').hidden) return
  ;($('pub-pick-folder').hidden ? $('pub-pick-file') : $('pub-pick-folder')).focus({ preventScroll: true })
}
const showOffline = () => ($('pub-offline').hidden = navigator.onLine !== false)
addEventListener('online', showOffline)
addEventListener('offline', showOffline)

// ---------------------------------------------------------------------------------------------
// "Allow this terminal to publish?" (docs/publish-api.md section 2). The terminal shows the same code;
// only someone who sees both and presses Allow links it to their account.

/** Coding agents by the names they give. Any other is not repeated: a stranger could have typed it. */
const AGENTS = { 'claude-code': 'Claude Code', cursor: 'Cursor', codex: 'Codex', 'gemini-cli': 'Gemini CLI' }
function linkTerminal(asked) {
  document.title = 'Allow this terminal to publish? · Mirg'
  $('pub-page').hidden = true
  $('pub-link').hidden = false
  const letters = asked.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const code = letters.slice(0, 4) + '-' + letters.slice(4)
  const end = (title, text) => {
    $('pub-link-ask').hidden = true
    $('pub-link-end').hidden = false
    $('pub-link-end-title').textContent = title
    $('pub-link-end-text').textContent = text
    $('pub-link-end-title').focus()
  }
  // Inside someone else's page the button could be under something that looks harmless.
  if (window.top !== window) return end('Open this in its own tab', 'For your safety, a terminal can only be allowed on mirg.ai itself.')
  if (!/^[BCDFGHJKLMNPQRSTVWXZ2-9]{8}$/.test(letters)) return end('This address is not complete', 'Copy the whole address from your terminal, or run the command again for a new one.')
  $('pub-link-code').textContent = code
  $('pub-link-code').setAttribute('aria-label', 'The code: ' + [...letters].join(' '))

  const allow = $('pub-link-allow')
  /** What Mirg says about the code, once it has been looked up. Nothing is allowed before that is on screen. */
  let found = null
  const fail = (text) => {
    $('pub-link-error').textContent = text
    $('pub-link-error').hidden = !text
  }
  const gone = () => end('This code has run out', 'It was already used, or it is more than 15 minutes old. Run the command again in your terminal for a new one.')
  const who = () => {
    const s = session()
    $('pub-link-who').hidden = !s
    $('pub-link-who').replaceChildren()
    allow.textContent = !s ? 'Sign in to allow' : found || allow.disabled ? 'Allow' : 'Try again'
    if (!s) return
    const other = el('button', 'linklike', 'Use another account')
    other.type = 'button'
    other.onclick = async () => {
      signOut()
      found = null
      who()
      await signIn('Sign in', 'Use the account you want to publish with.').catch(() => undefined)
      who()
      look()
    }
    $('pub-link-who').append('It will publish as ' + (s.email || 'your account') + '. ', other)
  }
  /** Whether the code is still waiting, what asked for it, and from where. */
  const look = async () => {
    if (!session()) return
    fail('')
    found = null
    allow.disabled = true
    who()
    try {
      const out = await call('POST', '/publish/link/get', { code })
      const minutes = Math.max(0, Math.round((Date.now() - Date.parse(out.startedAt)) / 60_000))
      const when = minutes < 1 ? 'just now' : count(minutes, 'minute') + ' ago'
      // The name is what the terminal says of itself, which anyone can make up.
      $('pub-link-from').textContent = Object.prototype.hasOwnProperty.call(AGENTS, out.agent) ? 'It says it is ' + AGENTS[out.agent] + '. It asked ' + when + '.' : 'A terminal asked for this ' + when + '.'
      $('pub-link-from').hidden = false
      $('pub-link-far').hidden = out.sameConnection !== false
      $('pub-link-cancel').classList.toggle('primary', out.sameConnection === false)
      allow.classList.toggle('primary', out.sameConnection !== false)
      found = out
    } catch (e) {
      if (e.status === 404) gone()
      else fail(e.status === 401 ? 'Your sign-in ran out. Sign in again.' : e.message)
    } finally {
      allow.disabled = false
      who()
    }
  }
  allow.onclick = async () => {
    fail('')
    if (!session()) {
      await signIn('Sign in to allow it', 'It is free. The same account works in the Mirg app.').catch(() => undefined)
      who()
      // Signing in is not allowing. The page is read from the top again, not with Enter on Allow.
      $('pub-link-title').focus()
      return look()
    }
    if (!found) return look()
    if (found.sameConnection === false && !(await sure('Did you start this yourself?', 'This request came from a different internet connection than yours. If someone sent you this link, press Cancel. Allowing it lets them publish on your account.', 'I started it, allow'))) return
    allow.disabled = true
    try {
      await call('POST', '/publish/link/approve', { code })
      end('Allowed', 'Go back to your terminal. It carries on by itself, and you can close this page.')
    } catch (e) {
      if (e.status === 404) gone()
      else fail(e.message)
    } finally {
      allow.disabled = false
    }
  }
  $('pub-link-cancel').onclick = () => end('Nothing was allowed', 'The code runs out by itself, and you can close this page.')
  who()
  look()
}

// ---------------------------------------------------------------------------------------------

/**
 * site.js counts only the first page of a visit. When this is a later one (someone who came to another page
 * and clicked through to here), one more visit is sent with this page's name, at most once per session, by
 * the same visitor number and the way in that site.js saved. Not for a terminal's link: that is no click-through.
 */
function countClickThrough() {
  if (!/(^|\.)mirg\.ai$/.test(location.hostname)) return
  try {
    const before = window.mirgBefore || {}
    const counted = !before.visit || before.source !== localStorage.getItem('mirg-source')
    const again = sessionStorage.getItem('mirg-visit-publish')
    sessionStorage.setItem('mirg-visit-publish', '1')
    const visitor = store.get('mirg-visitor')
    if (counted || again || !visitor) return
    const way = store.json('mirg-source', null)
    const from = way && Date.now() - way.at < 30 * 86_400_000 ? way : { source: 'direct' }
    const ua = navigator.userAgent
    const platform = /Windows/.test(ua) ? 'windows' : /iPhone|iPad|Android/.test(ua) ? 'mobile' : /CrOS/.test(ua) ? 'chromeos' : /Mac/.test(ua) ? 'mac' : /Linux|X11/.test(ua) ? 'linux' : 'other'
    const body = JSON.stringify({ visitor, kind: 'visit', source: from.source, campaign: from.campaign || null, clickId: from.clickId || null, page: '/publish', platform })
    if (!navigator.sendBeacon || !navigator.sendBeacon(SUPABASE + '/functions/v1/visit', new Blob([body], { type: 'text/plain' }))) {
      fetch(SUPABASE + '/functions/v1/visit', { method: 'POST', body, keepalive: true, headers: { 'content-type': 'text/plain' } }).catch(() => undefined)
    }
  } catch (e) {}
}

const asked = new URLSearchParams(location.search).get('link')
if (asked !== null) {
  showAccount()
  linkTerminal(asked)
} else {
  countClickThrough()
  dropWords()
  show('start')
  showAccount()
  showOffline()
  tidy()
  // What was dropped before a reload.
  draft.get('work').then(async (kept) => {
    if (!kept || work || turn) return
    if (!(Date.now() - kept.at < 86_400_000) || !(kept.files instanceof Map)) return draft.clear()
    const was = await draft.get('details')
    if (work || turn) return
    work = kept
    fill()
    if (was && was.at === kept.at) {
      if (was.slug !== (updating && updating.slug)) choose(creations().find((s) => s.slug === was.slug) || (kept.link && kept.link.slug === was.slug ? kept.link : null))
      $('pub-name').value = was.name
      $('pub-description').value = was.description
      $('pub-listed').checked = was.listed
      $('pub-phone').checked = was.phone
      $('pub-remix').checked = was.remix && kept.source === 'code'
      tags = was.tags || []
      touched = new Set(was.touched)
      setKind(was.kind)
      drawTags()
      buttonWords()
      if (was.picture) setPicture(was.picture, 'own', 'Your picture.')
      else cardNow()
    }
    show('work')
    showPreview()
  })
}

// For the tests: the checks, without a page to drop on.
window.__mirgPublish = {
  readZip,
  findSite,
  check,
  relative,
  findKeys,
  get work() {
    return work
  }
}
