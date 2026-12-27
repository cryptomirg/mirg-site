// Cloud saves (docs/cloud-saves.md): someone on Pro or Max finds a game's progress on every device. This
// file is all of it on mirg.ai: play.js calls it around a game, site.js after a game that was left open.
//
// The progress itself lies on play.mirg.ai, where the games run. Mirg's own page there
// (play.mirg.ai/_mirg/saves, docs/cloud-saves-page.md), in a hidden frame here, takes a snapshot of it
// and puts one in its place. This page holds the sign-in and does the talking to Mirg (functions/saves);
// neither the sign-in nor the account's id ever goes into the frame, and games know nothing of any of this.
//
//   before a game loads   the newest progress is put in place, 3 seconds at most; when this device and
//                         the cloud both have progress of their own, the player chooses
//   while it runs         what changed goes to the cloud, about once a minute; nothing is ever written here
//   when it is left       once more; a page that was closed too fast is made up for on the next visit
//
// Nothing here may cost a save: what gets replaced is kept (on this device, and as an older version in
// the cloud), and whenever something is not certain, the game plays with what is here, as it always did.
// Signed out, or on the free plan: no request, no frame, nothing to see.
;(function () {
  'use strict'
  const root = typeof window === 'undefined' ? globalThis : window

  /**
   * After the question: exactly the chosen progress, on every device, never two in one (coins of the one and
   * purchases of the other). The same in the app: `choices` in docs/cloud-saves-cases.json.
   * 'there': what only this device has goes (`clear`), if all of it is in what was kept of it just before.
   * 'here': what only the cloud's copy has goes up as removed (`gone`), except what is only left out here.
   * `here`: { names, out, unsure }, `cloud`: { names }; names as saves.html gives them, or a plain list.
   */
  function choice(answer, here, cloud) {
    const all = (names) => Array.isArray(names) ? names : ['ls', 'idb'].reduce((l, kind) => l.concat(Object.keys((names && names[kind]) || {})), [])
    const out = here.out || []
    if (answer === 'there') return { clear: !here.unsure && !out.length, gone: [] }
    const mine = all(here.names).concat(out)
    return { clear: false, gone: here.unsure ? [] : all(cloud.names).filter((n) => mine.indexOf(n) < 0).sort() }
  }

  /**
   * What to do with one game's progress: the table in docs/cloud-saves.md. The iPhone app has the same in
   * Swift; both run docs/cloud-saves-cases.json, which says what each field means.
   * Answers { what: 'nothing' | 'put' | 'get' | 'ask' | 'wait', rev }.
   */
  function decide(local, cloud) {
    const say = (what, rev) => ({ what, rev: rev === undefined ? null : rev })
    if (!local.syncable) return say('nothing')
    if (cloud.state === 'offline' || cloud.state === 'error' || cloud.state === 'slow_down') return say('wait')
    if (cloud.state !== 'ok' || (cloud.plan !== 'ok' && cloud.plan !== 'lapsed')) return say('nothing')
    const mayPut = cloud.plan === 'ok'
    // What would write into the game, or ask, waits while it runs.
    const unlessRunning = (what, rev) => (local.running ? say('wait') : say(what, rev))
    const known = (n) => n !== null && n !== undefined

    if (!cloud.has) {
      if (!local.has || !mayPut) return say('nothing')
      return local.owner === 'other' ? unlessRunning('ask') : say('put', known(cloud.rev) ? cloud.rev : 0)
    }
    if (!known(cloud.rev)) return say('wait')
    // An empty device never empties the cloud: a browser may have dropped its storage by itself.
    if (!local.has) return unlessRunning('get', cloud.rev)
    if (!known(local.hash)) return say('wait')
    // The same on both sides, also when the answer to our own put got lost.
    if (local.hash === cloud.hash) return say('nothing', cloud.rev)
    if (local.owner === 'other') return unlessRunning('ask')
    // The cloud holds our own put whose answer never came: only this device has played since.
    if (known(local.sentHash) && local.sentHash === cloud.hash) return mayPut ? say('put', cloud.rev) : say('nothing')
    if (!known(local.rev)) return unlessRunning('ask')
    const unchanged = local.hash === local.syncedHash
    if (cloud.rev === local.rev && (!known(cloud.hash) || cloud.hash === local.syncedHash)) {
      return unchanged ? say('nothing', cloud.rev) : mayPut ? say('put', cloud.rev) : say('nothing')
    }
    if (cloud.rev > local.rev && unchanged) return unlessRunning('get', cloud.rev)
    return unlessRunning('ask')
  }

  if (typeof document === 'undefined') {
    root.mirgSaves = { decide, choice }
    return
  }

  const SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
  const KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
  const PLAY_HOST = 'https://play.mirg.ai'
  const SLUG = /^[a-z0-9-]{3,64}$/
  const SECOND = 1000
  const MINUTE = 60 * SECOND
  const DAY = 24 * 60 * MINUTE
  /** How long a game waits for its progress before it starts with what is here. */
  const WAIT = 3 * SECOND
  /** Between two puts while a game runs, and between two looks at whether something changed. */
  const PUT_EVERY = 60 * SECOND
  const LOOK_EVERY = 15 * SECOND
  /** What a browser still sends for a page that is being closed (it allows 64 KB in all). */
  const LAST_BYTES = 60 * 1024
  const EMPTY = '{"v":1,"ls":{},"idb":[]}'

  // What this page keeps on mirg.ai, in this browser.
  const SESSION_KEY = 'mirg-web-session'
  /** { '<user>': { plan, at, by } }: what Mirg last said of each account's plan. play.html reads it too. */
  const PLAN_KEY = 'mirg-saves-plan'
  /**
   * { games: { '<user>|<slug>': { rev, hash, names, sents, at, tail } }, owner: { <slug>: user } }
   * owner: whose progress lies here; '?user' when it was theirs and someone else has started on it since.
   */
  const RECORDS_KEY = 'mirg-saves'
  /** Whose key is it: kept for the frame, which has no safe place of its own (docs/cloud-saves-page.md). */
  const BOOK_KEY = 'mirg-saves-book'
  /** { <slug>: when } games opened from here whose last progress may not be in the cloud yet. */
  const LEFT_KEY = 'mirg-saves-left'
  const ID_KEY = 'mirg-saves-device'
  /** For the next load of this tab: the earlier progress that was chosen. */
  const WISH_KEY = 'mirg-saves-wish'
  /** { '<user>|<slug>': id } progress of an account that made room for another one's, on the shelf below. */
  const AWAY_KEY = 'mirg-saves-away'

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key)
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
      return true
    } catch (e) {
      return null
    }
  }
  function read(key) {
    try {
      const v = JSON.parse(store(key) || 'null')
      return v && typeof v === 'object' ? v : null
    } catch (e) {
      return null
    }
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

  // ---------- the account ----------

  function session() {
    const s = read(SESSION_KEY)
    return s && s.accessToken && s.refreshToken ? s : null
  }
  /** What a sign-in says of itself: { sub: the account's id, session_id: this sign-in }. Stays in this page. */
  function claims(t) {
    try {
      const d = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
      return d && typeof d === 'object' ? d : {}
    } catch (e) {
      return {}
    }
  }
  /** The account's id; null signed out. */
  function account() {
    const s = session()
    const id = s && claims(s.accessToken).sub
    return typeof id === 'string' && id ? id : null
  }
  /** Which sign-in it is: another one after signing out and in again. */
  const signedIn = () => String((session() && claims(session().accessToken).session_id) || '')
  // A valid sign-in, refreshed if it is about to run out; null when there is none (as favs.js).
  let refreshing = null
  function token() {
    const s = session()
    if (!s) return Promise.resolve(null)
    if (s.expiresAt - Date.now() > MINUTE) return Promise.resolve(s.accessToken)
    refreshing =
      refreshing ||
      fetch(SUPABASE + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { apikey: KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refreshToken })
      })
        .then((r) => {
          if (r.status === 400 || r.status === 401) store(SESSION_KEY, null)
          return r.ok ? r.json() : null
        })
        .then((d) => {
          if (!d || !d.access_token) return null
          store(SESSION_KEY, JSON.stringify({ accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: Date.now() + (d.expires_in || 3600) * 1000, email: (d.user && d.user.email) || s.email }))
          return d.access_token
        })
        .finally(() => {
          refreshing = null
        })
    return refreshing
  }

  /** What is known of this account's plan: 'ok', 'lapsed', 'free', or null (not known, or long ago). */
  function plan() {
    const me = account()
    const all = read(PLAN_KEY)
    const p = me && all && has(all, me) && all[me]
    if (!p) return null
    if (p.plan === 'ok' || p.plan === 'lapsed') return p.plan
    // Asked again after a day, and after the next sign-in: a plan may have begun since. (The pages that
    // learn of a new plan forget this: subscribed.html, create.js.)
    return Date.now() - p.at < (p.plan === 'free' ? DAY : 60 * MINUTE) && p.by === signedIn() ? p.plan : null
  }
  function rememberPlan(user, value) {
    const all = read(PLAN_KEY) || {}
    all[user] = { plan: value, at: Date.now(), by: signedIn() }
    // The accounts of one computer, not of all who ever signed in here.
    Object.keys(all).sort((x, y) => (all[y].at || 0) - (all[x].at || 0)).slice(6).forEach((k) => delete all[k])
    store(PLAN_KEY, JSON.stringify(all))
  }
  /** Whether games wait for this account's progress. */
  function on() {
    const p = plan()
    return (p === 'ok' || p === 'lapsed') && able()
  }
  /** Web Locks keep two tabs apart; a browser without them stays as it is today. */
  function able() {
    return Boolean(navigator.locks && navigator.locks.request && root.fetch && root.indexedDB && window.top === window)
  }

  // ---------- Mirg's server ----------

  /**
   * Asks functions/saves for this account, and only while it is the one signed in: someone else may have
   * signed in in another tab. Always answers: { state: 'ok', ... } or { state: why not, wait }.
   */
  async function cloud(user, body) {
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), 20 * SECOND)
    try {
      const t = await token()
      if (!t) return { state: session() ? 'offline' : 'signin' }
      if (!user || claims(t).sub !== user) return { state: 'signin' }
      const r = await fetch(SUPABASE + '/functions/v1/saves', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + t, apikey: KEY, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: stop.signal
      })
      const out = await r.json().catch(() => null)
      // A list without its games says nothing, least of all that there are none.
      if (r.ok && out && body.action === 'list' && !Array.isArray(out.games)) return { state: 'error' }
      if (r.ok && out && typeof out === 'object') return Object.assign({}, out, { state: 'ok' })
      const error = (out && out.error) || {}
      if (typeof error.code === 'string') return { state: error.code, wait: Number(error.wait) || 0 }
      return { state: r.status === 404 ? 'missing' : 'error' }
    } catch (e) {
      return { state: 'offline' }
    } finally {
      clearTimeout(timer)
    }
  }
  /** The states decide() knows; anything else is a failure of the moment. */
  const stateFor = (s) => (['ok', 'offline', 'slow_down', 'missing', 'signin', 'gone'].indexOf(s) >= 0 ? s : 'error')

  /** This device's name in the question on another one: never the owner's name for it. */
  function deviceName() {
    const ua = navigator.userAgent
    if (/iPhone|iPod/.test(ua)) return 'iPhone (web)'
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad (web)'
    if (/Android/.test(ua)) return 'Android'
    if (/CrOS/.test(ua)) return 'Chromebook'
    if (/Windows/.test(ua)) return 'Windows'
    if (/Macintosh/.test(ua)) return 'Mac'
    return /Linux/.test(ua) ? 'Linux' : 'Computer'
  }

  /**
   * A random name for this browser, made here once: with it the server tells two devices of the same kind
   * apart, so that what the other one saved is always kept. Never shown, and sent to nobody else.
   */
  function deviceId() {
    let id = store(ID_KEY)
    if (typeof id === 'string' && /^[a-z0-9-]{8,40}$/.test(id)) return id
    id = root.crypto && crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
    store(ID_KEY, id)
    return id
  }

  // ---------- what this browser remembers ----------

  function records() {
    const r = read(RECORDS_KEY) || {}
    return { games: r.games && typeof r.games === 'object' ? r.games : {}, owner: r.owner && typeof r.owner === 'object' ? r.owner : {} }
  }
  function record(user, slug) {
    const r = records().games
    const k = user + '|' + slug
    return Object.assign({ rev: null, hash: null, names: null, sents: [], at: 0, tail: null, out: [], gone: [] }, has(r, k) && r[k])
  }
  /**
   * What a save leaves out and what the game removed (saves.html, leftOut): told by every `take` and `put`,
   * and passed on to the next. `newer`: a copy from the cloud, which knows better.
   */
  function lists(rec, newer) {
    const n = newer || { out: [], gone: [] }
    const not = (l, o) => (l || []).filter((x) => (o || []).indexOf(x) < 0)
    return { out: (n.out || []).concat(not(rec.out, n.gone)), gone: (n.gone || []).concat(not(rec.gone, n.out)) }
  }
  /** `sents`: the last three snapshots sent without an answer, { hash, at }, newest last. */
  const sending = (rec, hash, at) => rec.sents.filter((x) => x.hash !== hash).concat([{ hash, at }]).slice(-3)
  const wasSent = (rec, hash) => rec.sents.some((x) => x.hash === hash)
  /** Changes one game's record, and (with `owner`) whose progress lies here. False: it could not be kept. */
  function remember(user, slug, change, owner) {
    const all = records()
    all.games[user + '|' + slug] = Object.assign(record(user, slug), change)
    if (owner) all.owner[slug] = user
    return store(RECORDS_KEY, JSON.stringify(all)) === true
  }
  /** 'me', 'other', 'mixed' (mine, but someone else has started on it since), or null: not known. */
  function ownerOf(user, slug) {
    const o = records().owner
    if (!has(o, slug) || !o[slug]) return null
    return o[slug] === user ? 'me' : o[slug] === '?' + user ? 'mixed' : 'other'
  }
  const notMine = (g) => ['other', 'mixed'].indexOf(ownerOf(g.user, g.slug)) >= 0
  /** The game starts for `user` (null: signed out) on what lies here. */
  function startsOn(user, slug, syncs) {
    const all = records()
    const o = has(all.owner, slug) ? all.owner[slug] : ''
    // Nobody's yet: whoever is signed in. Their own again, and there is nothing to compare it with: theirs.
    const now = !o || (o === '?' + user && !syncs) ? user : o === user || o.charAt(0) === '?' ? o : '?' + o
    if (!now || now === o) return
    all.owner[slug] = now
    store(RECORDS_KEY, JSON.stringify(all))
  }
  function left(slug, when) {
    const l = read(LEFT_KEY) || {}
    if (when) l[slug] = when
    else delete l[slug]
    store(LEFT_KEY, Object.keys(l).length ? JSON.stringify(l) : null)
  }

  // Progress that is about to be replaced on this device is kept here first: the last ten of each game,
  // for 30 days. (On mirg.ai's own storage, out of the games' reach.)
  function shelf(mode, work) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('mirg-saves-kept', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('kept', { keyPath: 'id', autoIncrement: true })
      req.onerror = () => reject(req.error)
      req.onblocked = () => reject(new Error('blocked'))
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => db.close()
        const tx = db.transaction(['kept'], mode)
        let out
        tx.oncomplete = () => (db.close(), resolve(out))
        tx.onabort = () => (db.close(), reject(tx.error))
        work(tx.objectStore('kept'), (v) => (out = v))
      }
    })
  }
  /** Answers its number on the shelf, or 0 when it could not be kept. */
  function keepHere(user, slug, data, why) {
    const away = read(AWAY_KEY) || {}
    const held = Object.keys(away).map((k) => away[k])
    return shelf('readwrite', (s, answer) => {
      s.add({ user, slug, data, why, at: Date.now() }).onsuccess = (e) => answer(e.target.result)
      s.getAll().onsuccess = (e) => {
        const mine = e.target.result.filter((k) => k.slug === slug && k.user === user).sort((a, b) => b.id - a.id)
        // What a page closed in the middle of a write left behind never pushes out the others.
        const found = mine.filter((k) => k.why === 'recovered')
        const kept = mine.filter((k) => k.why !== 'recovered')
        e.target.result.forEach((k) => {
          if (held.indexOf(k.id) < 0 && (kept.indexOf(k) >= 10 || found.indexOf(k) >= 2 || Date.now() - k.at > 30 * DAY)) s.delete(k.id)
        })
      }
    }).catch(() => 0)
  }

  // Two people on one computer: when one's progress makes room for the other's, it is theirs still. It
  // waits on the shelf under their account, and is back when they open the game again, on any plan.
  async function putAway(slug, data) {
    const owner = String(records().owner[slug] || '').replace('?', '')
    if (!owner) return false
    const id = await keepHere(owner, slug, data, 'away')
    if (!id) return false
    const away = read(AWAY_KEY) || {}
    away[owner + '|' + slug] = id
    return store(AWAY_KEY, JSON.stringify(away)) === true
  }
  const isAway = (user, slug) => has(read(AWAY_KEY) || {}, user + '|' + slug)
  /** This account's progress back in its place, if another account's lies there now. Before the game starts. */
  async function comeBack(g) {
    if (!isAway(g.user, g.slug)) return
    const over = () => {
      const away = read(AWAY_KEY) || {}
      delete away[g.user + '|' + g.slug]
      store(AWAY_KEY, Object.keys(away).length ? JSON.stringify(away) : null)
    }
    if (ownerOf(g.user, g.slug) !== 'other') return over()
    const id = read(AWAY_KEY)[g.user + '|' + g.slug]
    const kept = await shelf('readonly', (s, answer) => (s.get(id).onsuccess = (e) => answer(e.target.result))).catch(() => null)
    if (!kept) return
    const h = await call('hash', { slug: g.slug, data: kept.data })
    const now = await call('take', { slug: g.slug, names: h.names, open: await running() })
    if (!h.ok || !now.ok || now.playing || g.running) return
    if (now.has && !(await putAway(g.slug, now.data))) return
    if (g.running || account() !== g.user) return
    g.phase = 'writing'
    const r = await call('put', Object.assign({ slug: g.slug, data: kept.data, names: bothNames(h.names, now.names), clear: true }, lists(record(g.user, g.slug))))
    if (r.ok) {
      remember(g.user, g.slug, { out: r.out, gone: r.gone }, true)
      over()
    }
    g.phase = ''
  }

  // ---------- Mirg's page on the games' address ----------

  // Games are on the same address as that page, so a game that could reach the frame could answer in its
  // name. So the frame stands in a closed shadow root: from there it is not among parent.frames, has no
  // name to open it by, and never speaks to anyone but this page. And should a game reach it all the
  // same: while a game runs here (`live`), only answers about that game's own progress count.
  let frame = null
  let asked = 0
  const waiting = {}
  function helper() {
    if (frame) return frame.ready
    const host = document.createElement('div')
    host.hidden = true
    host.setAttribute('aria-hidden', 'true')
    const el = document.createElement('iframe')
    el.title = 'Saves'
    el.setAttribute('sandbox', 'allow-scripts allow-same-origin')
    const me = (frame = { el, host })
    me.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('late')), 12 * SECOND)
      el.addEventListener('load', () => {
        // "Loaded" is also said of the browser's own error page: only an answer counts.
        waiting.hello = () => (clearTimeout(timer), resolve(me))
        el.contentWindow.postMessage({ mirgSaves: 1, id: 'hello', op: 'hello', args: {} }, PLAY_HOST)
        setTimeout(() => reject(new Error('no answer')), 5 * SECOND)
      })
    })
    me.ready.catch(() => drop(me))
    el.src = PLAY_HOST + '/_mirg/saves'
    host.attachShadow({ mode: 'closed' }).appendChild(el)
    document.body.appendChild(host)
    return me.ready
  }
  function drop(f) {
    f.host.remove()
    if (frame === f) frame = null
  }
  window.addEventListener('message', (e) => {
    const d = e.data
    if (!frame || e.source !== frame.el.contentWindow || e.origin !== PLAY_HOST || !d || d.mirgSaves !== 1) return
    if (d.wrote === true) return wrote()
    if (typeof d.opened === 'string') return void (current && current.slug === d.opened && d.at > 0 && (current.opened = d.at))
    if (!has(waiting, d.id)) return
    const answer = waiting[d.id]
    delete waiting[d.id]
    answer(d.result && typeof d.result === 'object' ? d.result : { ok: false, error: 'busy' })
  })
  const isLive = () => Boolean(current && current.live)
  /** One call to that page. The book goes along and comes back, one call at a time over all tabs. */
  async function call(op, args) {
    const allowed = () => !isLive() || (args.slug === current.slug && (op === 'take' || op === 'hash'))
    try {
      if (!allowed()) return { ok: false, error: 'busy' }
      const f = await helper()
      return await navigator.locks.request('mirg-saves-book', async () => {
        if (!allowed()) return { ok: false, error: 'busy' }
        const id = 's' + ++asked
        const book = read(BOOK_KEY)
        const answer = await new Promise((resolve) => {
          waiting[id] = resolve
          setTimeout(() => {
            if (!has(waiting, id)) return
            delete waiting[id]
            // A write that hangs ends with its page. The next call finds its note and puts everything back.
            drop(f)
            resolve({ ok: false, error: 'busy' })
          }, op === 'put' ? 20 * SECOND : 12 * SECOND)
          f.el.contentWindow.postMessage({ mirgSaves: 1, id, op, args: Object.assign({ book, done: ended(book), live: isLive(), alone: record(account(), args.slug).alone }, args) }, PLAY_HOST)
        })
        if (op === 'hash' || !answer.book) return answer
        if (isLive()) {
          store(BOOK_KEY, JSON.stringify(ownOnly(book, answer.book, current.slug)))
          return answer
        }
        store(BOOK_KEY, JSON.stringify(answer.book))
        const r = answer.recovered
        if (r && SLUG.test(r.slug) && account()) await keepHere(account(), r.slug, String(r.data), 'recovered')
        return answer
      })
    } catch (e) {
      return { ok: false, error: 'busy' }
    }
  }
  /**
   * The book after a look while a game runs here: as it was, plus the names that game alone wrote.
   * All else is found by the next look without a game: until then the book says this one was open.
   */
  function ownOnly(before, after, slug) {
    const o = (x) => (x && typeof x === 'object' ? x : {})
    const seen = o(after.seen)
    const b = before && before.v === 1 && before.seen ? before : { v: 1, at: 0, seen: { ls: o(seen.ls), idb: o(seen.idb) } }
    b.open = (Array.isArray(b.open) ? b.open : []).filter((x) => x !== slug).concat([slug])
    b.own = o(b.own)
    for (const kind of ['ls', 'idb']) {
      const own = (b.own[kind] = o(b.own[kind]))
      const said = o(o(after.own)[kind])
      for (const name of Object.keys(said)) {
        if (name === '__proto__' || !Array.isArray(said[name].by) || said[name].by.join() !== slug) continue
        const had = has(own, name) ? [].concat(own[name].by || [], own[name].may || []) : []
        if (had.some((x) => x !== slug)) continue
        own[name] = { by: [slug] }
        const h = o(seen[kind])[name]
        if (typeof h === 'string') o(b.seen[kind])[name] = h
      }
    }
    return b
  }
  /**
   * Of the games the book still counts as open: those whose page was closed right after a look at them.
   * New names that appeared since are another game's, if one was opened after it.
   */
  const wellSeen = (t) => t.looked > 0 && t.closed - t.looked < LOOK_EVERY
  function ended(book) {
    const open = (book && Array.isArray(book.open) && book.open) || []
    const games = records().games
    return open.filter((slug) => Object.keys(games).some((k) => k.slice(k.indexOf('|') + 1) === slug && games[k].tail && wellSeen(games[k].tail)))
  }
  /** The games open on this browser's play pages now (each holds a lock while its game runs). */
  async function running() {
    const all = await navigator.locks.query().catch(() => ({ held: [] }))
    return all.held.map((l) => l.name).filter((n) => n.indexOf('mirg-saves-play|') === 0).map((n) => n.slice(16)).filter((s, i, l) => SLUG.test(s) && l.indexOf(s) === i)
  }

  // ---------- one game ----------

  const inBoth = (a, b) => {
    const of = (kind) => Object.fromEntries(Object.entries((a && a[kind]) || {}).filter((e) => b && b[kind] && has(b[kind], e[0])))
    return { ls: of('ls'), idb: of('idb') }
  }
  const bothNames = (a, b) => ({ ls: Object.assign({}, a && a.ls, b && b.ls), idb: Object.assign({}, a && a.idb, b && b.idb) })

  /**
   * What is here and what is in the cloud, as decide() wants it. `g`: { user, slug, title, running }.
   * The cloud's copy is fetched whenever it is not the one last synced here: its content has to be
   * compared, and it names keys that this device may have from before Mirg looked.
   */
  async function survey(g) {
    const rec = record(g.user, g.slug)
    const take = async (names, theirs) => {
      const taken = Date.now()
      return Object.assign(await call('take', { ...lists(rec, theirs), slug: g.slug, base: rec.names, names: bothNames(names, g.names), light: g.running, also: g.running ? [g.slug] : [], open: g.running ? undefined : await running() }), { taken })
    }
    const parts = await Promise.all([cloud(g.user, { action: 'list' }), take(rec.names)])
    const list = parts[0]
    let mine = parts[1]
    const there = { state: stateFor(list.state), plan: null, has: false, rev: null, hash: null }
    let theirs = null
    if (list.state === 'ok') {
      there.plan = list.plan
      rememberPlan(g.user, list.plan)
      const row = (Array.isArray(list.games) ? list.games : []).filter((r) => r.slug === g.slug)[0]
      if (row) {
        there.rev = row.rev
        there.has = row.bytes > EMPTY.length
        // With another account's progress lying here, their own has to be at hand for the question.
        if (row.rev === rec.rev && ownerOf(g.user, g.slug) !== 'other' && ownerOf(g.user, g.slug) !== 'mixed') there.hash = rec.hash
        else if (there.has) {
          theirs = g.theirs && g.theirs.rev === row.rev ? g.theirs : await copy(g, row)
          if (theirs.state) there.state = theirs.state
          else {
            g.theirs = theirs
            there.rev = theirs.rev
            there.has = theirs.has
            there.hash = theirs.hash
            mine = await take(bothNames(rec.names, theirs.names), theirs)
          }
        }
      }
    }
    const owner = ownerOf(g.user, g.slug)
    const here = {
      has: Boolean(mine.ok && mine.has),
      hash: mine.ok ? mine.hash : null,
      rev: rec.rev,
      syncedHash: rec.hash,
      sentHash: wasSent(rec, there.hash) ? there.hash : rec.sents.length ? rec.sents[rec.sents.length - 1].hash : null,
      owner: owner === 'mixed' ? (mine.ok && rec.hash !== null && mine.hash === rec.hash ? 'me' : 'other') : owner,
      syncable: Boolean(mine.ok) || mine.error === 'busy',
      // Also when its own page is open somewhere (a tab from before, a bookmark): never written into.
      running: Boolean(g.running || (mine.ok && mine.playing))
    }
    // Not played on: only a name another game writes too has left the save (saves.html, EXTRA).
    if (mine.ok && rec.hash && mine.hash !== rec.hash && !mine.changed && !mine.lost) {
      if (there.hash === rec.hash) there.hash = mine.hash
      here.syncedHash = mine.hash
    }
    // No answer from the frame in time: the moment's trouble, like a lost connection.
    if (!mine.ok && mine.error === 'busy') there.state = 'error'
    // Another game emptied this address's storage. What is left of the save is not the player's doing:
    // it counts as nothing here (the cloud's copy comes back), or, played on since, as a question.
    if (mine.ok && mine.lost && there.has) {
      if (!mine.changed) here.has = false
      else here.rev = here.syncedHash = here.sentHash = null
    }
    return { rec, mine, theirs, here, there }
  }
  /** The cloud's copy with its hash and names: { rev, at, device, data, has, hash, names }, or { state }. */
  async function copy(g, row) {
    const got = await cloud(g.user, { action: 'get', slug: g.slug })
    if (got.state !== 'ok') return { state: stateFor(got.state) }
    const data = typeof got.data === 'string' ? got.data : JSON.stringify(got.data)
    const h = await call('hash', { slug: g.slug, data })
    // A copy this page cannot read (from a later version of it): nothing is done with it, or to it.
    if (!h.ok) return { state: h.error === 'busy' ? 'error' : 'missing' }
    return { rev: got.rev, at: got.at || (row && row.at) || 0, device: String(got.device || ''), data, has: h.has, hash: h.hash, names: h.names, out: h.out, gone: h.gone }
  }

  /** Sends a snapshot. Answers 'ok', 'conflict' or why not. */
  async function put(g, mine, base) {
    // Never someone else's progress, and never half of one's own (docs/cloud-saves-page.md, `unsure`).
    if (notMine(g) || mine.unsure) return 'wait'
    const at = Date.now()
    g.putAt = at
    g.puts = (g.puts || []).filter((t) => at - t < 60 * MINUTE).concat([at])
    // Written down before it is sent: when the answer gets lost, the cloud's copy is known to be ours.
    if (!remember(g.user, g.slug, { sents: sending(record(g.user, g.slug), mine.hash, at) })) return 'error'
    const r = await cloud(g.user, { action: 'put', slug: g.slug, base, device: deviceName(), by: deviceId(), at, data: mine.data })
    if (r.state === 'ok' && r.conflict) return 'conflict'
    if (r.state === 'ok' && r.rev) {
      synced(g, mine, r.rev)
      return 'ok'
    }
    if (r.state === 'slow_down') g.quietUntil = Date.now() + Math.max(r.wait, 30) * SECOND
    else if (r.state === 'plan') rememberPlan(g.user, 'lapsed')
    if (['plan', 'too_big', 'full', 'gone', 'signin', 'missing', 'bad_request'].indexOf(r.state) >= 0) g.off = true
    return r.state
  }
  /** Up to then nothing here is missing in the cloud (the `tail` of a page that closes). */
  const saw = (g, what) => !what.unsure && what.taken > (g.seen || 0) && (g.seen = what.taken)
  /** Here and the cloud are the same now. */
  function synced(g, what, rev) {
    remember(g.user, g.slug, { rev, hash: what.hash, names: what.names, out: what.out || [], gone: what.gone || [], sents: [], at: Date.now(), tail: null }, true)
    if (g.latest && g.latest.hash === what.hash) g.latest = null
    saw(g, what)
  }

  /** Puts the cloud's copy in place of what is here; what was here is kept first. */
  async function bring(g, s, why) {
    const theirs = s.theirs || (await copy(g))
    if (theirs.state || g.running || account() !== g.user) return false
    if (s.mine.has && ownerOf(g.user, g.slug) === 'other') {
      if (!(await putAway(g.slug, s.mine.data))) return false
    } else if (s.mine.has) {
      const kept = await keepHere(g.user, g.slug, s.mine.data, why)
      // Not kept here: fine only when the cloud still has it, as the version before this one.
      if (!kept && s.mine.hash !== s.rec.hash) return false
    }
    // Someone else may have signed in in another tab meanwhile.
    if (g.running || account() !== g.user) return false
    const phase = g.phase
    g.phase = 'writing'
    const taken = Date.now()
    // Never two people's progress in one, nor two of one player's: then what is not in the copy goes.
    // Else it stays (leftOut).
    const r = await call('put', { ...lists(s.rec), clear: notMine(g) || s.clear === true, slug: g.slug, data: theirs.data, names: bothNames(bothNames(s.rec.names, theirs.names), s.mine.names) })
    if (!r.ok && r.error === 'busy') await call('look', { light: true })
    g.phase = phase
    if (!r.ok) return false
    // Written by an old tab of the game since the look: that is kept as well.
    if (typeof r.old === 'string' && r.oldHash !== s.mine.hash) await keepHere(g.user, g.slug, r.old, why)
    synced(g, Object.assign(r, { taken }), theirs.rev)
    return true
  }

  /** Looks, decides and does it. `asks`: whether the player may be asked now. Answers what was decided. */
  async function settle(g, asks, again) {
    // After a conflict once more, and then not before the next look.
    for (let round = 0; round < 2; round++) {
      const s = await survey(g)
      if (g.running) s.here.running = true
      if (!s.here.running && (await onlyTheTail(g, s))) {
        s.here.syncedHash = s.here.hash
        s.clear = choice('there', s.mine, s.theirs).clear
      }
      const d = decide(s.here, s.there)
      if (d.what === 'nothing') {
        if (d.rev !== null && s.mine.ok) synced(g, s.mine, d.rev)
        return 'nothing'
      }
      if (d.what === 'wait') return 'wait'
      if (d.what === 'put') {
        // The game need not wait for this: what it plays with is here already.
        const sent = put(g, s.mine, d.rev)
        if (!g.running && !asks) {
          if ((await sent) === 'conflict') continue
        } else sent.then((how) => how === 'conflict' && !again && settle(g, false, true)).catch(() => {})
        return 'put'
      }
      if (g.running || s.here.running) return 'wait'
      if (d.what === 'get') return (await bring(g, s, 'newer')) ? 'get' : 'wait'
      if (!asks) return 'ask'
      return await choose(g, s)
    }
    return 'wait'
  }

  // A page that closes sends what it saw last, up to 15 seconds old, and games write once more while they
  // close. On another device the player went on from what was sent; back here, those last seconds would
  // look like progress of its own, and every change of device would end in a question. So: when this
  // device's page was closed, what it sent did arrive, and only those seconds are new here, it counts as
  // not played on. They are kept all the same, on this device and as a version in the cloud. As soon as
  // the game was opened again since, by whomever and however (its page notes when), this is over.
  async function onlyTheTail(g, s) {
    const t = s.rec.tail
    if (!t || !s.theirs || !s.here.has || s.here.owner !== 'me' || s.there.plan !== 'ok' || s.here.hash === s.rec.hash || s.mine.lost) return false
    if (!(s.there.rev > (s.rec.rev || 0)) || s.there.hash === s.here.hash || wasSent(s.rec, s.there.hash)) return false
    if (!(t.closed - t.taken <= LOOK_EVERY + 5 * SECOND) || !t.opened || s.mine.opened !== t.opened) return false
    // Some games write nothing until they close, and then it is the whole visit: only when this one was seen
    // to write while it was played, or the visit was short.
    if (!t.moved && t.closed - t.opened > 30 * SECOND) return false
    if (s.rec.sents.length) {
      const v = await cloud(g.user, { action: 'versions', slug: g.slug })
      if (v.state !== 'ok' || !Array.isArray(v.versions) || !v.versions.some((x) => x.at === s.rec.sents[s.rec.sents.length - 1].at)) return false
    }
    // Not safe in the cloud: then it is a question after all.
    return (await cloud(g.user, { action: 'keep', slug: g.slug, device: deviceName(), by: deviceId(), at: t.closed, data: s.mine.data })).state === 'ok'
  }

  // ---------- the question ----------

  /** The player chooses between what is here and what is in the cloud; the other one is kept. */
  async function choose(g, s) {
    // Until the choice is carried out: the game waits for all of it.
    g.phase = 'asking'
    try {
      return await chosen(g, s, await question(g, s))
    } finally {
      g.phase = ''
    }
  }
  async function chosen(g, s, answer) {
    if (account() !== g.user) return (g.off = true), 'later'
    if (answer === 'here') {
      if (!s.theirs) {
        remember(g.user, g.slug, { rev: null, hash: null, names: null, sents: [] }, true)
        put(g, s.mine, s.there.rev || 0)
        return 'here'
      }
      // The cloud's copy is about to be the older one, and those make room in time: first it is kept for
      // sure. Did that fail, nothing is sent, and the question comes again the next time. (Without a plan
      // nothing is sent anyway: the cloud's copy stays the newest there is.)
      const safe = s.there.plan !== 'ok' ? { state: 'ok' } : (await cloud(g.user, { action: 'keep', slug: g.slug, device: s.theirs.device, at: s.theirs.at, data: s.theirs.data }))
      if (safe.state !== 'ok') return (g.off = true), 'later'
      if (account() !== g.user) return (g.off = true), 'later'
      // From now on what is here is what was played after the cloud's copy, so should the put fail, a later one goes on.
      const only = choice('here', s.mine, s.theirs).gone
      const said = { out: s.mine.out, gone: only.concat(s.mine.gone.filter((n) => only.indexOf(n) < 0)) }
      const names = inBoth(s.theirs.names, s.mine.names)
      remember(g.user, g.slug, { rev: s.theirs.rev, hash: s.theirs.hash, names, ...said, sents: [], at: Date.now() }, true)
      if (s.there.plan === 'ok') {
        // The same once more, now saying what is not part of it. Not to be had: then with the next look.
        const mine = only.length ? await call('take', { ...said, slug: g.slug, base: names, names: s.mine.names, open: await running() }) : s.mine
        if (mine.ok) put(g, mine, s.theirs.rev)
      }
      return 'here'
    }
    if (answer === 'there') {
      // First what is here is safe in the cloud (and on this device, bring); else nothing is replaced, and
      // the question comes again the next time. Never another account's: that stays on this device.
      const safe = s.there.plan !== 'ok' || s.here.owner === 'other' ? { state: 'ok' } : await cloud(g.user, { action: 'keep', slug: g.slug, device: deviceName(), by: deviceId(), at: s.rec.at || Date.now(), data: s.mine.data })
      if (safe.state !== 'ok') return (g.off = true), 'later'
      s.clear = choice('there', s.mine, s.theirs).clear
      // (`mixed` is what "Earlier progress" shows of what only this device has.)
      return (await bring(g, s, ownerOf(g.user, g.slug) === 'mixed' ? 'mixed' : 'chosen')) ? 'there' : 'wait'
    }
    if (answer === 'new') {
      if (!(await (ownerOf(g.user, g.slug) === 'other' ? putAway(g.slug, s.mine.data) : keepHere(g.user, g.slug, s.mine.data, 'mixed')))) return 'wait'
      if (account() !== g.user) return 'wait'
      const r = await call('put', { slug: g.slug, data: EMPTY, names: s.mine.names, clear: true })
      if (r.ok) remember(g.user, g.slug, { rev: null, hash: null, names: null, out: r.out, gone: [], sents: [] }, true)
      return r.ok ? 'new' : 'wait'
    }
    // Closed without an answer: play with what is here, change nothing, ask the next time.
    g.off = true
    return 'later'
  }

  // The question in the visitor's language, as words.js picks it (the rest of the page is English).
  const WORDS = {
    en: ['Which progress do you want to use?', '{game} was played in two places. The other one is kept for 30 days.', 'This device', '{game} was played here with another Mirg account.', 'Start new', 'Another account', 'Getting your progress…', 'Earlier progress', 'Play this one', 'Your progress now is kept as well.', 'No earlier progress of {game} is kept yet.', 'Try again later.', 'Close'],
    es: ['¿Qué progreso quieres usar?', 'Se ha jugado a {game} en dos sitios. El otro se guarda 30 días.', 'Este dispositivo', 'Aquí se ha jugado a {game} con otra cuenta de Mirg.', 'Empezar de nuevo', 'Otra cuenta', 'Cargando tu progreso…', 'Progreso anterior', 'Jugar con este', 'Tu progreso actual también se guarda.', 'Aún no hay progreso anterior guardado de {game}.', 'Inténtalo más tarde.', 'Cerrar'],
    pt: ['Qual progresso você quer usar?', '{game} foi jogado em dois lugares. O outro fica guardado por 30 dias.', 'Este dispositivo', '{game} foi jogado aqui com outra conta Mirg.', 'Começar do zero', 'Outra conta', 'Carregando seu progresso…', 'Progresso anterior', 'Jogar com este', 'Seu progresso atual também fica guardado.', 'Ainda não há progresso anterior de {game} guardado.', 'Tente mais tarde.', 'Fechar'],
    ru: ['Какой прогресс использовать?', 'В {game} играли на двух устройствах. Другой прогресс хранится 30 дней.', 'Это устройство', 'Здесь в {game} играли с другого аккаунта Mirg.', 'Начать заново', 'Другой аккаунт', 'Загружаем ваш прогресс…', 'Прежний прогресс', 'Играть с этим', 'Текущий прогресс тоже сохранится.', 'Прежнего прогресса в {game} пока нет.', 'Попробуйте позже.', 'Закрыть'],
    fr: ['Quelle progression veux-tu utiliser ?', '{game} a été joué à deux endroits. L’autre est gardée 30 jours.', 'Cet appareil', '{game} a été joué ici avec un autre compte Mirg.', 'Recommencer à zéro', 'Autre compte', 'Chargement de ta progression…', 'Progression précédente', 'Jouer avec celle-ci', 'Ta progression actuelle est gardée aussi.', 'Aucune progression précédente de {game} n’est encore gardée.', 'Réessaie plus tard.', 'Fermer'],
    de: ['Welchen Spielstand möchtest du nehmen?', '{game} wurde an zwei Orten gespielt. Der andere wird 30 Tage aufgehoben.', 'Dieses Gerät', '{game} wurde hier mit einem anderen Mirg-Konto gespielt.', 'Neu anfangen', 'Anderes Konto', 'Dein Spielstand wird geladen…', 'Früherer Spielstand', 'Diesen spielen', 'Dein jetziger Spielstand wird auch aufgehoben.', 'Von {game} ist noch kein früherer Spielstand da.', 'Versuch es später noch einmal.', 'Schließen'],
    tr: ['Hangi ilerlemeyi kullanmak istiyorsun?', '{game} iki yerde oynandı. Diğeri 30 gün saklanır.', 'Bu cihaz', '{game} burada başka bir Mirg hesabıyla oynandı.', 'Yeniden başla', 'Başka hesap', 'İlerlemen getiriliyor…', 'Önceki ilerleme', 'Bununla oyna', 'Şimdiki ilerlemen de saklanır.', '{game} için henüz önceki ilerleme yok.', 'Daha sonra tekrar dene.', 'Kapat'],
    ar: ['أي تقدم تريد استخدامه؟', 'تم لعب {game} في مكانين. نحتفظ بالآخر لمدة 30 يومًا.', 'هذا الجهاز', 'تم لعب {game} هنا بحساب Mirg آخر.', 'ابدأ من جديد', 'حساب آخر', 'جارٍ جلب تقدمك…', 'التقدم السابق', 'العب بهذا', 'سنحتفظ بتقدمك الحالي أيضًا.', 'لا يوجد تقدم سابق محفوظ في {game} بعد.', 'حاول مرة أخرى لاحقًا.', 'إغلاق'],
    hi: ['आप कौन-सी प्रगति इस्तेमाल करना चाहते हैं?', '{game} दो जगह खेला गया है। दूसरी प्रगति 30 दिन तक रखी जाएगी।', 'यह डिवाइस', 'यहाँ {game} किसी दूसरे Mirg खाते से खेला गया है।', 'नए सिरे से शुरू करें', 'दूसरा खाता', 'आपकी प्रगति लाई जा रही है…', 'पिछली प्रगति', 'इसे खेलें', 'आपकी अभी की प्रगति भी रखी जाएगी।', '{game} की कोई पिछली प्रगति अभी नहीं है।', 'बाद में फिर कोशिश करें।', 'बंद करें'],
    id: ['Progres mana yang ingin kamu pakai?', '{game} dimainkan di dua tempat. Yang lain disimpan selama 30 hari.', 'Perangkat ini', '{game} dimainkan di sini dengan akun Mirg lain.', 'Mulai dari awal', 'Akun lain', 'Mengambil progresmu…', 'Progres sebelumnya', 'Mainkan yang ini', 'Progresmu sekarang juga disimpan.', 'Belum ada progres sebelumnya untuk {game}.', 'Coba lagi nanti.', 'Tutup'],
    ja: ['どちらの進行状況を使いますか？', '{game}は2か所でプレイされています。もう一方は30日間保存されます。', 'このデバイス', 'ここでは別のMirgアカウントで{game}がプレイされています。', '最初から始める', '別のアカウント', '進行状況を読み込み中…', '以前の進行状況', 'これでプレイ', '今の進行状況も保存されます。', '{game}の以前の進行状況はまだありません。', 'あとでもう一度お試しください。', '閉じる'],
    ko: ['어떤 진행 상황을 사용할까요?', '{game}을(를) 두 곳에서 플레이했습니다. 다른 하나는 30일 동안 보관됩니다.', '이 기기', '여기서 다른 Mirg 계정으로 {game}을(를) 플레이했습니다.', '새로 시작', '다른 계정', '진행 상황을 불러오는 중…', '이전 진행 상황', '이것으로 플레이', '지금 진행 상황도 보관됩니다.', '{game}의 이전 진행 상황이 아직 없습니다.', '나중에 다시 시도하세요.', '닫기'],
    zh: ['你想使用哪个进度？', '你在两个地方玩过 {game}。另一个进度会保留 30 天。', '此设备', '有人在这里用另一个 Mirg 账号玩过 {game}。', '重新开始', '另一个账号', '正在获取你的进度…', '以前的进度', '玩这个', '你现在的进度也会保留。', '{game} 还没有以前的进度。', '请稍后再试。', '关闭']
  }
  function lang() {
    const l = root.mirgWords && root.mirgWords.lang
    return l && has(WORDS, l) && !root.mirgWords.original() ? l : 'en'
  }
  const word = (i, title) => WORDS[lang()][i].replace('{game}', () => title)
  function hereName() {
    if (lang() !== 'en') return word(2)
    const d = deviceName()
    return /^iPhone/.test(d) ? 'This iPhone' : /^iPad/.test(d) ? 'This iPad' : d === 'Android' ? 'This phone' : 'This computer'
  }
  /** "10 minutes ago", "yesterday"; nothing when the time is not known. */
  function ago(at) {
    if (!at || !(at > Date.UTC(2020, 0, 1))) return ''
    const s = Math.min(0, Math.round((at - Date.now()) / 1000))
    const f = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' })
    if (s > -60) return f.format(0, 'minute')
    if (s > -3600) return f.format(Math.round(s / 60), 'minute')
    if (s > -86400) return f.format(Math.round(s / 3600), 'hour')
    return s > -30 * 86400 ? f.format(Math.round(s / 86400), 'day') : new Date(at).toLocaleDateString(lang())
  }
  const STYLE =
    '.saves-dialog{box-sizing:border-box;width:calc(100vw - 32px);max-width:420px;margin:auto;padding:20px;border:1px solid var(--border);border-radius:16px;background:var(--panel);color:var(--text);outline:none}' +
    '.saves-dialog::backdrop{background:rgba(8,9,16,.7)}' +
    '.saves-dialog h2{margin:0 0 6px;font-size:19px;line-height:1.3}' +
    '.saves-dialog p{margin:0 0 16px;color:var(--muted);font-size:15px;line-height:1.45;overflow-wrap:anywhere}' +
    '.saves-dialog button{display:block;box-sizing:border-box;width:100%;min-height:56px;margin-top:10px;padding:10px 14px;border:1px solid var(--border);border-radius:12px;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer;touch-action:manipulation}' +
    '.saves-dialog button:hover,.saves-dialog button:focus-visible{border-color:var(--text)}' +
    '.saves-dialog strong{display:block;font-size:16px;overflow-wrap:anywhere}' +
    '.saves-dialog span{display:block;color:var(--muted);font-size:14px}' +
    '.saves-dialog .saves-list{max-height:min(50vh,360px);overflow-y:auto}' +
    '.saves-dialog .saves-list>div{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--border)}' +
    '.saves-dialog .saves-list>div>div{flex:1;min-width:0}' +
    '.saves-dialog .saves-list button{flex:none;width:auto;min-height:44px;margin:0;text-align:center}' +
    '.saves-dialog button.saves-close{min-height:44px;text-align:center}'
  /** A box in the site's style; keys meant for the game choose nothing in it. */
  function box(g, title, text) {
    if (!document.getElementById('saves-style')) {
      const css = document.createElement('style')
      css.id = 'saves-style'
      css.textContent = STYLE
      document.head.appendChild(css)
    }
    const d = document.createElement('dialog')
    d.className = 'saves-dialog'
    d.lang = lang()
    d.dir = lang() === 'ar' ? 'rtl' : 'ltr'
    d.tabIndex = -1
    d.setAttribute('aria-labelledby', 'saves-title')
    d.setAttribute('aria-describedby', 'saves-text')
    const h = document.createElement('h2')
    h.id = 'saves-title'
    h.textContent = title
    const p = document.createElement('p')
    p.id = 'saves-text'
    p.textContent = text
    d.append(h, p)
    return d
  }
  /** The game's name as the page shows it: in the visitor's language once that is there. */
  function shownTitle(g) {
    const shown = document.getElementById('play-title')
    return lang() !== 'en' && shown && shown.mirgWords && shown.mirgWords.translated ? shown.mirgWords.translated : g.title
  }
  function question(g, s) {
    // (Mine, and played on by someone or by me signed out: with a copy to choose, that is two places.)
    const other = s.here.owner === 'other' && !(s.theirs && ownerOf(g.user, g.slug) === 'mixed')
    const d = box(g, word(0, shownTitle(g)), word(other ? 3 : 1, shownTitle(g)))
    return new Promise((resolve) => {
      let answer = 'later'
      const add = (value, name, line) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.value = value
        const strong = document.createElement('strong')
        strong.textContent = name
        b.append(strong)
        if (line) {
          const span = document.createElement('span')
          span.textContent = line
          b.append(span)
        }
        b.addEventListener('click', () => {
          answer = value
          d.close()
        })
        d.append(b)
      }
      add('here', hereName(), [other ? word(5) : '', other ? '' : ago(s.rec.at)].filter(Boolean).join(', '))
      if (s.theirs) add('there', s.theirs.device, ago(s.theirs.at))
      else add('new', word(4), '')
      d.addEventListener('close', () => {
        d.remove()
        resolve(answer)
      })
      document.body.append(d)
      d.showModal()
      // Keys meant for the game must not choose: the box has the focus, not one of its buttons.
      d.focus()
    })
  }

  // ---------- earlier progress ----------

  // What a question put aside, and older versions, for as long as they are kept: a small button beside
  // "Report this game", only for accounts that sync. Nothing is asked of Mirg before it is pressed.
  function offerEarlier(g, embedded) {
    const row = document.querySelector('.play-report-row')
    if (!row || document.getElementById('play-earlier')) return
    const b = document.createElement('button')
    b.type = 'button'
    b.id = 'play-earlier'
    b.className = 'linklike'
    b.lang = lang()
    b.textContent = word(7)
    b.addEventListener('click', () => showEarlier(g, embedded))
    row.append(' \u00a0 ', b)
  }
  async function showEarlier(g, embedded) {
    if (document.querySelector('.saves-dialog')) return
    const v = await cloud(g.user, { action: 'versions', slug: g.slug })
    // On this device only: what someone else had played on, and what a page closed in the middle left.
    const kept = await shelf('readonly', (s, answer) => (s.getAll().onsuccess = (e) => answer(e.target.result))).catch(() => [])
    const list = (v.state === 'ok' && Array.isArray(v.versions) ? v.versions : [])
      .map((x) => ({ rev: x.rev, at: x.at, name: String(x.device || '') }))
      .concat(kept.filter((k) => k.user === g.user && k.slug === g.slug && (v.state !== 'ok' || plan() !== 'ok' || k.why === 'mixed' || k.why === 'recovered')).map((k) => ({ id: k.id, at: k.at, name: hereName() })))
      .sort((a, b) => b.at - a.at)
    const none = v.state === 'ok' ? word(10, shownTitle(g)) : word(11)
    const d = box(g, word(7), list.length ? word(9) : none)
    const items = document.createElement('div')
    items.className = 'saves-list'
    let busy = false
    list.forEach((x) => {
      const line = document.createElement('div')
      const what = document.createElement('div')
      const strong = document.createElement('strong')
      strong.textContent = x.name
      const span = document.createElement('span')
      span.textContent = ago(x.at)
      span.title = new Date(x.at).toLocaleString(lang())
      what.append(strong, span)
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = word(8)
      b.setAttribute('aria-label', word(8) + ': ' + x.name + ', ' + ago(x.at))
      b.addEventListener('click', async () => {
        if (busy) return
        busy = true
        b.disabled = true
        const ok = await playEarlier(g, x, embedded).catch(() => false)
        busy = false
        b.disabled = false
        if (ok) return d.close()
        d.querySelector('p').textContent = word(11)
      })
      line.append(what, b)
      items.append(line)
    })
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'saves-close'
    close.textContent = word(12)
    close.addEventListener('click', () => d.close())
    d.append(items, close)
    d.addEventListener('close', () => d.remove())
    document.body.append(d)
    d.showModal()
    d.focus()
  }
  /**
   * That one is the progress from now on. A game that runs in this page has to go first: the page notes
   * what was chosen, loads again, and puts it in place before the game starts (`wish`).
   */
  async function playEarlier(g, x, embedded) {
    const wish = { user: g.user, slug: g.slug, rev: x.rev || 0, id: x.id || 0, at: Date.now() }
    if (!embedded) {
      const ok = await g.turn(() => grant(g, wish))
      if (ok) g.turn(() => settle(g, false))
      return ok
    }
    try {
      sessionStorage.setItem(WISH_KEY, JSON.stringify(wish))
    } catch (e) {
      return false
    }
    location.reload()
    return true
  }
  /** The wish of the page before this one, once. */
  function wished(g) {
    try {
      const w = JSON.parse(sessionStorage.getItem(WISH_KEY) || 'null')
      sessionStorage.removeItem(WISH_KEY)
      return w && w.user === g.user && w.slug === g.slug && Date.now() - w.at < 2 * MINUTE ? w : null
    } catch (e) {
      return null
    }
  }
  /** Puts an older version in place. What is here now is kept first, on this device and in the cloud. */
  async function grant(g, wish) {
    g.phase = 'writing'
    try {
      const rec = record(g.user, g.slug)
      let data
      if (wish.id) {
        const k = await shelf('readonly', (s, answer) => (s.get(wish.id).onsuccess = (e) => answer(e.target.result)))
        data = k && k.user === g.user && k.slug === g.slug && k.data
      } else {
        const got = await cloud(g.user, { action: 'get', slug: g.slug, rev: wish.rev })
        data = got.state === 'ok' && got.data && (typeof got.data === 'string' ? got.data : JSON.stringify(got.data))
      }
      if (!data) return false
      const h = await call('hash', { slug: g.slug, data })
      const mine = h.ok && (await call('take', { ...lists(rec), slug: g.slug, base: rec.names, names: bothNames(rec.names, h.names), open: await running() }))
      if (!mine || !mine.ok || mine.playing || g.running) return false
      if (mine.has && mine.hash !== h.hash) {
        // Another account's stays on this device, and so does what may be half a save.
        const goes = plan() === 'ok' && !notMine(g) && !mine.unsure
        if (!(await (ownerOf(g.user, g.slug) === 'other' ? putAway(g.slug, mine.data) : keepHere(g.user, g.slug, mine.data, goes ? 'earlier' : 'mixed')))) return false
        if (goes) {
          const safe = await cloud(g.user, { action: 'keep', slug: g.slug, device: deviceName(), by: deviceId(), at: rec.at || Date.now(), data: mine.data })
          if (safe.state !== 'ok') return false
        }
      }
      // Newest in the cloud first: should the rest fail, the other devices and the next start have it.
      let rev = null
      if (plan() === 'ok' && !wish.id) {
        const r = await cloud(g.user, { action: 'restore', slug: g.slug, rev: wish.rev })
        if (r.state !== 'ok' || !r.rev) return false
        rev = r.saved ? r.rev : null
      }
      if (g.running || account() !== g.user) return false
      const r = await call('put', { ...lists(rec), clear: true, slug: g.slug, data, names: bothNames(bothNames(rec.names, h.names), mine.names) })
      if (!r.ok) return false
      // It counts as what was played after the cloud's newest, and goes up at the next look: with the names
      // that had to go for it, so that they go on the other devices as well.
      remember(g.user, g.slug, Object.assign({ out: r.out, gone: r.gone.concat(r.cleared), sents: [], tail: null, at: Date.now() }, rev && { rev }), true)
      return true
    } finally {
      g.phase = ''
    }
  }

  // ---------- around a game ----------

  /** Tells the frame which games are open from now on, this one among them. Never waited for long. */
  async function opening(g) {
    const others = await running()
    const open = others.concat(others.indexOf(g.slug) < 0 ? [g.slug] : [])
    // With the game running already the book is told by the first look at it (ownOnly).
    if (!g.live) await Promise.race([call('look', { light: true, open }), sleep(500)])
    left(g.slug, Date.now())
    remember(g.user, g.slug, { tail: null })
  }
  /** Whether the game is a page of its own on this device (phones) rather than a frame in ours. */
  const alone = (g, is) => record(g.user, g.slug).alone !== is && remember(g.user, g.slug, { alone: is })

  /** The progress in place, 3 seconds at most; a question or a write that has begun is waited for. */
  async function ready(g) {
    const wish = wished(g)
    const done = comeBack(g)
      .then(() => wish && grant(g, wish))
      .then(() => settle(g, true))
      .catch(() => 'wait')
    const how = await Promise.race([done, sleep(WAIT).then(() => 'late')])
    if (how === 'late' && g.phase) await done
    // From here on nothing is written into this game's storage.
    g.running = true
    await opening(g)
    return how
  }

  /** One look while a game runs in this page: what changed goes to the cloud, once a minute at most. */
  async function tick(g, now) {
    if (g.off || !g.running) return
    if (g.busy) return void (g.again = g.again || now)
    g.busy = true
    try {
      const t = Date.now()
      if (!now && g.slow && t - g.looked < PUT_EVERY) return
      g.looked = t
      const rec = record(g.user, g.slug)
      if (account() !== g.user) return void (g.off = true)
      if (plan() !== 'ok' || notMine(g)) return
      const mine = await call('take', { ...lists(rec), slug: g.slug, base: rec.names, names: bothNames(rec.names, g.names), light: true, also: [g.slug], open: await running() })
      // A big save is looked at once a minute only.
      g.slow = mine.ok && mine.bytes > 300 * 1024
      if (!mine.ok) return
      g.opened = mine.opened
      g.saw = t
      if (!mine.unsure) g.seen = t
      if (mine.changed) g.moved = true
      g.names = bothNames(g.names, mine.names)
      if (!mine.has || mine.lost || mine.unsure || mine.hash === rec.hash || !mine.changed) return
      mine.taken = t
      g.latest = mine
      if (Date.now() < (g.quietUntil || 0)) return
      // The server takes 60 an hour; some are left for when the page is hidden or closed.
      const every = (g.puts || []).length > 45 ? 2 * PUT_EVERY : PUT_EVERY
      if (Date.now() - (g.putAt || 0) < (now ? 5 * SECOND : every - SECOND)) return
      if (g.conflict) return
      if (rec.rev === null || rec.sents.length) return void (g.conflict = (await settle(g, false)) === 'wait' && navigator.onLine !== false && Boolean(g.theirs))
      if ((await put(g, mine, rec.rev)) === 'conflict') {
        // Another device has played as well. Unless it turns out to be our own put: at the next start.
        g.conflict = (await settle(g, false, true)) === 'wait'
      }
    } finally {
      g.busy = false
      if (g.again) {
        g.again = false
        setTimeout(() => tick(g, true), SECOND)
      }
    }
  }
  /** The page goes away: what was seen last is sent along with it, when it is small enough for that. */
  function closing(g) {
    if (!g.running || g.off || account() !== g.user || notMine(g)) return
    const rec = record(g.user, g.slug)
    const m = g.latest
    const s = session()
    const now = Date.now()
    const tail = { taken: g.seen || 0, looked: g.saw || 0, closed: now, opened: g.opened || 0, moved: Boolean(g.moved) }
    if (g.conflict) return void remember(g.user, g.slug, { tail: null, at: now })
    if (!m || m.hash === rec.hash || wasSent(rec, m.hash)) return void remember(g.user, g.slug, { tail, at: now })
    const body = JSON.stringify({ action: 'put', slug: g.slug, base: rec.rev || 0, device: deviceName(), by: deviceId(), at: now, data: m.data })
    if (rec.rev === null || body.length > LAST_BYTES || !s || s.expiresAt < now + 5 * SECOND || now < (g.quietUntil || 0) || plan() !== 'ok') return void remember(g.user, g.slug, { tail: null, at: now })
    if (!remember(g.user, g.slug, { sents: sending(rec, m.hash, now), tail, at: now })) return
    try {
      fetch(SUPABASE + '/functions/v1/saves', {
        method: 'POST',
        keepalive: true,
        headers: { authorization: 'Bearer ' + s.accessToken, apikey: KEY, 'content-type': 'application/json' },
        body
      })
        .then((r) => r.json())
        .then((r) => r.rev && synced(g, m, r.rev))
        .catch(() => {})
    } catch (e) {}
  }

  // A game wrote something (the frame hears of it): looked at a moment later, so that what a closing page
  // sends along is new. At most every 3 seconds, and not for a big save.
  let soon = null
  function wrote() {
    const g = current
    if (soon || !g || !g.running || g.slow) return
    soon = setTimeout(() => {
      soon = null
      tick(g, false)
    }, Math.max(500, 3 * SECOND - (Date.now() - (g.looked || 0))))
  }

  /** The game runs in this page from now on. */
  function watch(g) {
    // Soon after the start as well: many visits are short.
    setTimeout(() => document.visibilityState === 'visible' && tick(g, false), 3 * SECOND)
    setInterval(() => document.visibilityState === 'visible' && tick(g, false), LOOK_EVERY)
    document.addEventListener('visibilitychange', () => {
      // A moment for the game's own last write.
      if (document.visibilityState === 'hidden') setTimeout(() => tick(g, true), 400)
    })
    window.addEventListener('pagehide', () => closing(g))
    window.addEventListener('online', () => setTimeout(() => tick(g, true), 1000))
  }

  /**
   * Holds this game for this tab while it is open; false when another tab has it. That one keeps the
   * progress, and this one only plays, until the other is closed.
   */
  function claim(g) {
    const name = 'mirg-saves-play|' + g.slug
    return new Promise((resolve) => {
      navigator.locks
        .request(name, { ifAvailable: true }, (lock) => {
          resolve(Boolean(lock))
          return lock ? new Promise(() => {}) : undefined
        })
        .catch(() => resolve(false))
    }).then((mine) => {
      if (!mine) {
        navigator.locks
          .request(name, () => {
            g.running = true
            watch(g)
            return new Promise(() => {})
          })
          .catch(() => {})
      }
      return mine
    })
  }

  let current = null
  /**
   * play.js, once it knows the page is a game: { slug, title, embedded, link, start }.
   * On a computer the game opens in this page: start() opens it. On a phone `link` leads to it.
   */
  function begin(o) {
    const me = account()
    const known = plan()
    const slug = o.slug
    const knows = SLUG.test(slug)
    if (!me || !able() || !knows) {
      if (knows) startsOn(me, slug)
      return void (o.embedded && o.start())
    }
    const g = { user: me, slug, title: o.title, running: o.embedded && !o.held }
    if (on()) current = g
    alone(g, !o.embedded)
    const start = () => {
      startsOn(me, slug, on())
      if (current === g) g.live = true
      o.start()
    }
    // Their own progress back, after someone else's was here: for every account, whatever its plan. It is
    // the only thing done for a free one.
    const back = !on() && !g.running && isAway(me, slug)
    const first = back
      ? Promise.race([comeBack(g).catch(() => {}), sleep(WAIT).then(() => g.phase && sleep(20 * SECOND))]).then(() => {
          g.running = o.embedded
          if (frame && current !== g) drop(frame)
        })
      : Promise.resolve()
    if (!on() || g.running) {
      // The game starts as ever.
      if (o.embedded) back ? first.then(start) : start()
      else if (back) hold(o.link, () => first.then(() => startsOn(me, slug)))
      else startsOn(me, slug, on())
      if (known === 'free' || known === 'unknown') return
      // Signed in, plan not known in this browser yet: once the game has loaded, Mirg is asked, once.
      return o.later(async () => {
        await first
        if (!on()) {
          const list = await cloud(me, { action: 'list' })
          rememberPlan(me, list.state === 'ok' ? list.plan : 'unknown')
        }
        if (!on()) return
        current = g
        if (!o.embedded) return phone(g, o)
        g.live = g.running = true
        if (!(await claim(g))) return
        await opening(g)
        settle(g, false).catch(() => {})
        watch(g)
        offerEarlier(g, true)
      })
    }
    if (!o.embedded) return phone(g, o)
    claim(g)
      .then(async (mine) => {
        if (mine) offerEarlier(g, true)
        if (mine) await ready(g)
        if (mine) watch(g)
      })
      .catch(() => {})
      .then(start)
  }
  /** Games left without a last look (a phone's tab closed inside the game): their progress goes to the cloud now. */
  function rest() {
    setTimeout(() => flush().catch(() => {}), 3 * SECOND)
  }

  // Phones: the game is a page of its own, on an address where Mirg has no sign-in. Its progress is
  // fetched while the player looks at this page and once more when they press Play; what they played
  // goes to the cloud when they come back, or on their next visit to mirg.ai.
  function phone(g, o) {
    let last = 0
    let work = null
    const look = (asks) => {
      work = (work || Promise.resolve())
        .then(() => comeBack(g))
        .then(() => settle(g, asks))
        .catch(() => 'wait')
        .then((how) => {
          last = how === 'ask' || how === 'wait' ? 0 : Date.now()
          return how
        })
      return work
    }
    // One thing after the other, whatever the player presses.
    g.turn = (f) => (work = (work || Promise.resolve()).then(f).catch(() => false))
    const back = async () => {
      g.running = false
      g.off = false
      // The game's own last write comes with its page's end.
      await sleep(300)
      const how = await look(false)
      if (how !== 'wait' && how !== 'ask') left(g.slug, 0)
    }
    back().then(rest)
    offerEarlier(g, false)
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) back()
    })
    window.addEventListener('online', () => back())
    hold(o.link, async () => {
      // Looked at within the last 15 seconds: nothing to wait for.
      const done = Date.now() - last < 15 * SECOND ? Promise.resolve() : look(true)
      const how = await Promise.race([done, sleep(WAIT).then(() => 'late')])
      if (how === 'late' && g.phase) await done
      g.running = true
      startsOn(g.user, g.slug, true)
      await opening(g)
    })
  }
  /** The Play button goes to the game once `first` is done; asked again, only the last one counts. */
  let before = null
  function hold(link, first) {
    if (before) return void (before = first)
    before = first
    let going = false
    link.addEventListener('click', async (e) => {
      if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      if (going) return
      going = true
      const button = link.querySelector('.play-launch-button')
      const label = button && button.textContent
      const slow = setTimeout(() => button && (button.textContent = word(6)), 400)
      try {
        await before()
      } catch (x) {}
      clearTimeout(slow)
      if (button) button.textContent = label
      going = false
      location.href = link.href
    })
  }

  /** Sends what was played in games that are not open any more. Only sends: nothing is written or asked. */
  async function flush() {
    // Never beside a running game: this is about other games' progress.
    if (!on() || plan() !== 'ok' || isLive()) return
    const l = read(LEFT_KEY) || {}
    for (const slug of Object.keys(l)) {
      if (!SLUG.test(slug) || (current && current.slug === slug)) continue
      const open = await running()
      if (open.indexOf(slug) >= 0) continue
      const user = account()
      const rec = record(user, slug)
      const mine = await call('take', { ...lists(rec), slug, base: rec.names, names: rec.names, light: true, open })
      if (!mine.ok && mine.error === 'busy') continue
      const same = mine.ok && (mine.hash === rec.hash || !mine.changed)
      if (mine.ok && mine.has && !mine.lost && !same && !notMine({ user, slug }) && rec.rev !== null && !rec.sents.length) {
        const how = await put({ user, slug }, mine, rec.rev)
        if (how !== 'ok' && how !== 'conflict') continue
      } else if (!same && mine.ok && mine.has && !notMine({ user, slug })) {
        // Never synced, or a put without an answer: the whole way, still without asking or writing.
        await settle({ user, slug, title: '', running: true }, false)
      }
      left(slug, 0)
    }
  }

  root.mirgSaves = { decide, choice, on, begin, flush }
})()
