// Mirg on the web: describe a game, and an AI agent writes it, runs it and fixes it right here in
// the browser. The agent loop runs on this page and calls the model through Mirg's API, which
// meters usage against the account's plan exactly as it does for the desktop app. Games are kept
// in this browser (IndexedDB) and run in a sandboxed frame that cannot see this page or its sign-in.

const SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
const KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
const API = SUPABASE + '/functions/v1/api'
// Steps one message may take, as in the desktop app on a Mirg account: it is the user's plan being spent.
const MAX_ROUNDS = 80
const MAX_FILE_BYTES = 400_000
const MAX_FILES = 60

const $ = (id) => document.getElementById(id)
// Timers for the build itself. A browser slows a background tab's timers (to about once a minute
// after a while), which would make a build crawl while the person looks at another tab; a worker's
// timers keep time, so the build's waits run on one when the browser allows it.
const bgTimer = (() => {
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['onmessage=function(e){setTimeout(function(){postMessage(e.data.id)},e.data.ms)}'], { type: 'text/javascript' })))
    const waiting = new Map()
    let n = 0
    w.onmessage = (e) => {
      const f = waiting.get(e.data)
      waiting.delete(e.data)
      if (f) f()
    }
    return {
      set(fn, ms) {
        const id = ++n
        waiting.set(id, fn)
        w.postMessage({ id, ms })
        return id
      },
      clear: (id) => waiting.delete(id)
    }
  } catch (e) {
    return null
  }
})()
/** setTimeout that keeps time in a background tab. Returns a handle for cancel(). */
function later(fn, ms) {
  return bgTimer ? { w: bgTimer.set(fn, ms) } : { t: setTimeout(fn, ms) }
}
function cancel(h) {
  if (!h) return
  if (h.w) bgTimer.clear(h.w)
  else clearTimeout(h.t)
}
const sleep = (ms) => new Promise((r) => later(r, ms))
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
  }
}
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const utf8 = (s) => new TextEncoder().encode(s)
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2))

// ---------------------------------------------------------------------------------------------
// Account: sign-in by emailed code, the same Mirg account as the desktop app.

const SESSION_KEY = 'mirg-web-session'
let refreshing = null
let me = null

// Which app and system this is, so the account server can count web builders by computer type.
function client() {
  const ua = navigator.userAgent
  return 'web-' + (/iPhone|iPad|Android/.test(ua) ? 'mobile' : /Windows/.test(ua) ? 'windows' : /CrOS/.test(ua) ? 'chromeos' : /Mac/.test(ua) ? 'mac' : /Linux|X11/.test(ua) ? 'linux' : 'other')
}

function device() {
  let id = store.get('mirg-web-device')
  if (!id) {
    id = newId()
    store.set('mirg-web-device', id)
  }
  return id
}

function session() {
  try {
    return JSON.parse(store.get(SESSION_KEY) || 'null')
  } catch (e) {
    return null
  }
}

async function auth(path, body) {
  let response
  try {
    response = await fetch(SUPABASE + '/auth/v1/' + path, { method: 'POST', headers: { apikey: KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch (e) {
    throw new Error('Could not reach Mirg. Check your internet connection.')
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.msg || data.error_description || data.message || 'Sign-in failed (' + response.status + ').')
  return data
}

function keep(data, email) {
  if (!data.access_token || !data.refresh_token) throw new Error('Sign-in did not return a session.')
  const s = { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000, email: (data.user && data.user.email) || email }
  store.set(SESSION_KEY, JSON.stringify(s))
  creator = undefined
  return s
}

// Sign in with Google. Google's page opens in a small window, so whatever was typed here stays put.
// The window comes back to /create?signin=google, swaps the one-time code for a session (stored in
// this browser, which this page shares) and closes; this page sees the session and carries on.
// PKCE keeps the code useless to anyone but the page that started the sign-in.
const OAUTH_KEY = 'mirg-web-google'
const OAUTH_ERROR_KEY = 'mirg-web-google-error'
/** The browsers inside other apps (Instagram, Facebook, Reddit…): Google refuses to sign anyone in there, so only the email code is offered. */
function insideAnotherApp() {
  const ua = navigator.userAgent
  return /Reddit|Instagram|FBAN|FBAV|FB_IAB|TikTok|musical_ly|Snapchat|Twitter|LinkedInApp|Pinterest|; wv\)/i.test(ua) || (/iPhone|iPad|iPod/.test(ua) && !/Safari\//.test(ua) && !navigator.standalone)
}
/** What to come back to when Google takes the whole tab: the game being remixed and the idea, or the words typed on the start page. */
function comeBackTo() {
  if (/^\?(remix|idea)=/.test(location.search)) return location.search
  const typed = $('start').hidden ? '' : $('start-text').value.trim()
  return typed ? '?idea=' + encodeURIComponent(typed.slice(0, 4000)) : ''
}
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function googleSignIn() {
  // Opened during the click, or the browser blocks it as a pop-up.
  const popup = window.open('about:blank', 'mirg-google', 'width=520,height=680')
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(verifier))))
  store.set(OAUTH_KEY, JSON.stringify({ verifier, at: Date.now(), back: popup ? '' : comeBackTo() }))
  store.set(OAUTH_ERROR_KEY, null)
  const url = SUPABASE + '/auth/v1/authorize?provider=google&redirect_to=' + encodeURIComponent(location.origin + '/create?signin=google') + '&code_challenge=' + challenge + '&code_challenge_method=s256'
  if (!popup) {
    // Pop-ups blocked: sign in in this tab instead. The page finishes the sign-in when it comes back.
    location.href = url
    return new Promise(() => undefined)
  }
  popup.location.href = url
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (session()) {
        clearInterval(timer)
        return resolve()
      }
      const failed = store.get(OAUTH_ERROR_KEY)
      if (failed) {
        clearInterval(timer)
        store.set(OAUTH_ERROR_KEY, null)
        return reject(new Error(failed))
      }
      // Google's page may cut the link to its window, so a "closed" window is not trusted at once.
      if ((popup.closed && Date.now() - started > 120_000) || Date.now() - started > 600_000) {
        clearInterval(timer)
        reject(new Error('Google sign-in did not finish. Try again.'))
      }
    }, 400)
  })
}

/** Back from Google: finish signing in. True when this is the sign-in window, which then closes. */
async function finishGoogleSignIn() {
  const q = new URLSearchParams(location.search)
  if (q.get('signin') !== 'google') return false
  const h = new URLSearchParams(location.hash.slice(1))
  let pending = null
  try {
    pending = JSON.parse(store.get(OAUTH_KEY) || 'null')
  } catch (e) {}
  store.set(OAUTH_KEY, null)
  const back = pending && /^\?(remix|idea)=/.test(pending.back) ? pending.back : ''
  history.replaceState(null, '', '/create' + back)
  let error = q.get('error_description') || h.get('error_description') || q.get('error') || h.get('error')
  const code = q.get('code')
  if (!error && code && pending) {
    try {
      keep(await auth('token?grant_type=pkce', { auth_code: code, code_verifier: pending.verifier }))
    } catch (e) {
      error = e.message
    }
  } else if (!error) error = 'Google sign-in did not finish. Try again.'
  if (error) store.set(OAUTH_ERROR_KEY, String(error).replace(/\+/g, ' '))
  if (window.opener || window.name === 'mirg-google') {
    document.body.innerHTML = '<p style="font:16px system-ui;padding:24px">' + (error ? 'Sign-in did not work. You can close this window.' : 'Signed in. You can close this window.') + '</p>'
    window.close()
    return true
  }
  return false
}

async function token() {
  const s = session()
  if (!s) return null
  if (s.expiresAt - Date.now() > 60_000) return s.accessToken
  refreshing =
    refreshing ||
    auth('token?grant_type=refresh_token', { refresh_token: s.refreshToken })
      .then((data) => keep(data, s.email))
      .catch(() => {
        store.set(SESSION_KEY, null)
        return null
      })
      .finally(() => {
        refreshing = null
      })
  const fresh = await refreshing
  return fresh ? fresh.accessToken : null
}

// The username (creator name) shown on your games at mirg.ai and on mirg.ai/u/<name>: 2 to 20
// letters, numbers or underscores, and no two accounts can have the same one (the server checks).
let creator // undefined until asked; null when none is picked yet
function usernameRow(box) {
  const show = () => {
    box.innerHTML = ''
    const row = document.createElement('div')
    row.className = 'account-row'
    const label = document.createElement('span')
    label.className = 'fine'
    label.textContent = creator === undefined ? 'Username: …' : creator ? 'Username: ' : 'No username yet. One is picked for you when you share a game.'
    row.appendChild(label)
    if (creator) {
      const a = document.createElement('a')
      a.href = '/u/' + creator.handle
      a.target = '_blank'
      a.rel = 'noopener'
      a.textContent = '@' + creator.handle
      row.appendChild(a)
    }
    if (creator !== undefined) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'btn small'
      b.textContent = creator ? 'Change' : 'Pick one'
      b.onclick = editing
      row.appendChild(b)
    }
    box.appendChild(row)
  }
  const editing = () => {
    box.innerHTML = ''
    const row = document.createElement('div')
    row.className = 'account-row username-edit'
    const at = document.createElement('span')
    at.textContent = '@'
    const input = document.createElement('input')
    input.type = 'text'
    input.maxLength = 20
    input.value = creator ? creator.handle : ''
    input.placeholder = 'yourname'
    input.setAttribute('aria-label', 'Username')
    input.oninput = () => (input.value = input.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))
    const saveB = document.createElement('button')
    saveB.type = 'button'
    saveB.className = 'btn small primary'
    saveB.textContent = 'Save'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'btn small'
    cancel.textContent = 'Cancel'
    cancel.onclick = show
    const note = document.createElement('p')
    note.className = 'fine'
    note.textContent = '2 to 20 letters, numbers or underscores. Each username belongs to one person.'
    saveB.onclick = async () => {
      const handle = input.value.trim()
      if (handle.length < 2) {
        note.className = 'error'
        note.textContent = 'Use at least 2 characters.'
        return
      }
      saveB.disabled = true
      try {
        const out = await call('POST', '/share/profile', { handle, link: creator ? creator.link : null })
        creator = out.profile
        show()
      } catch (e) {
        note.className = 'error'
        note.textContent = e.message
        saveB.disabled = false
      }
    }
    input.onkeydown = (e) => {
      if (e.key === 'Enter') saveB.click()
    }
    row.append(at, input, saveB, cancel)
    box.append(row, note)
    input.focus()
  }
  show()
  if (creator === undefined)
    call('POST', '/share/profile/get', {})
      .then((out) => {
        creator = out.profile || null
        if (box.isConnected) show()
      })
      .catch(() => undefined)
}

async function call(method, path, body) {
  const t = await token()
  if (!t) throw new Error('Sign in first.')
  const response = await fetch(API + path, {
    method,
    headers: Object.assign({ authorization: 'Bearer ' + t, 'x-mirg-device': device(), 'x-mirg-client': client() }, body === undefined ? {} : { 'content-type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const err = new Error((data.error && data.error.message) || 'Mirg server error ' + response.status + '.')
    // The server's kind of error and what came with it (remix: ask, reason), for callers that tell them apart.
    err.status = response.status
    err.info = data.error && typeof data.error === 'object' ? data.error : {}
    throw err
  }
  return data
}

async function refreshMe() {
  if (!session()) {
    me = null
    renderAccount()
    return
  }
  try {
    me = await call('GET', '/me')
    // The play page remembers for a day that an account has no plan (saves.js): not once it has one.
    if (me && me.plan !== 'free' && /"plan":"(free|unknown)"/.test(localStorage.getItem('mirg-saves-plan') || '')) localStorage.removeItem('mirg-saves-plan')
  } catch (e) {
    if (!session()) me = null
  }
  renderAccount()
  renderUsageWarn()
  playsPrompt()
  // The plan's starting model can depend on the account (the Sonnet test).
  if (!settings.model) renderPickers()
}

// A heads-up above the chat as the plan gets used: at 25, 50, 75 and 90% of it (or of the free
// tokens), each shown once per billing period until closed. Past 100% the limit message takes over.
const USAGE_STEPS = [25, 50, 75, 90]
function usageWarnState() {
  if (!me || me.suspended) return null
  const freeOnce = me.plan === 'free' && me.free && me.free.totalMicros > 0
  const used = freeOnce ? me.free.usedMicros : me.usedMicros
  const of = freeOnce ? me.free.totalMicros : me.allowanceMicros
  if (!(of > 0)) return null
  const pct = Math.floor((used / of) * 100)
  const step = USAGE_STEPS.filter((s) => pct >= s).pop()
  if (!step || pct >= 100) return null
  const period = freeOnce ? 'free-' + (me.free.resetsAt || 'once') : me.periodEnd || 'now'
  return { step, pct, freeOnce, leftMicros: of - used, key: 'mirg-usage-warned:' + me.plan + ':' + period }
}
function renderUsageWarn() {
  const box = $('usage-warn')
  if (!box) return
  const w = usageWarnState()
  let closed = 0
  try {
    closed = w ? Number(localStorage.getItem(w.key)) || 0 : 0
  } catch {}
  if (!w || w.step <= closed) {
    box.hidden = true
    return
  }
  const plan = PLAN_NAMES[me.plan] || 'Free'
  const what = w.freeOnce ? 'your free tokens' : 'your ' + plan + ' plan'
  const resets = !w.freeOnce && me.periodEnd ? ', resets ' + new Date(me.periodEnd).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''
  box.className = 'usage-warn level-' + w.step
  box.innerHTML = ''
  const bar = document.createElement('span')
  bar.className = 'usage-warn-meter'
  bar.innerHTML = '<span style="width:' + w.pct + '%"></span>'
  const text = document.createElement('span')
  text.className = 'usage-warn-text'
  text.innerHTML = '<strong>' + w.step + '% of ' + escapeHtml(what) + ' used.</strong> <span>About ' + fmtTokens(mirgTokens(w.leftMicros)) + ' tokens left' + escapeHtml(resets) + '.</span>'
  box.append(bar, text)
  // The way up from here: Pro from free, Max from Pro (in the billing portal, as Pro already pays),
  // and on Max, the extra usage in Settings.
  const action =
    me.plan === 'free'
      ? { label: 'Upgrade to Pro', path: '/billing/checkout?plan=pro' }
      : me.plan === 'pro'
        ? { label: 'Upgrade to Max', path: me.gift && !me.gift.card ? '/billing/checkout?plan=max' : '/billing/portal' }
        : me.extra && !me.extra.enabled
          ? { label: 'Extra usage', settings: true }
          : null
  if (action) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'btn small' + (w.step >= 75 ? ' primary' : '')
    b.textContent = action.label
    b.onclick = async () => {
      if (action.settings) {
        location.hash = '#settings'
        return
      }
      call('POST', '/track', { kind: 'upgrade_click' }).catch(() => undefined)
      // Opened now, while the click still counts, so the browser does not block it as a pop-up.
      const tab = window.open('', '_blank')
      b.disabled = true
      try {
        const { url } = await call('POST', action.path)
        if (!/^https:\/\//.test(url)) throw new Error('The billing page address was not valid.')
        if (tab) tab.location.href = url
        else location.href = url
      } catch (e) {
        if (tab) tab.close()
        alert(e.message)
      } finally {
        b.disabled = false
      }
    }
    box.appendChild(b)
  }
  const x = document.createElement('button')
  x.type = 'button'
  x.className = 'icon-btn usage-warn-close'
  x.title = 'Close'
  x.setAttribute('aria-label', 'Close this notice')
  x.textContent = '×'
  x.onclick = () => {
    try {
      localStorage.setItem(w.key, String(w.step))
    } catch {}
    box.hidden = true
  }
  box.appendChild(x)
  box.hidden = false
}

const PLAN_NAMES = { free: 'Free', pro: 'Pro', max: 'Max' }
const usd = (micros) => '$' + (micros / 1_000_000).toFixed(micros % 1_000_000 ? 2 : 0)

function renderAccount() {
  if (typeof renderStartKind === 'function') renderStartKind()
  document.querySelectorAll('[data-account]').forEach((el) => {
    const s = session()
    if (!s) {
      el.innerHTML = '<button type="button" class="linklike" data-signin>Sign in</button>'
      return
    }
    let inside = '<span class="plan-text">Account</span>'
    if (me && me.allowanceMicros > 0) {
      const pct = Math.min(100, Math.round((me.usedMicros / me.allowanceMicros) * 100))
      inside = '<span class="plan-text">' + (PLAN_NAMES[me.plan] || 'Free') + ' · ' + pct + '% used</span><span class="meter"><span style="width:' + pct + '%"></span></span>'
    }
    el.innerHTML = '<a class="account-open" href="#settings" title="Settings: your account, plan and usage (' + escapeHtml(s.email) + ')">' + inside + '<span class="avatar">' + escapeHtml((s.email[0] || '?').toUpperCase()) + '</span></a>'
  })
}

/** The account part of Settings: plan, this period's usage, upgrading and billing, like the app. */
async function renderAccountSettings() {
  const body = $('account-body')
  const s = session()
  if (!s) {
    body.innerHTML = '<p class="fine">You are not signed in.</p><button type="button" class="btn small primary" data-signin>Sign in</button>'
    return
  }
  const draw = (note) => {
    body.innerHTML = ''
    const add = (html, cls) => {
      const el = document.createElement('div')
      if (cls) el.className = cls
      el.innerHTML = html
      body.appendChild(el)
      return el
    }
    add('<span class="email">' + escapeHtml(s.email) + '</span>' + (me ? '<span class="badge">' + (PLAN_NAMES[me.plan] || 'Free') + '</span>' : ''), 'account-row')
    usernameRow(add('', 'username'))
    if (!me) {
      add(note || 'Loading your plan…', 'fine')
      return
    }
    if (me.suspended) add('Your account is suspended because a payment failed or was disputed. Contact <strong>support@mirg.ai</strong> to restore it.', 'error')
    // The free plan is a one-time amount: its bar shows how much of it is used, with no reset.
    // Paid plans show the period's included usage and the date it renews.
    const freeOnce = me.plan === 'free' && me.free && me.free.totalMicros > 0
    const used = freeOnce ? Math.min(me.free.usedMicros, me.free.totalMicros) : Math.min(me.usedMicros, me.allowanceMicros)
    const of = freeOnce ? me.free.totalMicros : me.allowanceMicros
    const pct = of > 0 ? Math.min(100, Math.round((used / of) * 100)) : 0
    const resets = freeOnce || !me.periodEnd ? '' : ' · resets ' + new Date(me.periodEnd).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    // A paywall test: no free tokens, so no bar, just what starts building.
    if (me.paywall) add('Building on Mirg starts with Pro (2M tokens every month) or credits. Pick one below to start.', 'fine free-total')
    else add('<div class="usage-bar"><span style="width:' + pct + '%"></span></div><div class="fine usage-line"><span>' + fmtTokens(mirgTokens(used)) + ' of ' + fmtTokens(mirgTokens(of)) + (freeOnce ? ' free tokens used' : ' tokens used this period') + '</span><span>' + (pct >= 100 ? 'All' : pct + '%') + ' of your plan' + resets + '</span></div>', 'usage')
    if (freeOnce) add(pct >= 100 ? 'Your free tokens are used. Add tokens or upgrade to keep building.' : 'Free tokens are given once. When they are used, add tokens or upgrade to keep building.', 'fine free-total')
    if (me.gift) add('Your ' + (PLAN_NAMES[me.plan] || '') + ' plan is a gift until ' + new Date(me.gift.until).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + '.', 'fine')
    if (me.bonus && me.bonus.leftMicros > 0) add('Includes ' + fmtTokens(mirgTokens(me.bonus.micros)) + ' free tokens' + (me.bonus.until ? ', until ' + new Date(me.bonus.until).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '') + '.', 'fine')
    // Credits, bought once, on any plan: what is left, and buying more. (Max's extra usage below is
    // the automatic way; this is by hand.)
    // "No card? Ask a parent": the panel opens under the button that asked for it.
    const askCredits = askParentSlot()
    if (me.credits && !me.suspended) {
      const box3 = add('', 'credits-box')
      const head = document.createElement('div')
      head.className = 'account-row'
      const left = document.createElement('span')
      left.className = 'fine'
      left.textContent =
        me.credits.leftMicros > 0
          ? fmtTokens(mirgTokens(me.credits.leftMicros)) + ' tokens of credits left. Used after your plan\'s building time runs out.'
          : 'Credits: pay once to keep building when your plan\'s time runs out. They do not expire.'
      head.appendChild(left)
      box3.appendChild(head)
      box3.appendChild(
        creditPicker('Add ', async (dollars) => {
          const tab = window.open('', '_blank')
          try {
            await buyCredits(dollars, tab)
          } catch (e) {
            alert(e.message)
          }
        }, () => billing('/billing/checkout?plan=pro'), (opener) => askCredits.toggle(opener, CREDIT_AMOUNTS[0]))
      )
      box3.appendChild(askCredits)
    }
    if (me.plan === 'free') {
      const plans = add('', 'plans')
      for (const [kind, name, price, what] of [
        ['pro', 'Pro', me.offer ? me.offer.firstMonth + ' first month, then $20 / month' : '$20 / month', 'For regular game-making: fills back up every month, and Claude Opus by default'],
        ['max', 'Max', '$100 / month', "For big projects and heavy use: over 4 times Pro's usage"]
      ]) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'plan'
        b.innerHTML = '<span class="plan-name">' + name + '</span><span class="plan-price">' + price + '</span><span class="fine">' + escapeHtml(planTokens(kind)) + what + '</span>'
        b.onclick = () => billing('/billing/checkout?plan=' + kind)
        plans.appendChild(b)
      }
      add('Payment opens in a new tab. After paying, come back here; your plan updates within a minute.', 'fine')
      if (!me.suspended) {
        const askPro = askParentSlot()
        const link = document.createElement('button')
        link.type = 'button'
        link.className = 'linklike ask-parent-link'
        link.textContent = 'No card? Ask a parent to pay'
        link.setAttribute('aria-expanded', 'false')
        link.onclick = () => askPro.toggle(link, 'pro')
        add('').appendChild(link)
        body.appendChild(askPro)
      }
    } else if (me.gift && !me.gift.card) {
      // A gifted plan with no card yet: on Max, save one for extra usage; on Pro, move up to Max.
      const row = add('', 'account-row')
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'btn small'
      const max = me.plan === 'max'
      b.textContent = max ? 'Add a card for extra usage' : 'Move up to Max'
      b.onclick = () => billing(max ? '/billing/card' : '/billing/checkout?plan=max')
      const t = document.createElement('span')
      t.className = 'fine'
      t.textContent = max
        ? 'To keep building when this month\'s usage runs out. Nothing is charged until you turn on extra usage. Opens in a new tab.'
        : 'Subscribe to Max for $100 a month. Opens in a new tab.'
      row.append(b, t)
    } else {
      const row = add('', 'account-row')
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'btn small'
      b.textContent = 'Manage billing'
      b.onclick = () => billing('/billing/portal')
      const t = document.createElement('span')
      t.className = 'fine'
      t.textContent = (me.plan === 'pro' ? 'Switch to Max, update your card or cancel.' : 'Change plan, update your card or cancel.') + ' Opens in a new tab.'
      row.append(b, t)
    }
    if (me.extra && !me.suspended) {
      const x = me.extra
      const cap = Math.round(x.capMicros / 1_000_000)
      const limits = [...new Set([40, 100, 200, 500, 1000, cap])].sort((a, b) => a - b)
      const box2 = add(
        '<label class="check"><input type="checkbox" id="extra-on"' + (x.enabled ? ' checked' : '') + ' /> Keep building when my plan runs out</label>' +
          '<p class="fine">When your Max usage is used up, Mirg charges your card ' + usd(x.blockMicros) + ' at a time for more, straight away, at the same rate as your plan. Anything you do not use carries over. If a charge fails, your account is paused until support sorts it out.</p>' +
          '<label class="inline">Most to charge per billing period <select id="extra-cap">' + limits.map((d) => '<option value="' + d + '"' + (d === cap ? ' selected' : '') + '>$' + d + '</option>').join('') + '</select></label>' +
          (x.boughtMicros > 0 || x.balanceMicros > 0 ? '<p class="fine">Charged this period: ' + usd(x.boughtMicros) + ' of ' + usd(x.capMicros) + ' · ' + usd(x.balanceMicros) + ' of extra usage left</p>' : ''),
        'extra'
      )
      const saveExtra = async () => {
        const on = box2.querySelector('#extra-on')
        const sel = box2.querySelector('#extra-cap')
        on.disabled = sel.disabled = true
        try {
          await call('POST', '/billing/extra?enabled=' + (on.checked ? 'true' : 'false') + '&cap=' + Number(sel.value))
          await refreshMe()
          draw()
        } catch (e) {
          draw(e.message)
          showAccountError(e.message)
        }
      }
      box2.querySelector('#extra-on').onchange = saveExtra
      box2.querySelector('#extra-cap').onchange = saveExtra
    }
    if (note) showAccountError(note)
  }
  const showAccountError = (message) => {
    const err = document.createElement('p')
    err.className = 'error'
    err.textContent = message
    body.appendChild(err)
  }
  const billing = async (path) => {
    // Opened now, while the click still counts, so the browser does not block it as a pop-up.
    const tab = window.open('', '_blank')
    try {
      const { url } = await call('POST', path)
      if (!/^https:\/\//.test(url)) throw new Error('The billing page address was not valid.')
      if (tab) tab.location.href = url
      else location.href = url
    } catch (e) {
      if (tab) tab.close()
      draw()
      showAccountError(e.message)
    }
  }
  draw()
  await refreshMe()
  if (!$('settings').hidden) draw(me ? '' : 'Could not reach Mirg to load your usage.')
}

window.addEventListener('focus', () => {
  // Back from paying in another tab: show the new plan.
  if (session() && !$('settings').hidden) renderAccountSettings()
})

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-signin]')) signIn().catch(() => undefined)
  if (e.target.closest('[data-signout]')) {
    const s = session()
    store.set(SESSION_KEY, null)
    me = null
    renderAccount()
    creator = undefined
    if (s) fetch(SUPABASE + '/auth/v1/logout', { method: 'POST', headers: { apikey: KEY, authorization: 'Bearer ' + s.accessToken } }).catch(() => undefined)
    if (typeof running !== 'undefined' && running) running.abort()
    // Settings and the open game belong to the account that just left: go back to the start page.
    if (location.hash) {
      history.pushState(null, '', '/create')
      route()
    }
    toast(s ? 'You are signed out' + (s.email ? ' of ' + s.email : '') + '.' : 'You are signed out.')
  }
})

let toastTimer = null
/** A short message at the bottom of the screen that fades by itself. */
function toast(text) {
  let el = document.getElementById('toast')
  if (!el) {
    el = document.createElement('div')
    el.id = 'toast'
    el.className = 'toast'
    el.setAttribute('role', 'status')
    document.body.appendChild(el)
  }
  el.textContent = text
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500)
}

/** Ask for an email and the code sent to it. Resolves once signed in; rejects if cancelled. */
/** The code step survives closing the box or reloading the page: codes stay valid for an hour. */
const PENDING_KEY = 'mirg-web-pending-signin'
function pendingSignIn() {
  try {
    const p = JSON.parse(store.get(PENDING_KEY) || 'null')
    return p && Date.now() - p.at < 55 * 60_000 ? p : null
  } catch (e) {
    return null
  }
}

function friendlyAuthError(message) {
  if (/expired|invalid/i.test(message)) return 'That code did not work. It may have expired or been mistyped: check it, or send a new code.'
  if (/rate limit|too many|seconds/i.test(message)) return 'Too many codes asked for at once. Wait a minute, then send a new code.'
  return message
}

/** Ask for an email and the code sent to it. Resolves once signed in; rejects if cancelled. */
function signIn() {
  const box = $('signin')
  const err = $('signin-error')
  let stage = 'email'
  let email = ''
  let sentAt = 0
  const showEmail = () => {
    stage = 'email'
    $('email-row').hidden = false
    $('code-row').hidden = true
    $('signin-help').hidden = true
    $('signin-google-row').hidden = insideAnotherApp()
    $('signin-code').required = false
    $('signin-go').textContent = 'Email me a code'
    $('signin-note').textContent = window.mirgPaywall ? 'Building starts at $5. Same account as the Mirg app.' : 'Free to try. Same account as the Mirg app.'
    setTimeout(() => $('email').focus(), 0)
  }
  const showCode = () => {
    stage = 'code'
    $('email-row').hidden = true
    $('code-row').hidden = false
    $('signin-help').hidden = false
    $('signin-google-row').hidden = true
    $('signin-code').required = true
    $('signin-go').textContent = 'Sign in'
    $('signin-note').textContent = 'We sent a code to ' + email + '. Enter it here.'
    setTimeout(() => $('signin-code').focus(), 0)
  }
  const send = async () => {
    await auth('otp', { email, create_user: true })
    sentAt = Date.now()
    store.set(PENDING_KEY, JSON.stringify({ email, at: sentAt }))
  }
  err.hidden = true
  const pending = pendingSignIn()
  if (pending) {
    email = pending.email
    sentAt = pending.at
    $('signin-code').value = ''
    showCode()
  } else showEmail()
  box.showModal()
  return new Promise((resolve, reject) => {
    const done = (ok) => {
      $('signin-form').onsubmit = null
      $('signin-cancel').onclick = null
      box.onclose = null
      box.close()
      ok ? resolve() : reject(new Error('cancelled'))
    }
    $('signin-cancel').onclick = () => done(false)
    box.onclose = () => (session() ? resolve() : reject(new Error('cancelled')))
    $('signin-google').onclick = async () => {
      err.hidden = true
      $('signin-google').disabled = true
      $('signin-note').textContent = 'Finish signing in with Google in the window that opened.'
      try {
        await googleSignIn()
        store.set(PENDING_KEY, null)
        await refreshMe()
        if (!$('start').hidden) showStart()
        done(true)
      } catch (ex) {
        err.textContent = ex.message
        err.hidden = false
        $('signin-note').textContent = window.mirgPaywall ? 'Building starts at $5. Same account as the Mirg app.' : 'Free to try. Same account as the Mirg app.'
      } finally {
        $('signin-google').disabled = false
      }
    }
    $('signin-other').onclick = () => {
      store.set(PENDING_KEY, null)
      err.hidden = true
      showEmail()
    }
    $('signin-resend').onclick = async () => {
      err.hidden = true
      const wait = 30 - Math.round((Date.now() - sentAt) / 1000)
      if (wait > 0) {
        err.textContent = 'You can send a new code in ' + wait + ' seconds.'
        err.hidden = false
        return
      }
      try {
        await send()
        $('signin-note').textContent = 'We sent a new code to ' + email + '. Use the newest one.'
      } catch (ex) {
        err.textContent = friendlyAuthError(ex.message)
        err.hidden = false
      }
    }
    $('signin-form').onsubmit = async (e) => {
      e.preventDefault()
      err.hidden = true
      $('signin-go').disabled = true
      try {
        if (stage === 'email') {
          email = $('email').value.trim().toLowerCase()
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.')
          await send()
          $('signin-code').value = ''
          showCode()
        } else {
          const code = $('signin-code').value.replace(/\s+/g, '')
          if (!code) throw new Error('Enter the code from the email.')
          keep(await auth('verify', { type: 'email', email, token: code }), email)
          store.set(PENDING_KEY, null)
          await refreshMe()
          // Show this account's own games on the start page.
          if (!$('start').hidden) showStart()
          done(true)
        }
      } catch (ex) {
        err.textContent = friendlyAuthError(ex.message)
        err.hidden = false
      } finally {
        $('signin-go').disabled = false
      }
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Saved games, in this browser.

const db = (() => {
  let opened = null
  const memory = new Map()
  const open = () =>
    (opened =
      opened ||
      new Promise((resolve) => {
        try {
          const req = indexedDB.open('mirg-create', 1)
          req.onupgradeneeded = () => req.result.createObjectStore('projects', { keyPath: 'id' })
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => resolve(null)
        } catch (e) {
          resolve(null)
        }
      }))
  const run = async (mode, fn) => {
    const d = await open()
    if (!d) return fn(null)
    return new Promise((resolve, reject) => {
      const tx = d.transaction('projects', mode)
      const req = fn(tx.objectStore('projects'))
      tx.oncomplete = () => resolve(req && req.result)
      tx.onerror = () => reject(tx.error)
    })
  }
  return {
    all: () => run('readonly', (s) => (s ? s.getAll() : { result: [...memory.values()] })).then((r) => r || [...memory.values()]),
    put: (p) => run('readwrite', (s) => (s ? s.put(p) : void memory.set(p.id, p))),
    del: (id) => run('readwrite', (s) => (s ? s.delete(id) : void memory.delete(id)))
  }
})()

let project = null
let saveTimer = null
function save() {
  if (!project) return
  project.updated = Date.now()
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => db.put(project).catch(() => undefined), 300)
}

function titleOf(files) {
  const m = /<title>([^<]{1,80})<\/title>/i.exec(files['index.html'] || '')
  return m ? m[1].trim() : null
}

// ---------------------------------------------------------------------------------------------
// Pictures and 3D models the agent made, kept beside the text files in project.assets:
// path -> { type, data (base64), width, height }. They cost the user's tokens, so Restore keeps them.

const IMAGE_MODEL = 'gpt-image-2.6-flare'
// Room for Mirg Library items (a PBR texture is 4 or 5 files). 100 MB is also the most a shared game can be.
const MAX_ASSETS = 120
const MAX_ASSET_TOTAL = 100 * 1024 * 1024
const PICTURES_PER_MESSAGE = 4
const MODELS_PER_MESSAGE = 2
const SOUNDS_PER_MESSAGE = 4
let picturesThisMessage = 0
let modelsThisMessage = 0
let soundsThisMessage = 0
// Files the user attached to a message (anything that is not a picture or text), kept in the project
// like the desktop app keeps them: the agent copies what the game needs into place. They are left out
// of the running game and of what is shared, but are in the downloaded .zip.
const ATTACH_DIR = '.mirg/attachments/'
const isAttachment = (path) => path.startsWith(ATTACH_DIR)

function assets(p) {
  p = p || project
  if (!p) return {}
  if (!p.assets) p.assets = {}
  return p.assets
}
/** The assets the game itself uses: everything but the user's attachments. */
function gameAssets(p) {
  const out = {}
  for (const [path, a] of Object.entries(assets(p))) if (!isAttachment(path)) out[path] = a
  return out
}
const assetSize = (a) => Math.floor((a.data.length * 3) / 4)
/** What a binary file in the project is, in a few words, for the agent and the Code tab. */
function assetKind(a) {
  if (/radiance|exr/.test(a.type)) return 'HDRI'
  if (/^image\//.test(a.type)) return 'picture'
  if (/^audio\//.test(a.type)) return 'sound'
  if (/^model\//.test(a.type)) return '3D model'
  return 'file'
}
function assetLabel(a) {
  const k = assetKind(a)
  if (k === 'picture' && a.width) return 'picture, ' + a.width + 'x' + a.height + ', ' + kb(assetSize(a))
  if (k === 'sound' && a.seconds) return 'sound, ' + a.seconds + ' s, ' + kb(assetSize(a))
  return k + ', ' + kb(assetSize(a))
}

function bytesOf(base64) {
  const bin = atob(base64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function base64Of(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Every picture, sound and model as bytes, by path: for sharing (without the attachments) and the download (with them). */
function assetFiles(p, withAttachments) {
  const out = {}
  for (const [path, a] of Object.entries(withAttachments ? assets(p) : gameAssets(p))) out[path] = bytesOf(a.data)
  return out
}

function putAsset(path, type, data, extra) {
  const all = assets()
  if (project.files[path] !== undefined) throw new Error(path + ' is a text file. Save the ' + (/^audio\//.test(type) ? 'sound' : /^image\//.test(type) ? 'picture' : 'file') + ' under another name.')
  if (!all[path] && Object.keys(all).length >= MAX_ASSETS) throw new Error('The project has ' + MAX_ASSETS + ' pictures, sounds, models and attached files, the most it can hold. Reuse them, or delete ones it does not use.')
  const others = Object.entries(all).reduce((n, [p, a]) => (p === path ? n : n + assetSize(a)), 0)
  if (others + (data.length * 3) / 4 > MAX_ASSET_TOTAL) throw new Error('The pictures, sounds, models and attached files would take more than ' + MAX_ASSET_TOTAL / 1024 / 1024 + ' MB. Delete ones the project does not use.')
  all[path] = Object.assign({ type, data }, extra || {})
  fileChanged(path)
}

const kb = (bytes) => (bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB')

/** A picture made smaller for the game: scaled down to `maxSize` and saved as WebP where the browser can. */
async function shrinkPicture(png64, maxSize) {
  const img = new Image()
  img.src = 'data:image/png;base64,' + png64
  await img.decode()
  const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight))
  const width = Math.max(1, Math.round(img.naturalWidth * scale))
  const height = Math.max(1, Math.round(img.naturalHeight * scale))
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  c.getContext('2d').drawImage(img, 0, 0, width, height)
  const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/webp', 0.86))
  if (blob && blob.type === 'image/webp') return { type: 'image/webp', ext: 'webp', data: base64Of(new Uint8Array(await blob.arrayBuffer())), width, height }
  return { type: 'image/png', ext: 'png', data: scale < 1 ? c.toDataURL('image/png').split(',')[1] : png64, width, height }
}

/** A picture as a PNG data URL, which the 3D service reads (it may not take WebP). */
async function pngDataUrl(a) {
  if (a.type === 'image/png') return 'data:image/png;base64,' + a.data
  const img = new Image()
  img.src = 'data:' + a.type + ';base64,' + a.data
  await img.decode()
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  c.getContext('2d').drawImage(img, 0, 0)
  return c.toDataURL('image/png')
}

/**
 * A picture as the model is shown it: as it is when it is already small enough, otherwise scaled
 * down to `maxEdge` (PNG keeps a sprite's transparency; a big picture is much smaller as JPEG).
 * Returns { mediaType, data, width, height, fullWidth, fullHeight }.
 */
async function imageForModel(type, data, maxEdge) {
  const img = new Image()
  img.src = 'data:' + type + ';base64,' + data
  await img.decode()
  const fullWidth = img.naturalWidth
  const fullHeight = img.naturalHeight
  const scale = Math.min(1, maxEdge / Math.max(fullWidth, fullHeight, 1))
  if (scale === 1 && /^image\/(png|jpeg|webp|gif)$/.test(type) && data.length < 1_400_000) return { mediaType: type, data, width: fullWidth, height: fullHeight, fullWidth, fullHeight }
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(fullWidth * scale))
  c.height = Math.max(1, Math.round(fullHeight * scale))
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  let url = c.toDataURL('image/png')
  if (url.length > 600_000) {
    const x = c.getContext('2d')
    x.globalCompositeOperation = 'destination-over'
    x.fillStyle = '#fff'
    x.fillRect(0, 0, c.width, c.height)
    url = c.toDataURL('image/jpeg', 0.85)
  }
  return { mediaType: url.slice(5, url.indexOf(';')), data: url.split(',')[1], width: c.width, height: c.height, fullWidth, fullHeight }
}

/** The account API, for a reply that is a file rather than JSON. */
async function callFile(path, body) {
  const t = await token()
  if (!t) throw new Error('Sign in first.')
  const response = await fetch(API + path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + t, 'x-mirg-device': device(), 'x-mirg-client': client(), 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error((data.error && data.error.message) || 'Mirg server error ' + response.status + '.')
  }
  return new Uint8Array(await response.arrayBuffer())
}

/** Wait for a 3D job. If the user stops, it is followed to the end anyway, so the server can bill or refund it. */
async function waitModel(task, label, progress) {
  const signal = running && running.signal
  const deadline = Date.now() + 20 * 60_000
  for (;;) {
    if (Date.now() > deadline) throw new Error('The 3D job did not finish within 20 minutes.')
    if (signal && signal.aborted) {
      ;(async () => {
        for (let i = 0; i < 300; i++) {
          const job = await call('POST', '/model/status', { task }).catch(() => null)
          if (job && ['SUCCEEDED', 'FAILED', 'CANCELED'].includes(job.status)) return
          await sleep(4000)
        }
      })()
      throw Object.assign(new Error('Stopped.'), { name: 'AbortError' })
    }
    const job = await call('POST', '/model/status', { task })
    if (job.status === 'SUCCEEDED') return job
    if (job.status === 'FAILED' || job.status === 'CANCELED') throw new Error('The 3D job failed: ' + (job.error || job.status) + '. No tokens were used.')
    if (progress) progress(label + ' · ' + (job.progress || 0) + '%')
    await sleep(4000)
  }
}

/** A yes or no from the user in the chat, before the agent spends a lot of their tokens. */
const confirms = new Map()
/** `always` names a setting the card's "Always allow" box turns on, so the question is not asked again. */
function askConfirm(text, always) {
  const item = addItem(Object.assign({ kind: 'confirm', text }, always ? { always } : {}))
  return new Promise((resolve) => {
    const done = (yes, alwaysToo) => {
      if (item.answer !== undefined) return
      item.answer = yes
      if (yes && alwaysToo && item.always) {
        settings[item.always] = true
        keepSettings()
        item.alwaysSet = true
      }
      confirms.delete(item)
      refresh(item)
      save()
      resolve(yes)
    }
    confirms.set(item, done)
    refresh(item)
    if (running && running.signal) running.signal.addEventListener('abort', () => done(false), { once: true })
  })
}

/**
 * Runs inside the game's page, before its own code: pictures and models are served from the page
 * itself, so plain relative paths ("assets/hero.webp") work in fetch, XHR, <img>, Image and loaders,
 * as they do once the game is shared. Must not use anything from outside (it is sent as text).
 */
function assetBoot() {
  var A = window.__mirgAssets || {}
  var made = {}
  var dir = ''
  try {
    dir = new URL('.', document.baseURI).href
  } catch (e) {}
  function url(p) {
    if (made[p]) return made[p]
    var a = A[p]
    var bin = atob(a.d)
    var u = new Uint8Array(bin.length)
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i)
    return (made[p] = URL.createObjectURL(new Blob([u], { type: a.t })))
  }
  function local(s) {
    if (typeof s !== 'string' || !s) return null
    var p
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.indexOf('//') === 0) {
      if (!dir || s.indexOf(dir) !== 0) return null
      p = s.slice(dir.length)
    } else p = s.replace(/^\.?\//, '')
    p = p.split(/[?#]/)[0]
    try {
      p = decodeURIComponent(p)
    } catch (e) {}
    return Object.prototype.hasOwnProperty.call(A, p) ? url(p) : null
  }
  // three.js's loaders make a Request first, which cannot take a relative path in this page.
  var R = window.Request
  if (R) {
    var Req = function Request(input, init) {
      return new R((typeof input === 'string' && local(input)) || input, init)
    }
    Req.prototype = R.prototype
    window.Request = Req
  }
  var f = window.fetch
  window.fetch = function (u, o) {
    var b = local(typeof u === 'string' ? u : u && u.url)
    return b ? f.call(this, b, o) : f.apply(this, arguments)
  }
  var open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (m, u) {
    var b = local(String(u))
    if (!b) return open.apply(this, arguments)
    var args = Array.prototype.slice.call(arguments)
    args[1] = b
    return open.apply(this, args)
  }
  ;['HTMLImageElement', 'HTMLMediaElement', 'HTMLSourceElement'].forEach(function (n) {
    var C = window[n]
    var d = C && Object.getOwnPropertyDescriptor(C.prototype, 'src')
    if (!d || !d.set) return
    Object.defineProperty(C.prototype, 'src', {
      get: d.get,
      set: function (v) {
        d.set.call(this, local(String(v)) || v)
      },
      configurable: true,
      enumerable: d.enumerable
    })
  })
  // new Audio('assets/hit.mp3') sets its address without going through src, so it is wrapped too.
  var Au = window.Audio
  if (Au) {
    var Audio2 = function Audio(s) {
      var a = new Au()
      if (s !== undefined) a.src = s
      return a
    }
    Audio2.prototype = Au.prototype
    window.Audio = Audio2
  }
  var setAttr = Element.prototype.setAttribute
  Element.prototype.setAttribute = function (n, v) {
    if (/^(src|href)$/i.test(n)) {
      var b = local(String(v))
      if (b) v = b
    }
    return setAttr.call(this, n, v)
  }
}

// ---------------------------------------------------------------------------------------------
// Running the game: one HTML document built from the files, in a sandboxed frame.

// The game's sound, off or on; remembered on this browser.
let gameMuted = false
try {
  gameMuted = localStorage.getItem('mirg-game-muted') === '1'
} catch (e) {}
function showMuted() {
  const b = $('mute')
  if (!b) return
  b.innerHTML = (gameMuted ? 'Unmute' : 'Mute') + '<span class="wide-only" data-word-lower>' + (appsOn() || (project && project.kind === 'app') ? '' : ' game') + '</span>'
  b.setAttribute('aria-pressed', String(gameMuted))
}
function setGameMuted(on) {
  gameMuted = on
  try {
    localStorage.setItem('mirg-game-muted', on ? '1' : '0')
  } catch (e) {}
  showMuted()
  if (frame && frame.contentWindow) frame.contentWindow.postMessage({ type: 'mute', on }, '*')
}

/** Runs first inside the game: reports logs, answers eval and input requests, stands in for storage. */
const BOOT = `(function(){
var P=function(m){try{m.mirg=1;parent.postMessage(m,'*')}catch(e){}};
function fmt(v,deep){try{if(typeof v==='string')return v;if(v instanceof Error)return v.stack||String(v);if(v===undefined)return 'undefined';if(typeof v==='function')return 'function '+(v.name||'');var seen=new WeakSet();var s=JSON.stringify(v,function(k,x){if(typeof x==='object'&&x!==null){if(seen.has(x))return '[circular]';seen.add(x);if(x instanceof Node)return '<'+(x.nodeName||'node').toLowerCase()+'>'}if(typeof x==='function')return undefined;return x});return s===undefined?String(v):(s.length>(deep?8000:2000)?s.slice(0,deep?8000:2000)+'…':s)}catch(e){return String(v)}}
function mem(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}
try{window.localStorage.length}catch(e){try{Object.defineProperty(window,'localStorage',{value:mem(),configurable:true});Object.defineProperty(window,'sessionStorage',{value:mem(),configurable:true})}catch(e2){}}
try{Object.defineProperty(document,'cookie',{get:function(){return ''},set:function(){},configurable:true})}catch(e){}
['log','info','warn','error','debug'].forEach(function(l){var o=console[l];console[l]=function(){try{P({type:'log',level:l==='debug'||l==='info'?'log':l,text:Array.prototype.map.call(arguments,function(a){return fmt(a)}).join(' ')})}catch(e){}return o&&o.apply(console,arguments)}});
addEventListener('error',function(e){if(e.target&&e.target!==window&&e.target.tagName){P({type:'log',level:'error',text:'Could not load '+(e.target.src||e.target.href||e.target.tagName)});return}P({type:'log',level:'error',text:(e.message||'Error')+(e.lineno?' (line '+e.lineno+(e.filename&&e.filename.indexOf('data:')!==0?' of '+e.filename.split('/').pop():'')+')':'')+(e.error&&e.error.stack?'\\n'+e.error.stack:'')})},true);
addEventListener('unhandledrejection',function(e){P({type:'log',level:'error',text:'Unhandled promise rejection: '+fmt(e.reason)})});
var FILES=window.__mirgFiles||{};
var of=window.fetch;window.fetch=function(u,o){try{var s=typeof u==='string'?u:(u&&u.url)||'';if(!/^[a-z]+:/i.test(s)){var p=s.replace(/^\\.?\\//,'').split(/[?#]/)[0];if(Object.prototype.hasOwnProperty.call(FILES,p)){var t=/\\.json$/.test(p)?'application/json':/\\.svg$/.test(p)?'image/svg+xml':'text/plain';return Promise.resolve(new Response(FILES[p],{status:200,headers:{'content-type':t}}))}}}catch(e){}return of.apply(this,arguments)};
var DEV=window.__mirgDevice||null;
var CODES={' ':'Space',Space:'Space',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',Enter:'Enter',Escape:'Escape',Shift:'ShiftLeft',Control:'ControlLeft',Alt:'AltLeft',Meta:'MetaLeft',Tab:'Tab',Backspace:'Backspace'};
var KEYCODES={' ':32,Enter:13,Escape:27,Tab:9,Backspace:8,Shift:16,Control:17,Alt:18,Meta:91,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40};
function code(k){if(CODES[k])return CODES[k];if(/^[a-z]$/i.test(k))return 'Key'+k.toUpperCase();if(/^[0-9]$/.test(k))return 'Digit'+k;return k}
function keyName(k){k=String(k);return k==='Space'||k==='Spacebar'?' ':k==='Esc'?'Escape':k==='Up'||k==='Down'||k==='Left'||k==='Right'?'Arrow'+k:k}
function target(){var a=document.activeElement;return a&&a!==document.body&&a!==document.documentElement?a:(document.querySelector('canvas')||document.body)}
function sleep(ms){return new Promise(function(r){setTimeout(r,ms)})}
function key(type,k){var name=keyName(k);var c=KEYCODES[name]||(name.length===1?name.toUpperCase().charCodeAt(0):0);var ev=new KeyboardEvent(type,{key:name,code:code(k==='Space'?'Space':name),bubbles:true,cancelable:true,composed:true});try{Object.defineProperty(ev,'keyCode',{get:function(){return c}});Object.defineProperty(ev,'which',{get:function(){return c}})}catch(e){}target().dispatchEvent(ev)}
function at(x,y){return document.elementFromPoint(x,y)||document.body}
function pt(type,el,x,y,kind,buttons){var move=/move/.test(type);var o={clientX:x,clientY:y,screenX:x,screenY:y,bubbles:true,cancelable:true,composed:true,view:window,pointerId:kind==='touch'?2:1,isPrimary:true,pointerType:kind,button:move&&type.indexOf('pointer')===0?-1:0,buttons:buttons,width:1,height:1,pressure:buttons?0.5:0};var ev=type.indexOf('pointer')===0?new PointerEvent(type,o):new MouseEvent(type,o);el.dispatchEvent(ev);return ev}
function tev(type,el,x,y,end){var t;var init={identifier:7,target:el,clientX:x,clientY:y,pageX:x+scrollX,pageY:y+scrollY,screenX:x,screenY:y,radiusX:1,radiusY:1,force:1};try{t=new Touch(init)}catch(e){t=init}var list=end?[]:[t];var ev;try{ev=new TouchEvent(type,{bubbles:true,cancelable:true,composed:true,view:window,touches:list,targetTouches:list,changedTouches:[t]})}catch(e){ev=new Event(type,{bubbles:true,cancelable:true,composed:true});try{Object.defineProperty(ev,'touches',{value:list});Object.defineProperty(ev,'targetTouches',{value:list});Object.defineProperty(ev,'changedTouches',{value:[t]})}catch(e2){}}el.dispatchEvent(ev);return ev}
function focusOn(el){try{if(el&&el.focus&&/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))el.focus()}catch(e){}}
async function click(x,y,hold){var el=at(x,y);pt('pointerdown',el,x,y,'mouse',1);pt('mousedown',el,x,y,'mouse',1);focusOn(el);await sleep(hold);pt('pointerup',el,x,y,'mouse',0);pt('mouseup',el,x,y,'mouse',0);pt('click',el,x,y,'mouse',0)}
async function tap(x,y,hold){if(!(DEV&&DEV.touch))return click(x,y,hold);var el=at(x,y);pt('pointerdown',el,x,y,'touch',1);var s=tev('touchstart',el,x,y);await sleep(hold);pt('pointerup',el,x,y,'touch',0);var e=tev('touchend',el,x,y,true);if(!s.defaultPrevented&&!e.defaultPrevented){pt('mousedown',el,x,y,'mouse',1);focusOn(el);pt('mouseup',el,x,y,'mouse',0);pt('click',el,x,y,'mouse',0)}}
async function swipe(x0,y0,x1,y1,ms){var touch=DEV&&DEV.touch,kind=touch?'touch':'mouse',el=at(x0,y0),n=Math.max(4,Math.round(ms/16));pt('pointerdown',el,x0,y0,kind,1);if(touch)tev('touchstart',el,x0,y0);else pt('mousedown',el,x0,y0,kind,1);
for(var i=1;i<=n;i++){await sleep(ms/n);var x=x0+(x1-x0)*i/n,y=y0+(y1-y0)*i/n;pt('pointermove',touch?el:at(x,y),x,y,kind,1);if(touch)tev('touchmove',el,x,y);else pt('mousemove',at(x,y),x,y,kind,1)}
pt('pointerup',touch?el:at(x1,y1),x1,y1,kind,0);if(touch)tev('touchend',el,x1,y1,true);else pt('mouseup',at(x1,y1),x1,y1,kind,0)}
async function act(a){var t=a.type;if(!t)t=a.wait?'wait':a.key?'press':a.tap?'tap':'';
var hold=Math.min(10000,a.hold_ms!=null?a.hold_ms:!a.type&&a.ms!=null?a.ms:60);var x=a.tap?a.tap[0]:a.x,y=a.tap?a.tap[1]:a.y;
if(t==='wait')return sleep(Math.min(10000,a.ms!=null?a.ms:a.wait||0));
if(t==='press'){key('keydown',a.key);await sleep(hold);key('keyup',a.key);return}
if(t==='key_down'||t==='key_up')return key(t==='key_down'?'keydown':'keyup',a.key);
if(t==='tap')return tap(x,y,hold);
if(t==='click')return click(x,y,60);
if(t==='mouse_move'){var el=at(x,y);pt('pointermove',el,x,y,'mouse',0);pt('mousemove',el,x,y,'mouse',0);return}
if(t==='swipe')return swipe(x,y,a.to_x,a.to_y,Math.min(10000,a.ms||250));
throw new Error('Unknown input type '+t)}
// A phone or tablet preview: the page sees a touch device (its user agent, touch support, a coarse
// pointer), and the mouse in the preview acts as a finger, as in the desktop app.
if(DEV&&DEV.touch){try{var N=navigator;var def=function(k,v){try{Object.defineProperty(N,k,{get:function(){return v},configurable:true})}catch(e){}};
if(DEV.ua){def('userAgent',DEV.ua);def('appVersion',DEV.ua.replace(/^Mozilla\\//,''))}def('platform',DEV.os==='ios'?'iPhone':'Linux armv8l');def('maxTouchPoints',5);if(DEV.os==='ios'){def('vendor','Apple Computer, Inc.');def('userAgentData',undefined)}
if(!('ontouchstart' in window))window.ontouchstart=null;if(!('ontouchstart' in document))document.ontouchstart=null;
var MM=window.matchMedia;if(MM)window.matchMedia=function(q){var m=/^\\s*\\(\\s*(any-)?(pointer|hover)\\s*:\\s*([a-z]+)\\s*\\)\\s*$/i.exec(String(q));if(!m)return MM.apply(window,arguments);var yes=m[2].toLowerCase()==='pointer'?m[3].toLowerCase()==='coarse':m[3].toLowerCase()==='none';return{matches:yes,media:String(q),onchange:null,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false}}};
var TD=null;var fwd=function(type){return function(e){if(!e.isTrusted||e.button>0)return;if(type!=='touchstart'&&!TD)return;var el=type==='touchstart'?e.target||document.body:TD;if(type==='touchstart')TD=el;var ev=tev(type,el,e.clientX,e.clientY,type==='touchend');if(type==='touchend')TD=null;if(ev.defaultPrevented){e.preventDefault();e.stopImmediatePropagation()}}};
addEventListener('mousedown',fwd('touchstart'),true);addEventListener('mousemove',fwd('touchmove'),true);addEventListener('mouseup',fwd('touchend'),true)}catch(e){}}
var MUTED=!!window.__mirgMuted,GAINS=[],MEDIA=[];
try{var AC=window.BaseAudioContext||window.AudioContext||window.webkitAudioContext;var DD=AC&&Object.getOwnPropertyDescriptor(AC.prototype,'destination');if(DD&&DD.get){var GW=new WeakMap();Object.defineProperty(AC.prototype,'destination',{configurable:true,get:function(){var real=DD.get.call(this);if(window.OfflineAudioContext&&this instanceof OfflineAudioContext)return real;var g=GW.get(this);if(!g){g=this.createGain();g.gain.value=MUTED?0:1;g.connect(real);GW.set(this,g);GAINS.push(g)}return g}})}}catch(e){}
try{var PLAY=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(){if(MEDIA.indexOf(this)<0)MEDIA.push(this);if(MUTED)this.muted=true;return PLAY.apply(this,arguments)}}catch(e){}
function setMuted(on){MUTED=on;GAINS.forEach(function(g){try{g.gain.value=on?0:1}catch(e){}});MEDIA.concat(Array.prototype.slice.call(document.querySelectorAll('audio,video'))).forEach(function(m){try{m.muted=on}catch(e){}})}
addEventListener('message',function(e){if(e.source===parent&&e.data&&e.data.type==='mute')setMuted(!!e.data.on)});
addEventListener('message',async function(e){if(e.source!==parent)return;var m=e.data||{};
if(m.type==='eval'){try{var r;try{r=(0,eval)('('+m.code+'\\n)')}catch(se){if(!(se instanceof SyntaxError))throw se;r=(0,eval)('(async function(){'+m.code+'\\n})()')}if(r&&typeof r.then==='function')r=await r;P({type:'evalResult',id:m.id,ok:true,value:fmt(r,true)})}catch(err){P({type:'evalResult',id:m.id,ok:false,value:String(err&&err.stack||err)})}}
if(m.type==='input'){try{for(var i=0;i<(m.actions||[]).length;i++)await act(m.actions[i]);P({type:'inputDone',id:m.id,ok:true})}catch(err){P({type:'inputDone',id:m.id,ok:false,value:String(err)})}}});
try{var gc=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(t,o){if(/webgl/i.test(String(t))){o=Object.assign({},o||{},{preserveDrawingBuffer:true})}return gc.call(this,t,o)}}catch(e){}
// A picture of the game as the player sees it: the whole page, with each canvas drawn in its place
// (page elements such as menus, text and buttons included). If the browser will not allow that,
// the biggest canvas alone.
var MAP=null;
function canvasShot(c,max){var w=Math.min(max||800,c.width),h=Math.round(c.height*w/c.width);var out=document.createElement('canvas');out.width=w;out.height=h;var x=out.getContext('2d');x.fillStyle='#000';x.fillRect(0,0,w,h);x.drawImage(c,0,0,w,h);var r=c.getBoundingClientRect();MAP={ox:r.left,oy:r.top,sx:r.width/w,sy:r.height/h,w:w,h:h};return out.toDataURL('image/jpeg',0.82)}
function pageShot(max){return new Promise(function(done){try{
var W=innerWidth,H=innerHeight;if(W<40||H<40)return done(null);
var LAYOUT=['position','top','left','right','bottom','width','height','display','z-index','transform','transform-origin','margin','opacity','object-fit','border-radius'];
var clone=document.documentElement.cloneNode(true);
[].slice.call(clone.querySelectorAll('script,noscript,iframe,video,audio')).forEach(function(n){n.remove()});
var from=[].slice.call(document.querySelectorAll('canvas')),to=[].slice.call(clone.querySelectorAll('canvas'));
from.forEach(function(c,i){var d=to[i];if(!d)return;var img=document.createElement('img');
for(var a=0;a<c.attributes.length;a++)if(c.attributes[a].name!=='width'&&c.attributes[a].name!=='height')img.setAttribute(c.attributes[a].name,c.attributes[a].value);
var cs=getComputedStyle(c),r=c.getBoundingClientRect(),st=LAYOUT.map(function(k){return k+':'+cs.getPropertyValue(k)}).join(';');
img.setAttribute('style',st+';width:'+r.width+'px;height:'+r.height+'px');
try{img.src=c.width*c.height>0?c.toDataURL():''}catch(e){}d.replaceWith(img)});
var vals=[].slice.call(document.querySelectorAll('input,textarea,select')),cv=[].slice.call(clone.querySelectorAll('input,textarea,select'));
vals.forEach(function(el,i){var d=cv[i];if(!d)return;if(el.type==='checkbox'||el.type==='radio'){if(el.checked)d.setAttribute('checked','')}else if(el.tagName==='TEXTAREA')d.textContent=el.value;else if(el.tagName!=='SELECT')d.setAttribute('value',el.value)});
var body=clone.querySelector('body');if(body)body.style.margin=getComputedStyle(document.body).margin;
clone.style.width=W+'px';clone.style.height=H+'px';clone.style.overflow='hidden';
var xml=new XMLSerializer().serializeToString(clone);
var svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'" height="'+H+'"><foreignObject x="0" y="0" width="100%" height="100%">'+xml+'</foreignObject></svg>';
var pic=new Image(),t=setTimeout(function(){done(null)},2500);
pic.onload=function(){clearTimeout(t);try{var w=Math.min(max||800,W),h=Math.round(H*w/W);MAP={ox:0,oy:0,sx:W/w,sy:H/h,w:w,h:h};var out=document.createElement('canvas');out.width=w;out.height=h;var x=out.getContext('2d');
var bg=getComputedStyle(document.body).backgroundColor;x.fillStyle=bg&&bg!=='rgba(0, 0, 0, 0)'?bg:(getComputedStyle(document.documentElement).backgroundColor||'#fff');if(x.fillStyle==='rgba(0, 0, 0, 0)')x.fillStyle='#fff';x.fillRect(0,0,w,h);
x.drawImage(pic,0,0,w,h);done(out.toDataURL('image/jpeg',0.82))}catch(e){done(null)}};
pic.onerror=function(){clearTimeout(t);done(null)};
pic.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)}catch(e){done(null)}})}
addEventListener('message',async function(e){if(e.source!==parent)return;var m=e.data||{};if(m.type!=='snapshot')return;var url=null;
var max=Math.min(1600,Number(m.max)||800);MAP=null;try{url=await pageShot(max)}catch(err){url=null}
if(!url){try{var cs=[].slice.call(document.querySelectorAll('canvas')).filter(function(c){var r=c.getBoundingClientRect();return c.width*c.height>0&&r.width>40&&r.height>40}).sort(function(a,b){return b.width*b.height-a.width*a.height});if(cs[0])url=canvasShot(cs[0],max)}catch(err){url=null}}
P({type:'snapshotResult',id:m.id,ok:true,value:url,map:url?MAP:null,W:innerWidth,H:innerHeight})});
addEventListener('load',function(){P({type:'loaded'})});
})();`

function b64(text) {
  const bytes = utf8(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

function resolvePath(fromFile, spec) {
  const parts = spec.startsWith('/') ? [] : fromFile.split('/').slice(0, -1)
  for (const seg of spec.replace(/^\//, '').split(/[?#]/)[0].split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

const isLocal = (url) => url && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)

/** Build one HTML document that runs the project with no server: modules become data: URLs. */
function bundle(files, made) {
  made = made || {}
  const memo = new Map()
  const asData = (p) => 'data:' + made[p].type + ';base64,' + made[p].data
  // Pictures named in CSS (backgrounds) are put in place; code reaches them through assetBoot.
  const cssUrls = (css, from) =>
    css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (all, q, u) => {
      if (!isLocal(u)) return all
      const p = resolvePath(from, u)
      return made[p] ? 'url("' + asData(p) + '")' : all
    })
  const moduleUrl = (path, stack) => {
    if (memo.has(path)) return memo.get(path)
    if (stack.includes(path)) throw new Error('Modules import each other in a circle: ' + [...stack, path].join(' → '))
    const src = files[path]
    if (src === undefined) throw new Error('A file imports ' + path + ', which does not exist.')
    const url = 'data:text/javascript;base64,' + b64(rewrite(src, path, [...stack, path]) + '\n//# sourceURL=' + path)
    memo.set(path, url)
    return url
  }
  const rewrite = (src, from, stack) =>
    src.replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\2/g, (all, head, q, spec) => {
      if (!isLocal(spec) || !/^(\.{1,2}\/|\/)/.test(spec)) return all
      const path = resolvePath(from, spec)
      return head + q + moduleUrl(path, stack) + q
    })

  const doc = new DOMParser().parseFromString(files['index.html'] || '<!doctype html><html><head></head><body></body></html>', 'text/html')
  for (const s of [...doc.querySelectorAll('script')]) {
    const src = s.getAttribute('src')
    const isModule = (s.getAttribute('type') || '').toLowerCase() === 'module'
    if (src && isLocal(src)) {
      const path = resolvePath('index.html', src)
      if (files[path] === undefined) {
        s.removeAttribute('src')
        s.textContent = 'console.error(' + JSON.stringify('Could not load ' + src + ': there is no such file.') + ')'
        continue
      }
      if (isModule) s.setAttribute('src', moduleUrl(path, ['index.html']))
      else {
        s.removeAttribute('src')
        s.textContent = files[path] + '\n//# sourceURL=' + path
      }
    } else if (!src && isModule) {
      s.textContent = rewrite(s.textContent, 'index.html', ['index.html'])
    }
  }
  for (const l of [...doc.querySelectorAll('link[rel="stylesheet"]')]) {
    const href = l.getAttribute('href')
    if (!isLocal(href)) continue
    const style = doc.createElement('style')
    const cssPath = resolvePath('index.html', href)
    style.textContent = cssUrls(files[cssPath] || '', cssPath)
    l.replaceWith(style)
  }
  for (const st of [...doc.querySelectorAll('style')]) st.textContent = cssUrls(st.textContent, 'index.html')
  for (const el of [...doc.querySelectorAll('[style]')]) el.setAttribute('style', cssUrls(el.getAttribute('style'), 'index.html'))
  // Small text files (levels, SVG art) can be fetched or shown by relative path.
  const data = {}
  for (const [p, text] of Object.entries(files)) if (/\.(json|txt|csv|svg|glsl|frag|vert)$/i.test(p)) data[p] = text
  for (const img of [...doc.querySelectorAll('img[src]')]) {
    const p = resolvePath('index.html', img.getAttribute('src'))
    if (isLocal(img.getAttribute('src')) && /\.svg$/i.test(p) && files[p] !== undefined) img.setAttribute('src', 'data:image/svg+xml;base64,' + b64(files[p]))
    else if (isLocal(img.getAttribute('src')) && made[p]) img.setAttribute('src', asData(p))
  }
  // Sounds and videos named in the page itself (<audio src>, <source src>); code reaches them through assetBoot.
  for (const el of [...doc.querySelectorAll('audio[src], video[src], source[src]')]) {
    const src = el.getAttribute('src')
    const p = isLocal(src) && resolvePath('index.html', src)
    if (p && made[p]) el.setAttribute('src', asData(p))
  }
  const served = {}
  for (const [p, a] of Object.entries(made)) served[p] = { t: a.type, d: a.data }
  const boot = doc.createElement('script')
  boot.textContent =
    'window.__mirgFiles=' +
    JSON.stringify(data).replace(/</g, '\\u003c') +
    ';window.__mirgAssets=' +
    JSON.stringify(served) +
    ';window.__mirgMuted=' +
    (gameMuted ? 'true' : 'false') +
    ';window.__mirgDevice=' +
    JSON.stringify(deviceInfo()) +
    ';\n' +
    BOOT +
    '\n;(' +
    assetBoot.toString() +
    ')();'
  doc.head.insertBefore(boot, doc.head.firstChild)
  return '<!doctype html>\n' + doc.documentElement.outerHTML
}

let frame = null
let logs = []
// Every console line gets a number, so the agent is told about new warnings and errors once.
let logSeq = 0
let logCursor = 0
let loaded = null
const pending = new Map()

/** Stop the game: its page, sound and all, until Restart game (or the agent) runs it again. */
function stopGame() {
  if (frame) frame.remove()
  frame = null
  pending.delete('load')
  $('game-empty').hidden = false
  $('game-empty').textContent = appsOn() || (project && project.kind === 'app') ? 'Stopped. Press Restart to run it again.' : 'The game is stopped. Press Restart game to play it again.'
}

/** "Preview" with apps on (a project may be a game or an app), "Game" otherwise. */
function renderWords() {
  const any = appsOn() || (project && project.kind === 'app')
  document.querySelectorAll('[data-word]').forEach((el) => (el.textContent = any ? 'Preview' : 'Game'))
  document.querySelectorAll('[data-word-lower]').forEach((el) => (el.textContent = any ? '' : ' game'))
}

/** The app toolkit's answers for the app running in the preview (apphost.js), while one is. */
let appHost = null

function runGame() {
  logs = []
  renderErrors()
  renderConsole()
  $('game-empty').hidden = true
  if (frame) frame.remove()
  if (!project || !project.files['index.html']) {
    $('game-empty').hidden = false
    $('game-empty').textContent = 'What you make will appear here.'
    frame = null
    return Promise.resolve(false)
  }
  frame = document.createElement('iframe')
  frame.dataset.device = JSON.stringify(deviceInfo())
  if (appHost) appHost.detach()
  appHost = null
  // With apps on, the preview runs on Mirg's separate address for shared creations (play.mirg.ai),
  // not walled off as a page of no address: browsers only let a page with a real address use the
  // microphone, camera or location. It still cannot reach this page or its sign-in. It may also show
  // dialogs, forms, downloads and links in a new tab (the maker is the one trying it).
  const hosted = appsOn() || project.kind === 'app'
  if (hosted) {
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock allow-modals allow-forms allow-downloads allow-popups')
    frame.setAttribute('allow', 'fullscreen; autoplay; gamepad; clipboard-write; microphone; camera; geolocation; display-capture')
    frame.title = 'Preview'
    // An app's saved data and AI, answered by this page (apphost.js), kept apart for each project.
    if (window.MirgAppHost) appHost = window.MirgAppHost.attach({ frame, preview: true, key: project.id, title: project.name, origin: PREVIEW_ORIGIN })
  } else {
    frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock')
    frame.setAttribute('allow', 'fullscreen; autoplay; gamepad')
    frame.title = 'Your game'
  }
  let html
  try {
    html = bundle(project.files, gameAssets())
  } catch (e) {
    // Nothing of the game can run, so there is nothing to wait for.
    logs.push({ level: 'error', text: e.message })
    frame.setAttribute('sandbox', '')
    frame.srcdoc = '<!doctype html><body style="color:#ccc;font:14px sans-serif;padding:20px;background:#111">' + escapeHtml(e.message) + '</body>'
    $('game-wrap').appendChild(frame)
    fitDevice()
    renderErrors()
    return Promise.resolve(true)
  }
  loaded = new Promise((resolve) => {
    const t = later(() => resolve(false), 8000)
    pending.set('load', () => {
      cancel(t)
      resolve(true)
    })
  })
  if (hosted) {
    // The preview page on play.mirg.ai says when it is ready, then shows what it is sent.
    const f = frame
    const page = html.split('https://play.mirg.ai/_mirg/').join(PREVIEW_ORIGIN + '/_mirg/')
    const ready = (e) => {
      if (e.source !== f.contentWindow || e.origin !== PREVIEW_ORIGIN || !e.data || e.data.mirgPreview !== 'ready') return
      window.removeEventListener('message', ready)
      f.contentWindow.postMessage({ mirgPreview: 'load', html: page }, PREVIEW_ORIGIN)
    }
    window.addEventListener('message', ready)
    frame.src = PREVIEW_ORIGIN + '/_mirg/preview'
  } else frame.srcdoc = html
  $('game-wrap').appendChild(frame)
  fitDevice()
  renderErrors()
  renderCover()
  return loaded
}
/** Where the preview runs with apps on: Mirg's address for shared creations (a local test may set its own). */
const PREVIEW_ORIGIN = window.__MIRG_PREVIEW_ORIGIN || 'https://play.mirg.ai'
// The preview frame may show that address and the blob: page it turns into, nothing else (create.html).
if (window.MirgAppHost) window.MirgAppHost.onlyFrames([PREVIEW_ORIGIN, 'blob:'])

window.addEventListener('message', (e) => {
  if (!frame || e.source !== frame.contentWindow) return
  const m = e.data
  // The app toolkit's requests are answered by apphost.js.
  if (!m || !m.mirg || m.mirg === 'app') return
  if (m.type === 'log') {
    logs.push({ level: m.level, text: String(m.text).slice(0, 4000), n: ++logSeq })
    if (logs.length > 300) logs.splice(0, logs.length - 300)
    if (m.level === 'error') renderErrors()
    renderConsole()
  } else if (m.type === 'loaded') {
    const f = pending.get('load')
    pending.delete('load')
    if (f) f()
  } else if (m.id && pending.has(m.id)) {
    const f = pending.get(m.id)
    pending.delete(m.id)
    f(m)
  }
})

function renderErrors() {
  const n = logs.filter((l) => l.level === 'error').length
  $('errors').hidden = n === 0
  $('errors').textContent = (n === 1 ? '1 error' : n + ' errors') + ' · Fix'
  if (n) autoFixSoon()
}

// The console under the game, as in the app: what the game printed, its error count, and Clear.
// Folded away until opened; whether it is open is remembered in this browser.
let consoleOpen = store.get('mirg-web-console') === '1'
let consoleDrawn = false
function renderConsole() {
  if (consoleDrawn) return
  consoleDrawn = true
  requestAnimationFrame(() => {
    consoleDrawn = false
    const errors = logs.filter((l) => l.level === 'error').length
    const count = $('console-errors')
    count.hidden = errors === 0
    count.textContent = String(errors)
    $('console-toggle').setAttribute('aria-expanded', String(consoleOpen))
    $('console').classList.toggle('open', consoleOpen)
    $('console-clear').hidden = !consoleOpen || !logs.length
    const body = $('console-body')
    body.hidden = !consoleOpen
    if (!consoleOpen) return
    const stuck = body.scrollHeight - body.scrollTop - body.clientHeight < 30
    body.textContent = ''
    if (!logs.length) {
      const empty = document.createElement('div')
      empty.className = 'console-empty'
      empty.textContent = 'What the game prints and its errors appear here.'
      body.appendChild(empty)
    }
    for (const l of logs) {
      const row = document.createElement('div')
      row.className = 'log-line ' + l.level
      row.textContent = l.text
      body.appendChild(row)
    }
    if (stuck) body.scrollTop = body.scrollHeight
  })
}
$('console-toggle').onclick = () => {
  consoleOpen = !consoleOpen
  store.set('mirg-web-console', consoleOpen ? '1' : null)
  renderConsole()
  requestAnimationFrame(() => {
    $('console-body').scrollTop = $('console-body').scrollHeight
    fitDevice()
  })
}
$('console-clear').onclick = () => {
  logs = []
  renderErrors()
  renderConsole()
}

// While the agent works, the game is covered, as in the app: it keeps restarting and playtesting
// underneath, which looks broken to anyone watching. The cover shows the agent's latest look at it;
// "Watch anyway" lifts it until the next message.
let peek = false
function latestShot() {
  if (!project) return null
  const items = chat().items
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'user') return null
    if (items[i].kind === 'tool' && items[i].shot) return items[i].shot
  }
  return null
}
function renderCover() {
  const on = Boolean(running && frame && !peek)
  $('building-cover').hidden = !on
  if (!on) return
  const any = appsOn() || (project && project.kind === 'app')
  $('building-title').textContent = any ? 'The agent is building and testing it' : 'The agent is building and testing your game'
  $('building-note').textContent = any ? 'It will appear here, ready to try, when the agent is done.' : 'It will appear here, ready to play, when the agent is done.'
  const shot = latestShot()
  $('building-shot').hidden = !shot
  if (shot && $('building-shot').getAttribute('src') !== shot) $('building-shot').src = shot
}
$('watch-anyway').onclick = () => {
  peek = true
  renderCover()
}

/**
 * The game has to be on screen for the agent to look at it or play it: a hidden frame does not draw.
 * The Game tab is brought up (as run_game does), and on a phone-sized screen showing the chat the
 * game is laid out invisibly behind it while the agent works (see .panes.agent-on in create.css).
 */
async function showGameForAgent() {
  if ($('game-wrap').hidden) showTab('game')
  // One frame for the Game tab to lay out. A browser draws no frames in a tab that is in the
  // background, so never wait on that alone: a build must not stall while the person looks elsewhere.
  await new Promise((r) => {
    requestAnimationFrame(() => r())
    setTimeout(r, 100)
  })
}
/** What the AI is told instead of a picture or a play-through while the Mirg tab is in the background. */
/**
 * game_perf: measures how smoothly the game plays on this computer and counts what usually makes a browser game slow,
 * on phones above all (3D and canvas 2D costs, and the pixel ratio the game picks on a 3x phone screen).
 * Runs inside the game page as `(PERF_PROBE)(seconds)`. Identical to PERF_PROBE in src/main/game/perfProbe.ts (the desktop app);
 * e2e/perfprobe.spec.ts keeps the two the same.
 */
const PERF_PROBE = `async function (secs) {
  var C = { draws: 0, uploads: 0, compiles: 0, draws2d: 0, blurred: 0, gradients: 0, readbacks: 0 }, undo = [], protos = [];
  if (typeof WebGL2RenderingContext !== 'undefined') protos.push(WebGL2RenderingContext.prototype);
  if (typeof WebGLRenderingContext !== 'undefined') protos.push(WebGLRenderingContext.prototype);
  function hook(p, name, key, also) {
    var f = p[name]; if (typeof f !== 'function') return;
    p[name] = function () { C[key]++; if (also) also(this); return f.apply(this, arguments); };
    undo.push(function () { p[name] = f; });
  }
  protos.forEach(function (p) {
    ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'drawRangeElements'].forEach(function (n) { hook(p, n, 'draws'); });
    ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D'].forEach(function (n) { hook(p, n, 'uploads'); });
    hook(p, 'linkProgram', 'compiles');
  });
  // canvas 2D: draws, and what is slow on phones (blurred draws, gradients made every frame, pixel read-backs)
  var c2 = typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype : null;
  function blurred(ctx) { if ((ctx.shadowBlur > 0 && ctx.shadowColor !== 'rgba(0, 0, 0, 0)') || (ctx.filter && ctx.filter !== 'none')) C.blurred++; }
  if (c2) {
    ['fillRect', 'strokeRect', 'fill', 'stroke', 'drawImage', 'fillText', 'strokeText'].forEach(function (n) { hook(c2, n, 'draws2d', blurred); });
    ['createLinearGradient', 'createRadialGradient', 'createConicGradient', 'createPattern'].forEach(function (n) { hook(c2, n, 'gradients'); });
    hook(c2, 'getImageData', 'readbacks');
  }
  // three.js, if the game uses it: find the renderer and scene (window.__game first, then other globals)
  var renderer = null, scene = null, seen = 0;
  function look(o) {
    if (!o || typeof o !== 'object') return;
    if (!renderer && o.info && o.info.render && typeof o.getContext === 'function') renderer = o;
    if (!scene && o.isScene) scene = o;
  }
  try {
    var g = window.__game; look(g);
    if (g && typeof g === 'object') for (var k in g) { look(g[k]); if (++seen > 300) break; }
    if (!renderer || !scene) for (var k2 in window) { try { look(window[k2]); } catch (e) {} }
  } catch (e) {}
  function frames(ms) {
    return new Promise(function (done) {
      var ts = [], last = performance.now(), end = last + ms;
      function f() { var n = performance.now(); ts.push(n - last); last = n; if (n < end) requestAnimationFrame(f); else done(ts); }
      requestAnimationFrame(f);
    });
  }
  function fps(ts) { return Math.round(1000 * ts.length / Math.max(1, ts.reduce(function (a, b) { return a + b; }, 0))); }
  var tris = 0, autoReset = null;
  if (renderer) { autoReset = renderer.info.autoReset; renderer.info.autoReset = false; renderer.info.reset(); }
  var times = await frames(secs * 1000);
  if (renderer) { tris = renderer.info.render.triangles; renderer.info.autoReset = autoReset; renderer.info.reset(); }
  undo.forEach(function (u) { u(); });
  var n = Math.max(1, times.length), sorted = times.slice().sort(function (a, b) { return a - b; });
  var out = {
    seconds: secs, fps: fps(times),
    slowFrameMs: Math.round(sorted[Math.floor(n * 0.95)] || 0), worstFrameMs: Math.round(sorted[n - 1] || 0),
    framesOver50ms: times.filter(function (t) { return t > 50; }).length,
    drawCallsPerFrame: Math.round(C.draws / n), textureUploadsPerFrame: Math.round(C.uploads / n), shadersBuiltWhilePlaying: C.compiles,
    canvasDrawsPerFrame: Math.round(C.draws2d / n), blurredDrawsPerFrame: Math.round(C.blurred / n), gradientsPerFrame: Math.round(C.gradients / n), readBacksPerFrame: Math.round(C.readbacks / n)
  };
  if (renderer) {
    var attrs = null; try { attrs = renderer.getContext().getContextAttributes(); } catch (e) {}
    out.threejs = {
      trianglesPerFrame: Math.round(tris / n), shaderPrograms: renderer.info.programs ? renderer.info.programs.length : undefined,
      pixelRatio: typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : undefined, antialias: attrs ? !!attrs.antialias : undefined,
      softShadows: !!(renderer.shadowMap && renderer.shadowMap.enabled && renderer.shadowMap.type >= 2)
    };
    if (scene) {
      var lights = 0, shadowLights = 0, skinned = 0, meshes = 0, transmission = 0, hidden = 0;
      scene.traverse(function (o) {
        if (o.isLight && !o.isAmbientLight && !o.isHemisphereLight) { lights++; if (o.castShadow) shadowLights++; }
        if (o.isMesh) { meshes++; if (o.isSkinnedMesh) skinned++; if (!o.visible) hidden++;
          [].concat(o.material || []).forEach(function (m) { if (m && m.transmission > 0) transmission++; }); }
      });
      out.threejs.lights = lights; out.threejs.shadowLights = shadowLights; out.threejs.meshes = meshes; out.threejs.animatedMeshes = skinned;
      out.threejs.hiddenMeshesStillInScene = hidden; out.threejs.transmissionMaterials = transmission;
    }
  }
  // The biggest canvas and the pixel ratio it is drawn at; then, as on a phone with a 3x screen, the ratio the game picks there.
  function big() {
    var best = null, area = 0;
    [].forEach.call(document.querySelectorAll('canvas'), function (c) { var b = c.getBoundingClientRect(); if (b.width * b.height > area) { area = b.width * b.height; best = c; } });
    return best;
  }
  function ratio(c) { var b = c && c.getBoundingClientRect(); return b && b.width ? Math.round(100 * c.width / b.width) / 100 : 0; }
  var cv = big();
  if (cv) {
    out.canvas = { pixelRatio: ratio(cv), screenPixelRatio: Math.round(100 * window.devicePixelRatio) / 100 };
    var own = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    try {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: function () { return 3; } });
      window.dispatchEvent(new Event('resize'));
      await new Promise(function (r) { setTimeout(r, 300); });
      var phone = ratio(big());
      if (phone > out.canvas.pixelRatio + 0.05) {
        out.canvas.pixelRatioOn3xPhone = phone;
        if (phone > 2.05) out.canvas.fpsHereAtThatSize = fps(await frames(1000));
      }
    } catch (e) {}
    try { if (own) Object.defineProperty(window, 'devicePixelRatio', own); else delete window.devicePixelRatio; } catch (e) {}
    window.dispatchEvent(new Event('resize'));
  }
  var frosted = 0;
  try {
    [].slice.call(document.querySelectorAll('body *'), 0, 3000).forEach(function (el) {
      var s = getComputedStyle(el), f = s.backdropFilter || s.webkitBackdropFilter;
      if (f && f !== 'none' && el.getClientRects().length) frosted++;
    });
  } catch (e) {}
  var tips = [], t = out.threejs || {}, cn = out.canvas || {};
  if (out.shadersBuiltWhilePlaying > 0) tips.push(out.shadersBuiltWhilePlaying + ' shaders were built while playing, and each one freezes the game: never switch a light\\'s visible or castShadow during play (set its intensity to 0), and call renderer.compile(scene, camera) once after loading with everything that will appear.');
  if (out.drawCallsPerFrame > 400) tips.push(out.drawCallsPerFrame + ' draw calls a frame (aim for under 300): instance or merge repeated meshes, and take far-away or hidden groups out of the scene.');
  if (t.lights > 8) tips.push(t.lights + ' real lights (aim for 8 or fewer): fake the rest with glowing materials and sprites.');
  if (out.textureUploadsPerFrame > 20) tips.push(out.textureUploadsPerFrame + ' texture uploads a frame: share one skeleton per animated character, animate far characters less often, and update canvas textures only when they change.');
  if (t.trianglesPerFrame > 2000000) tips.push(Math.round(t.trianglesPerFrame / 1000) + 'K triangles a frame (aim for under 1.5M): use simpler models far away and fewer detailed characters.');
  if (t.transmissionMaterials > 0) tips.push('A transmission material redraws the whole scene every frame: use a plain transparent material instead.');
  if (t.animatedMeshes > 120) tips.push(t.animatedMeshes + ' animated meshes: keep animated characters to a few dozen.');
  if (t.hiddenMeshesStillInScene > 300) tips.push(t.hiddenMeshesStillInScene + ' hidden meshes are still in the scene and still cost work every frame: remove groups you are not showing.');
  if (Math.max(cn.pixelRatio || 0, cn.pixelRatioOn3xPhone || 0) > 2.05) tips.push('On a phone with a 3x screen the canvas is drawn at ' + Math.max(cn.pixelRatio || 0, cn.pixelRatioOn3xPhone || 0) + 'x' + (cn.fpsHereAtThatSize ? ' (' + cn.fpsHereAtThatSize + ' fps here at that size)' : '') + ': size it at Math.min(devicePixelRatio, 2), or 1.5 on touch devices for 3D with shadows.');
  if (t.antialias && t.pixelRatio >= 2) tips.push('antialias is on at pixel ratio ' + t.pixelRatio + ': turn it on only when the ratio is under 2.');
  if (t.softShadows) tips.push('Soft shadows (PCFSoftShadowMap or VSM) are slow on phones: there use PCFShadowMap with a 1024 shadow map.');
  if (t.shadowLights > 1) tips.push(t.shadowLights + ' lights cast shadows: keep it to one on phones.');
  if (out.blurredDrawsPerFrame > 0) tips.push(out.blurredDrawsPerFrame + ' canvas draws a frame use shadowBlur or a blur filter, which is slow on phones: draw each glow once to an offscreen canvas and drawImage it.');
  if (out.gradientsPerFrame > 0) tips.push(out.gradientsPerFrame + ' gradients or patterns made every frame: make each once and reuse it, or draw it once to an offscreen canvas.');
  if (out.readBacksPerFrame > 0) tips.push('getImageData runs every frame and stalls drawing: keep that data in your own arrays.');
  if (out.canvasDrawsPerFrame > 2000) tips.push(out.canvasDrawsPerFrame + ' canvas draws a frame: draw the background and other still parts once to an offscreen canvas.');
  if (frosted) tips.push(frosted + ' visible elements use backdrop-filter, which blurs the game under them again every frame and is slow on phones: use a plain see-through colour instead.');
  if (out.worstFrameMs > 150) tips.push('The worst frame took ' + out.worstFrameMs + ' ms, a visible freeze.');
  out.verdict = out.fps < 40 || out.worstFrameMs > 200 || out.shadersBuiltWhilePlaying > 0 ? 'slow' : tips.length ? 'smooth here, but over budget for phones and slower computers' : 'smooth';
  out.tips = tips;
  return out;
}`

/** One short paragraph for the agent from the probe's result (same as describePerf in src/main/game/perfProbe.ts). */
function describePerf(r) {
  const t = r.threejs || {}
  const parts = [
    `${r.fps} fps over ${r.seconds}s on this computer (95% of frames under ${r.slowFrameMs} ms, worst ${r.worstFrameMs} ms, ${r.framesOver50ms} frames over 50 ms)`,
    `${r.drawCallsPerFrame} draw calls and ${r.textureUploadsPerFrame} texture uploads a frame, ${r.shadersBuiltWhilePlaying} shaders built while playing`
  ]
  if (r.threejs) parts.push(`three.js: ${Math.round((t.trianglesPerFrame || 0) / 1000)}K triangles a frame, ${t.lights ?? '?'} lights, ${t.meshes ?? '?'} meshes (${t.animatedMeshes ?? 0} animated)`)
  if (Number(r.canvasDrawsPerFrame) > 0) parts.push(`canvas 2D: ${r.canvasDrawsPerFrame} draws a frame (${r.blurredDrawsPerFrame} blurred), ${r.gradientsPerFrame} gradients made a frame`)
  const c = r.canvas || {}
  if (r.canvas) parts.push(`canvas drawn at ${c.pixelRatio}x on this ${c.screenPixelRatio}x screen` + (c.pixelRatioOn3xPhone ? `, ${c.pixelRatioOn3xPhone}x on a 3x phone screen` : ''))
  const tips = r.tips || []
  return (
    `Speed: ${r.verdict}. ` + parts.join('; ') + '.' +
    (tips.length ? '\nFix:\n- ' + tips.join('\n- ') : '') +
    "\nThis measures this person's computer; many players are on phones and slower school laptops, so keep to the budgets even when the frame rate here is fine. Measure while actually playing (start the game first), not on a title screen."
  )
}

const HIDDEN_PLAY =
  'The Mirg tab is in the background right now, so the browser has paused the game: it cannot be looked at or played until the person comes back to the tab. Do not keep trying. Check what you need by reading state with game_eval and the console with game_logs, finish the change, and tell the person what to try when they are back.'
/** Said to the AI when the Mirg tab is in the background: the browser pauses the game there. */
function backgroundNote() {
  return document.hidden ? ' The Mirg tab is in the background right now, so the browser has paused the game: this shows it as it was, and moving or timing-based play will not advance until the person comes back. Check what you can by reading state with game_eval.' : ''
}

/** New console warnings and errors since the agent was last told, for the end of a tool's answer. */
function recentErrors() {
  const fresh = logs.filter((l) => l.n > logCursor && l.level !== 'log')
  logCursor = logSeq
  return fresh.length ? '\n\nNew console warnings/errors:\n' + clip(fresh.slice(-30).map((l) => '[' + l.level + '] ' + l.text).join('\n'), 6000) : '\n\nNo new console errors.'
}

/** Where the last screenshot's pixels are in the game page, so input can use the screenshot's coordinates. */
let shotMap = null
async function gameShot() {
  if (!frame) throw new Error('The game is not running. Call run_game first.')
  await showGameForAgent()
  const reply = await ask({ type: 'snapshot', max: 1024 }, 8000)
  if (!reply.ok) throw new Error(reply.value)
  const url = reply.value
  if (!url) throw new Error('Could not take a picture of the game: the page is empty or still loading. Check game_logs, or run_game again.')
  shotMap = reply.map || null
  return { url, data: url.split(',')[1], width: (reply.map && reply.map.w) || reply.W, height: (reply.map && reply.map.h) || reply.H }
}

// Errors while you play: when the game shows console errors and Mirg is not working on it, Mirg is
// asked to fix them, once for each different error, and at most 3 times a visit, so a stubborn error
// never keeps spending the plan. Pressing the "N errors · Fix" label asks straight away, every time.
// Not while there is a message being typed: that would send ahead of it; the label still works.
// Not in a fresh remix nobody has asked for anything in yet: its errors came with the copy, and
// nothing is spent until the maker sends a message.
const autoFixed = new Set()
let autoFixes = 0
let autoFixTimer = null
function errorKey(text) {
  return String(text).replace(/\d+/g, '#').slice(0, 200)
}
const freshRemix = (p) => Boolean(p.remix) && !p.chats.some((c) => c.items.some((i) => i.kind === 'user'))
function autoFixSoon() {
  clearTimeout(autoFixTimer)
  // A moment for errors that come together to be sent together.
  autoFixTimer = setTimeout(() => {
    // An open question card waits for the user: a message sent on its own would answer it for them.
    if (running || !project || autoFixes >= 3 || $('input').value.trim() || freshRemix(project) || cardOpen()) return
    const fresh = logs.filter((l) => l.level === 'error' && !autoFixed.has(errorKey(l.text)))
    if (!fresh.length) return
    autoFixes++
    fixErrors(true)
  }, 3000)
}
function fixErrors(auto) {
  const errors = logs.filter((l) => l.level === 'error')
  if (!errors.length || !project) return
  errors.forEach((l) => autoFixed.add(errorKey(l.text)))
  const unique = [...new Set(errors.map((l) => l.text))].slice(0, 8)
  const text =
    (auto ? 'While the game was running it showed ' : 'The game showed ') +
    (unique.length === 1 ? 'this error' : 'these errors') +
    ' in the console:\n\n' +
    unique.map((t) => '- ' + t.slice(0, 1500)).join('\n') +
    '\n\nFind the cause and fix it, then run the game to check it is gone.'
  if (running) {
    queue.push({ text, files: [] })
    renderQueue()
    return
  }
  agent(text)
}

function ask(message, timeout) {
  if (!frame) return Promise.resolve({ ok: false, value: 'The game is not running. Call run_game first.' })
  const id = newId()
  return new Promise((resolve) => {
    const t = later(() => {
      pending.delete(id)
      resolve({ ok: false, value: 'The game did not answer within ' + timeout / 1000 + ' seconds (it may be frozen in a loop).' })
    }, timeout)
    pending.set(id, (m) => {
      cancel(t)
      resolve(m)
    })
    frame.contentWindow.postMessage(Object.assign({ id }, message), '*')
  })
}

function logText(entries, max) {
  if (!entries.length) return 'Console: (nothing)'
  const errors = entries.filter((l) => l.level === 'error')
  const shown = entries.slice(-max)
  return (errors.length ? errors.length + ' error(s).\n' : 'No errors.\n') + 'Console:\n' + shown.map((l) => '[' + l.level + '] ' + l.text).join('\n')
}

// ---------------------------------------------------------------------------------------------
// The Mirg Library: CC0 HDRIs, PBR textures, 3D models and sounds that Mirg hosts. Using them costs
// the user no tokens. library_add saves an item's files in the project under lib/<id>/, like the
// pictures make_picture makes, so they work in the preview, once shared and in the .zip, and lists
// the item in LICENSES.txt. The desktop app does the same, with the same names and file format.

const LIBRARY_URL = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co/storage/v1/object/public/library/v1/catalog.json'
const LIBRARY_PER_MESSAGE = 40
const LIBRARY_RESULTS = 15
const LIBRARY_KINDS = ['hdri', 'texture', 'model', 'sound']
let libraryThisMessage = 0
/** The catalog, fetched once a visit (a promise), or null until asked for or after it failed. */
let libraryCatalog = null

/** A test may point at its own catalog. */
const libraryUrl = () => window.__MIRG_LIBRARY_URL || LIBRARY_URL

function loadLibrary() {
  if (!libraryCatalog) {
    const from = libraryUrl()
    libraryCatalog = (async () => {
      const unreachable = 'The Mirg Library could not be reached right now. Make what you need with make_picture, make_3d_model or make_sound, or in code, instead, and try the library again later.'
      const r = await fetch(from).catch(() => null)
      if (!r || !r.ok) throw new Error(unreachable)
      const c = await r.json().catch(() => null)
      if (!c || !Array.isArray(c.items)) throw new Error(unreachable)
      const base = new URL(c.base || './', from).href
      const items = c.items.filter((i) => i && typeof i.id === 'string' && LIBRARY_KINDS.includes(i.kind) && i.files && typeof i.files === 'object')
      return { base: base.endsWith('/') ? base : base + '/', items }
    })()
    // A failure is not kept: the next call tries again.
    libraryCatalog.catch(() => (libraryCatalog = null))
  }
  return libraryCatalog
}

const libWords = (s) =>
  String(s || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** Library items for a search: every word of the query scored over the name, tags, id and description. */
function librarySearch(items, query, kind) {
  const words = libWords(query)
  const phrase = words.join(' ')
  const scored = []
  for (const item of items) {
    if (kind && item.kind !== kind) continue
    const name = libWords(item.name)
    const tags = (Array.isArray(item.tags) ? item.tags : []).flatMap(libWords)
    const id = libWords(item.id)
    const about = libWords(item.description)
    let score = 0
    let missing = 0
    for (const w of words) {
      // "rocks" finds "rock" and "rocky" finds "rocky".
      const stem = w.length > 3 ? w.replace(/(es|s)$/, '') : w
      const has = (list) => list.some((x) => x === w || x === stem)
      const starts = (list) => list.some((x) => x.startsWith(stem))
      let s = 0
      if (has(name)) s += 5
      else if (starts(name)) s += 3
      if (has(tags)) s += 4
      else if (starts(tags)) s += 2
      if (has(id)) s += 2
      if (has(about)) s += 1
      else if (starts(about)) s += 0.5
      if (!s) missing++
      score += s
    }
    if (words.length && !score) continue
    if (words.length > 1 && libWords(item.name).join(' ').includes(phrase)) score += 5
    // Items matching every word come before ones matching some.
    score -= missing * 3
    scored.push({ item, score })
  }
  scored.sort((a, b) => b.score - a.score || String(a.item.name).localeCompare(String(b.item.name)))
  return scored.slice(0, LIBRARY_RESULTS).map((s) => s.item)
}

/** One search result, for the model: everything it needs to choose and add an item. */
function libraryLine(item) {
  const roles = Object.keys(item.files).filter((r) => r !== 'preview')
  const meta = item.meta && Object.keys(item.meta).length ? ' Meta: ' + JSON.stringify(item.meta) + '.' : ''
  const has2k = roles.some((r) => /_2k$/.test(r))
  return (
    '- ' + item.id + ' (' + item.kind + '): ' + (item.name || item.id) + '. ' +
    (item.description ? String(item.description).slice(0, 240) + ' ' : '') +
    (item.bytes ? 'About ' + kb(Number(item.bytes)) + '. ' : '') +
    'Files: ' + roles.join(', ') + '.' + (has2k ? ' Has 2k.' : '') + meta
  )
}

/** Which files of an item to add, as [role, relative path]: what was asked for, or what a game needs, at the size asked for. */
function libraryPicks(item, size, roles) {
  const files = item.files
  const want = Array.isArray(roles) && roles.length ? roles.map(String) : { texture: ['color', 'normal', 'roughness', 'ao', 'metalness'], hdri: ['hdr'], model: ['glb'], sound: ['audio'] }[item.kind]
  const asked = Array.isArray(roles) && roles.length > 0
  const picks = []
  for (const r of want) {
    const order = /_(1k|2k)$/.test(r) ? [r] : size === '2k' ? [r + '_2k', r, r + '_1k'] : [r, r + '_1k', r + '_2k']
    const key = order.find((k) => typeof files[k] === 'string')
    if (!key) {
      if (asked) throw new Error(item.id + ' has no "' + r + '" file. It has: ' + Object.keys(files).join(', ') + '.')
      continue
    }
    if (!picks.some((p) => p[0] === key)) picks.push([key, files[key]])
  }
  if (!picks.length) throw new Error(item.id + ' has none of those files. It has: ' + Object.keys(files).join(', ') + '.')
  return picks
}

const LIB_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', ktx2: 'image/ktx2', hdr: 'image/vnd.radiance', exr: 'image/x-exr', glb: 'model/gltf-binary', gltf: 'model/gltf+json', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', webm: 'audio/webm' }

/** A short Three.js (or audio) example for what was just added, with its real paths. */
function librarySnippet(item, saved) {
  const at = (role) => {
    const s = saved.find((x) => x.role === role || x.role === role + '_1k' || x.role === role + '_2k')
    return s && s.path
  }
  const q = (p) => JSON.stringify(p)
  const m = item.meta || {}
  if (item.kind === 'texture') {
    const maps = [
      ['map', 'color', true],
      ['normalMap', 'normal'],
      ['roughnessMap', 'roughness'],
      ['aoMap', 'ao'],
      ['metalnessMap', 'metalness'],
      ['displacementMap', 'displacement']
    ].filter(([, role]) => at(role))
    return [
      "import * as THREE from 'three'",
      'const loader = new THREE.TextureLoader()',
      'const tex = (path, color) => {',
      '  const t = loader.load(path)',
      '  t.wrapS = t.wrapT = THREE.RepeatWrapping',
      '  t.repeat.set(4, 4) // how many times it tiles across the surface',
      '  if (color) t.colorSpace = THREE.SRGBColorSpace // only the color map',
      '  return t',
      '}',
      'const material = new THREE.MeshStandardMaterial({',
      ...maps.map(([key, role, color]) => '  ' + key + ': tex(' + q(at(role)) + (color ? ', true' : '') + '),'),
      ...(at('metalness') ? ['  metalness: 1,'] : []),
      ...(at('displacement') ? ['  displacementScale: 0.05, // needs a finely divided geometry'] : []),
      '})'
    ].join('\n')
  }
  if (item.kind === 'hdri') {
    return [
      "import * as THREE from 'three'",
      "import { RGBELoader } from 'three/addons/loaders/RGBELoader.js' // newer three.js: HDRLoader from 'three/addons/loaders/HDRLoader.js', used the same way",
      'renderer.toneMapping = THREE.ACESFilmicToneMapping',
      'const pmrem = new THREE.PMREMGenerator(renderer)',
      'new RGBELoader().load(' + q(at('hdr')) + ', (hdr) => {',
      '  hdr.mapping = THREE.EquirectangularReflectionMapping',
      '  scene.environment = pmrem.fromEquirectangular(hdr).texture // lights every MeshStandardMaterial',
      '  scene.background = hdr // or keep your own sky or color',
      '})'
    ].join('\n')
  }
  if (item.kind === 'model') {
    const anims = Array.isArray(m.animations) && m.animations.length
    return [
      "import * as THREE from 'three'",
      "import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'",
      'new GLTFLoader().load(' + q(at('glb')) + ', (gltf) => {',
      '  const model = gltf.scene',
      '  model.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true })',
      m.scale_m ? '  // It is about ' + m.scale_m + ' m in its own units: scale it to fit the game.' : '  // Scale it to fit the game: new THREE.Box3().setFromObject(model) gives its size.',
      '  scene.add(model)',
      ...(anims
        ? [
            '  const mixer = new THREE.AnimationMixer(model) // call mixer.update(delta) every frame',
            '  mixer.clipAction(THREE.AnimationClip.findByName(gltf.animations, ' + q(String(m.animations[0])) + ') || gltf.animations[0]).play()'
          ]
        : []),
      '})'
    ].join('\n')
  }
  return [
    'const sound = new Audio(' + q(at('audio')) + ')',
    ...(m.loop ? ['sound.loop = true'] : []),
    'sound.volume = 0.6',
    '// after the first click, tap or key: sound.currentTime = 0; sound.play()',
    '// or with the Web Audio API: ctx.decodeAudioData(await (await fetch(' + q(at('audio')) + ')).arrayBuffer())'
  ].join('\n')
}

// LICENSES.txt: the Mirg Library items in the project, and in a download the code libraries its page
// loads from a CDN. The desktop app writes the same shape; anything else in the file is kept after it.
const LICENSES_FILE = 'LICENSES.txt'
const LICENSES_HEAD = 'Mirg Library assets in this project (all CC0-1.0: free to use, change and sell, no credit required)'
const LICENSES_CODE_HEAD = 'Code libraries (loaded from a CDN):'
const CODE_LICENSES = {
  three: 'MIT License',
  'three-stdlib': 'MIT License',
  'three-mesh-bvh': 'MIT License',
  postprocessing: 'zlib License',
  '@dimforge/rapier3d-compat': 'Apache License 2.0',
  '@dimforge/rapier3d': 'Apache License 2.0',
  '@dimforge/rapier2d-compat': 'Apache License 2.0',
  'cannon-es': 'MIT License',
  phaser: 'MIT License',
  'pixi.js': 'MIT License',
  'matter-js': 'MIT License',
  howler: 'MIT License',
  tone: 'MIT License',
  'lil-gui': 'MIT License',
  'simplex-noise': 'MIT License',
  '@tweenjs/tween.js': 'MIT License',
  'chart.js': 'MIT License',
  kaplay: 'MIT License'
}

function licenseLine(item) {
  const where = [item.source || 'unknown source', item.author || 'unknown author', item.source_url].filter(Boolean).join(', ')
  return '- ' + (item.name || item.id) + ' (' + item.id + ') — ' + where
}

/** The parts of a LICENSES.txt: the library lines Mirg wrote, and anything else in it, kept as it is. */
function parseLicenses(text) {
  const assetLines = []
  const rest = []
  let mode = null
  for (const line of String(text || '').split('\n')) {
    if (line === LICENSES_HEAD) mode = 'assets'
    else if (line === LICENSES_CODE_HEAD) mode = 'code'
    else if (mode && line.startsWith('- ')) {
      if (mode === 'assets') assetLines.push(line)
    } else if (mode && !line.trim()) continue
    else {
      mode = null
      rest.push(line)
    }
  }
  while (rest.length && !rest[rest.length - 1].trim()) rest.pop()
  while (rest.length && !rest[0].trim()) rest.shift()
  return { assetLines, rest: rest.join('\n') }
}

/** The npm packages a page loads from a CDN (its import map, and script tags), in the order it names them. */
function cdnPackages(html) {
  const urls = []
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html')
  for (const s of doc.querySelectorAll('script[type="importmap"]')) {
    try {
      const map = JSON.parse(s.textContent)
      for (const v of Object.values((map && map.imports) || {})) urls.push(String(v))
    } catch (e) {}
  }
  for (const s of doc.querySelectorAll('script[src]')) urls.push(s.getAttribute('src'))
  const out = []
  for (const u of urls) {
    const m =
      /^https?:\/\/(?:cdn\.jsdelivr\.net\/npm\/|unpkg\.com\/|esm\.sh\/(?:v\d+\/)?|cdn\.skypack\.dev\/|ga\.jspm\.io\/npm:)((?:@[\w.-]+\/)?[\w.-]+)/i.exec(u) ||
      /^https?:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/([\w.-]+)\//i.exec(u)
    if (!m) continue
    let name = m[1].toLowerCase()
    if (/cdnjs/i.test(u)) name = { 'three.js': 'three', 'howler': 'howler' }[name] || name
    if (!out.includes(name)) out.push(name)
  }
  return out
}

/** LICENSES.txt as it should be, from what it says now, any items just added and the page's code libraries. */
function licensesText(current, added, html) {
  const { assetLines, rest } = parseLicenses(current)
  for (const item of added || []) {
    if (!assetLines.some((l) => l.includes(' (' + item.id + ') — '))) assetLines.push(licenseLine(item))
  }
  const code = cdnPackages(html).map((n) => '- ' + n + ' — ' + (CODE_LICENSES[n] || 'see its license on npmjs.com'))
  const out = []
  if (assetLines.length) out.push(LICENSES_HEAD, '', ...assetLines)
  if (code.length) out.push(...(out.length ? [''] : []), LICENSES_CODE_HEAD, ...code)
  if (rest) out.push(...(out.length ? [''] : []), rest)
  return out.length ? out.join('\n') + '\n' : ''
}

/** The project's files for a download: LICENSES.txt brought up to date with the code libraries the page loads. */
function withLicenses(files) {
  const text = licensesText(files[LICENSES_FILE], [], files['index.html'])
  return text ? Object.assign({}, files, { [LICENSES_FILE]: text }) : files
}

/** Adds one library item's files to the project. Returns the paths saved and how to use them. */
async function libraryAdd(input, progress) {
  const id = String(input.id || '').trim()
  if (!id) throw new Error('Give the id of a library item, from library_search.')
  const lib = await loadLibrary()
  const item = lib.items.find((i) => i.id === id)
  if (!item) throw new Error('There is no "' + id + '" in the Mirg Library. Find ids with library_search.')
  if (libraryThisMessage >= LIBRARY_PER_MESSAGE) throw new Error('This message already added ' + LIBRARY_PER_MESSAGE + ' library items, the most one message can add. Use what you have, and tell the user you can add more in their next message.')
  const size = input.size === '2k' ? '2k' : '1k'
  const picks = libraryPicks(item, size, input.roles)
  const dir = checkPath('lib/' + id)
  const files = project.files
  const all = assets()
  const plan = picks.map(([role, rel]) => {
    const name = String(rel).split('/').pop()
    if (/^[a-z][a-z0-9+.-]*:|^\/|(^|\/)\.\.(\/|$)/i.test(String(rel)) || !name) throw new Error(item.id + ' has a file the library cannot give: ' + rel)
    const path = checkPath(dir + '/' + name)
    if (files[path] !== undefined) throw new Error(path + ' is a text file. Delete it first.')
    return { role, rel: String(rel), path }
  })
  libraryThisMessage++
  const added = []
  const saved = []
  try {
    for (const f of plan) {
      if (progress) progress('Adding ' + (item.name || item.id) + ' from the Mirg Library')
      if (!all[f.path]) {
        const r = await fetch(lib.base + f.rel.split('/').map(encodeURIComponent).join('/'), { signal: running ? running.signal : undefined }).catch((e) => {
          if (e && e.name === 'AbortError') throw e
          return null
        })
        if (!r || !r.ok) throw new Error('Could not download ' + f.rel + ' from the Mirg Library. Try again, or use something else.')
        const bytes = new Uint8Array(await r.arrayBuffer())
        const ext = (f.path.split('.').pop() || '').toLowerCase()
        const type = LIB_TYPES[ext] || (r.headers.get('content-type') || 'application/octet-stream').split(';')[0]
        const extra = { library: item.id }
        if (item.kind === 'sound' && item.meta && Number(item.meta.seconds) > 0) extra.seconds = Number(item.meta.seconds)
        putAsset(f.path, type, base64Of(bytes), extra)
        added.push(f.path)
      }
      saved.push(f)
    }
  } catch (e) {
    // All of it or none of it.
    for (const p of added) delete all[p]
    if (added.length) fileChanged(added[0])
    throw e
  }
  const before = files[LICENSES_FILE]
  const text = licensesText(before, [item], files['index.html'])
  if (text !== before) {
    files[LICENSES_FILE] = text
    fileChanged(LICENSES_FILE)
  }
  const m = item.meta || {}
  const notes = [
    m.tileable ? 'It tiles seamlessly.' : '',
    Array.isArray(m.animations) && m.animations.length ? 'Animations: ' + m.animations.join(', ') + '.' : '',
    m.scale_m ? 'About ' + m.scale_m + ' m in size.' : '',
    m.seconds ? m.seconds + ' seconds' + (m.loop ? ', loops seamlessly' : '') + '.' : m.loop ? 'It loops seamlessly.' : ''
  ].filter(Boolean)
  const needsAddons = item.kind === 'hdri' || item.kind === 'model'
  const textOut =
    'Added ' + (item.name || item.id) + ' from the Mirg Library (free, no tokens used; CC0, listed in LICENSES.txt):\n' +
    saved.map((f) => '- ' + f.path + ' (' + f.role + ')').join('\n') +
    '\n' + (notes.length ? notes.join(' ') + '\n' : '') +
    'Use the files by these plain relative paths. ' +
    (needsAddons ? 'The import map needs "three" and "three/addons/" (the same three.js version, e.g. "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"). ' : '') +
    'For example:\n\n' + librarySnippet(item, saved)
  const color = saved.find((f) => /^color/.test(f.role))
  const audio = saved.find((f) => f.role === 'audio')
  return {
    text: textOut,
    title: 'Added ' + (item.name || item.id) + ' from the Mirg Library · ' + saved.length + (saved.length === 1 ? ' file' : ' files'),
    detail: saved.map((f) => f.path).join('\n') + '\n\n' + licenseLine(item).slice(2) + ' (CC0-1.0)',
    asset: (color && all[color.path] && color.path) || (audio && audio.path) || undefined,
    thumb: !color && typeof item.files.preview === 'string' ? lib.base + item.files.preview : undefined,
    changed: true
  }
}

// ---------------------------------------------------------------------------------------------
// The agent's tools.

const TOOLS = [
  { name: 'list_files', description: 'List the files in the project with their sizes.', input_schema: { type: 'object', properties: {} } },
  {
    name: 'read_file',
    description: 'Read a text file from the project. For a long file, read only the lines you need (find them with search first).',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the project, e.g. "js/main.js".' },
        start_line: { type: 'integer', minimum: 1, description: 'First line to read (1-based).' },
        end_line: { type: 'integer', minimum: 1, description: 'Last line to read (inclusive).' }
      },
      required: ['path']
    }
  },
  {
    name: 'search',
    description: 'Search the text files of the project with a regular expression. Returns matching lines as path:line: text. Use it to find where something is before reading or editing, instead of reading whole files.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'JavaScript regular expression, e.g. "function spawnCar|class Car".' },
        path: { type: 'string', description: 'Only search this file or folder, e.g. "js/" (optional).' },
        case_sensitive: { type: 'boolean' }
      },
      required: ['pattern']
    }
  },
  {
    name: 'write_file',
    description: 'Create a file or replace its whole content. Use for new files and full rewrites; prefer edit_file for small changes. For a file longer than about 300 lines, write the first part here and add the rest with append_file.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] }
  },
  {
    name: 'append_file',
    description: 'Add text to the end of a file, creating it if needed. Use it to write a long file in parts of up to about 300 lines each, one part per reply.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] }
  },
  {
    name: 'edit_file',
    description: 'Replace text in a file. old_string must appear exactly once unless replace_all is true. Include enough surrounding lines to make it unique.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } },
      required: ['path', 'old_string', 'new_string']
    }
  },
  { name: 'delete_file', description: 'Delete a file from the project.', input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  {
    name: 'make_picture',
    description:
      'Create a picture with an AI image model and save it in the project: sprites, characters, items, tiles, textures, backgrounds, icons, a title screen. ' +
      'Each picture uses about 3K of the user\'s tokens and one message can make at most 4, so make what the game needs, not variations. ' +
      'Write a specific prompt: subject, art style (pixel art, flat vector, hand-painted…), view (side view, top-down, isometric), palette, and "single centred subject" for sprites. ' +
      'Repeat the same style words for every picture in one game so they match. You get the picture back to look at: if it is unusable, make it again with a better prompt; otherwise place it where it belongs. ' +
      'It is saved as .webp (or .png); use the path this returns, as a plain relative path such as "assets/hero.webp".',
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw, including the style.' },
        path: { type: 'string', description: 'Where to save it, without an extension, e.g. "assets/hero".' },
        shape: { type: 'string', enum: ['square', 'landscape', 'portrait'], description: 'Default square.' },
        transparent_background: { type: 'boolean', description: 'A cut-out subject with no background, for anything drawn over the scene. Default false.' },
        max_size: { type: 'number', description: 'Longest side in pixels: about what it is shown at, e.g. 256 for a small sprite, 1024 for a background. Default 1024.' }
      },
      required: ['prompt', 'path']
    }
  },
  {
    name: 'make_3d_model',
    description:
      'Pro and Max only: turn a picture made with make_picture into a real, textured 3D model (.glb) for a Three.js game. Use it for what matters most to how the game looks: characters, creatures, vehicles, key props. ' +
      'First make the picture: one whole object on a plain background, and for a character the whole body facing forward in a neutral pose with arms slightly out. ' +
      'The user is shown the cost in tokens and asked first (about 75K tokens for a model); it is charged only if it works, takes a few minutes and cannot be cancelled once started. ' +
      'A character also gets a skeleton and walking and running animations (humanoids only; use "prop" for animals and everything else). ' +
      'Load the files with GLTFLoader by their relative path, scale them to fit, and reuse one model rather than making near-duplicates.',
    input_schema: {
      type: 'object',
      properties: {
        image: { type: 'string', description: 'The picture to build from, a path in the project such as "assets/knight.webp".' },
        path: { type: 'string', description: 'Where to save the model, without an extension, e.g. "models/knight".' },
        kind: { type: 'string', enum: ['prop', 'character'], description: 'character: a humanoid, which also gets a skeleton and walk and run animations. prop: everything else.' },
        height_meters: { type: 'number', description: 'For a character: how tall it is. Default 1.8.' }
      },
      required: ['image', 'path', 'kind']
    }
  },
  {
    name: 'run_game',
    description: 'Restart the game in the Game tab from the current files and report what it printed: errors, warnings and logs from loading and its first two seconds.',
    input_schema: { type: 'object', properties: {} }
  },
  { name: 'game_logs', description: 'The console output of the running game since it last started.', input_schema: { type: 'object', properties: {} } },
  {
    name: 'game_screenshot',
    description: 'Look at the running game: returns a picture of the Game tab as the player sees it, and any new console warnings or errors. Coordinates for game_input are in the pixels of this picture.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'game_input',
    description:
      'Playtest the game in the Game tab by sending a timed sequence of keyboard, mouse and touch input, then get a picture of the result. ' +
      'For touch games use tap (one finger down and up; hold_ms for a long press) and swipe (drag a finger from x,y to to_x,to_y). ' +
      'Keys use DOM names: "ArrowLeft", "ArrowUp", "Space", "Enter", "Escape", "Shift", or a single character like "w". ' +
      'Use press with hold_ms to hold a key (e.g. walk right for 800ms), or key_down / wait / key_up to combine keys. ' +
      'Click, tap and swipe coordinates are in the pixels of the most recent game_screenshot. The whole sequence is capped at 30 seconds.',
    input_schema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          minItems: 1,
          maxItems: 60,
          description: 'Steps to perform in order.',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['press', 'key_down', 'key_up', 'click', 'mouse_move', 'tap', 'swipe', 'wait'] },
              key: { type: 'string', description: 'For press, key_down, key_up.' },
              hold_ms: { type: 'number', description: 'For press and tap: how long to hold. Default about 60.' },
              x: { type: 'number', description: 'For click, mouse_move, tap, and the start of a swipe.' },
              y: { type: 'number', description: 'For click, mouse_move, tap, and the start of a swipe.' },
              to_x: { type: 'number', description: 'For swipe: where the finger ends up.' },
              to_y: { type: 'number', description: 'For swipe: where the finger ends up.' },
              ms: { type: 'number', description: 'For wait: how long. For swipe: how long the movement takes (default 250).' }
            },
            required: ['type']
          }
        }
      },
      required: ['actions']
    }
  },
  {
    name: 'game_eval',
    description:
      'Evaluate JavaScript inside the running game page and return the result as JSON. Use it to read game state precisely (positions, score, entity counts, e.g. "window.__game.player.x") when verifying behaviour, or to set up a test situation.',
    input_schema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'An expression or statements; the value of the last expression is returned and promises are awaited. `await` is allowed: with several statements, end with an explicit `return`.' } },
      required: ['code']
    }
  },
  {
    name: 'game_perf',
    description:
      'Measure how smoothly the running game plays on this computer for a few seconds: frame rate, freezes, draw calls, texture uploads and shaders built mid-game, for three.js games triangles, lights and meshes, for canvas 2D blurred draws and gradients made every frame, and the pixel ratio the game picks on a 3x phone screen. ' +
      'It says what to fix. Use it for 3D games and busy 2D ones (many sprites, particles or glows) after building them or after a big change, while actually playing (start the game first with game_input), not on a title screen. It costs little; run it once, and once more after fixing what it found.',
    input_schema: {
      type: 'object',
      properties: { seconds: { type: 'number', description: 'How long to measure, 2 to 8 seconds (default 4).' } }
    }
  },
  {
    name: 'game_device',
    description:
      'Choose what the Game tab previews the game as: the computer (fills the tab, mouse and keyboard) or a phone or tablet (its screen size, touch events instead of mouse events, a mobile user agent). ' +
      'Use a phone preview when the game is meant for phones, then check the layout with game_screenshot and play it with tap and swipe. The game restarts when this changes.',
    input_schema: {
      type: 'object',
      properties: {
        device: { type: 'string', enum: ['desktop', 'iphone', 'iphone-se', 'pixel', 'ipad'], description: 'desktop: the computer; iphone: iPhone; iphone-se: Small iPhone (older, shorter screen); pixel: Android phone; ipad: iPad.' },
        landscape: { type: 'boolean', description: 'Hold the device sideways. Default false (portrait).' }
      },
      required: ['device']
    }
  },
  {
    name: 'view_image',
    description:
      'Look at a picture in the project (a sprite, texture, background, an SVG, or a picture the user attached). Use it to check art before wiring it into the game, or to find where things are in a sprite sheet. Returns the picture, scaled down if large, and its real size in pixels.',
    input_schema: { type: 'object', properties: { path: { type: 'string', description: 'The picture\'s path in the project, e.g. "assets/hero.webp".' } }, required: ['path'] }
  },
  {
    name: 'make_sound',
    description:
      'Create a sound effect with an AI audio model and save it as an .mp3 in the project. It uses some of the user\'s tokens and one message can make at most ' +
      SOUNDS_PER_MESSAGE +
      ', so make the sounds that matter (a jump, a hit, a coin, an explosion), not variations. ' +
      'Describe the sound itself ("short retro coin pickup blip", "heavy stone door grinding open") and set seconds for anything timing-sensitive; use loop for ambience and engines. ' +
      'You cannot hear the result: say what you made so the user can listen. Play it by its plain relative path, e.g. new Audio("assets/jump.mp3"), or fetch it and decode it with the Web Audio API.',
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the sound is.' },
        path: { type: 'string', description: 'Where to save it, without an extension, e.g. "assets/jump".' },
        seconds: { type: 'number', description: 'Length, 0.5 to 22 seconds. Leave it out to let the model decide.' },
        loop: { type: 'boolean', description: 'Make it loop seamlessly (ambience, engines). Default false.' }
      },
      required: ['prompt', 'path']
    }
  },
  {
    name: 'library_search',
    description:
      'Search the Mirg Library: real-world, CC0 (free for any use, no credit needed) HDRI skies and lighting, PBR textures (color, normal, roughness, ao maps), 3D models (.glb, some animated) and sounds that Mirg hosts. ' +
      'Free: no tokens used. Look here first for realistic or detailed art, before make_picture, make_3d_model or make_sound. Returns up to ' + LIBRARY_RESULTS + ' matches with their ids, files and details; add one with library_add.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A few plain words, e.g. "wet asphalt", "forest sky sunset", "wooden crate", "footsteps gravel".' },
        kind: { type: 'string', enum: LIBRARY_KINDS, description: 'Only this kind (optional).' }
      },
      required: ['query']
    }
  },
  {
    name: 'library_add',
    description:
      'Add an item from the Mirg Library (an id from library_search) to the project, free (no tokens used). Its files are saved under lib/<id>/, e.g. "lib/texture/wet-asphalt-01/color_1k.jpg", and it is listed in LICENSES.txt. ' +
      'Returns the paths and a ready-to-use Three.js (or audio) example. Use the files by those plain relative paths. At most ' + LIBRARY_PER_MESSAGE + ' items a message.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The item id, e.g. "texture/wet-asphalt-01".' },
        size: { type: 'string', enum: ['1k', '2k'], description: 'Texture and HDRI resolution. Default 1k, which suits most games and loads fast; 2k for a close-up hero surface or a sharp sky.' },
        roles: { type: 'array', items: { type: 'string' }, description: 'Only these files, e.g. ["color", "normal"]. Default: what a game needs (for a texture color, normal, roughness, ao and metalness if it has one).' }
      },
      required: ['id']
    }
  },
  {
    name: 'copy_file',
    description: 'Copy a file in the project to a new path: a text file, picture, sound or model. Use it to bring a file the user attached (in .mirg/attachments/) into the game, such as into assets/.',
    input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] }
  },
  // Questions with choices to click (docs/questions.md). Kept in step with src/main/agent/tools.ts and iphone/MirgGames/BuilderAgent.swift.
  {
    name: 'ask_user',
    description:
      'Ask the user to choose, when a decision is really theirs and changes what you make. They get the choices to click, and always a field to write their own answer, so never add an "Other" choice. This ends your turn: call it last, after everything you can do without the answer, and write nothing after it. Their answer comes as their next message.',
    input_schema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: 'The question, short and in plain words.' },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: 4,
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: 'The choice in a few words.' },
                    description: { type: 'string', description: 'One short sentence on what it means for them.' }
                  },
                  required: ['label']
                }
              },
              recommended: { type: 'integer', minimum: 1, maximum: 4, description: 'The number of the choice you would take, counted from 1. Leave it out when nothing speaks for one.' },
              several: { type: 'boolean', description: 'True when more than one may be chosen.' }
            },
            required: ['question', 'options']
          }
        }
      },
      required: ['questions']
    }
  }
]

const ASKED = "The question is on the user's screen. Their answer comes as their next message."

/** What the agent wants to ask, as the card shows it: the recommended choice first, at most 3 questions of 4 choices. */
function readQuestions(input) {
  const words = (v, max) => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, max)
  const questions = []
  for (const q of (Array.isArray(input && input.questions) ? input.questions : []).slice(0, 3)) {
    const question = words(q && q.question, 300)
    const options = []
    const given = q && Array.isArray(q.options) ? q.options : []
    given.forEach((o, i) => {
      const said = words(typeof o === 'string' ? o : o && o.label, 80)
      const label = said.replace(/\s*\(recommended\)$/i, '')
      // The card has its own field for another answer.
      if (!label || /^(other|something else)[.…]*$/i.test(label) || options.some((x) => x.label.toLowerCase() === label.toLowerCase())) return
      options.push({ label, description: words(o && o.description, 240), recommended: q.recommended === i + 1 || (q.recommended === undefined && label !== said) })
    })
    if (!question || options.length < 2) throw new Error('Each question needs its text and 2 to 4 different choices.')
    const best = options.findIndex((o) => o.recommended)
    if (best > 0) options.unshift(...options.splice(best, 1))
    options.forEach((o, i) => (o.recommended = i === 0 && best >= 0))
    questions.push({ question, options: options.slice(0, 4), several: q.several === true })
  }
  if (!questions.length) throw new Error('Give at least one question with 2 to 4 choices.')
  return questions
}

function checkPath(p) {
  const path = String(p || '')
    .trim()
    .replace(/^\.?\//, '')
  if (!path || path.length > 200 || path.split('/').some((s) => s === '..' || s === '') || !/^[\w./ -]+$/.test(path)) throw new Error('Use a simple path inside the project, like "js/game.js".')
  return path
}

const clip = (text, max) => (text.length > max ? text.slice(0, max) + '\n…' : text)
const diffLines = (from, to) =>
  from
    .split('\n')
    .map((l) => '- ' + l)
    .concat(to.split('\n').map((l) => '+ ' + l))
    .join('\n')

/** Runs one tool. Returns what the model reads (text) and what the chat shows (title, detail). */
async function runTool(name, input, progress) {
  const files = project.files
  const made = assets()
  const isAsset = (path) => made[path] !== undefined
  const notText = (path) => new Error(path + ' is a ' + assetKind(made[path]) + ', not a text file. Use it by its path, or make a new one.')
  switch (name) {
    case 'list_files': {
      const list = Object.keys(files).sort()
      const pics = Object.keys(made).sort()
      const text =
        list.length || pics.length
          ? list
              .map((p) => p + ' (' + files[p].split('\n').length + ' lines)')
              .concat(pics.map((p) => p + ' (' + assetLabel(made[p]) + (isAttachment(p) ? ', attached by the user' : '') + ')'))
              .join('\n')
          : 'The project is empty.'
      return { text, title: 'Listed the files', detail: text }
    }
    case 'read_file': {
      const path = checkPath(input.path)
      if (isAsset(path)) throw notText(path)
      if (files[path] === undefined) throw new Error('There is no file ' + path + '.')
      let t = files[path]
      const total = t.split('\n').length
      let title = 'Read ' + path
      if (input.start_line || input.end_line) {
        const from = Math.max(1, Number(input.start_line) || 1)
        const to = Math.min(total, Number(input.end_line) || total)
        t = t.split('\n').slice(from - 1, to).join('\n')
        title += ' · lines ' + from + '–' + to
        if (!t) t = '(no lines there: the file has ' + total + ' lines)'
      }
      return { text: t.length > 60000 ? t.slice(0, 60000) + '\n…(file continues; it is ' + total + ' lines long. Read the rest with start_line and end_line.)' : t, title }
    }
    case 'search': {
      let re
      try {
        re = new RegExp(String(input.pattern || ''), input.case_sensitive ? '' : 'i')
      } catch (e) {
        throw new Error('That is not a valid regular expression: ' + e.message)
      }
      const only = input.path ? String(input.path).replace(/^\.?\//, '') : ''
      const hits = []
      for (const p of Object.keys(files).sort()) {
        if (only && !(p === only || p.startsWith(only.endsWith('/') ? only : only + '/'))) continue
        const lines = files[p].split('\n')
        for (let i = 0; i < lines.length && hits.length < 200; i++) if (re.test(lines[i])) hits.push(p + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, 240))
      }
      const text = hits.length ? hits.join('\n') + (hits.length >= 200 ? '\n…(more matches not shown; narrow the pattern)' : '') : 'No matches.'
      return { text, title: 'Searched for ' + String(input.pattern).slice(0, 40) + ' · ' + (hits.length >= 200 ? '200+' : hits.length) + (hits.length === 1 ? ' match' : ' matches'), detail: clip(text, 8000) }
    }
    case 'write_file': {
      const path = checkPath(input.path)
      const content = String(input.content == null ? '' : input.content)
      if (isAsset(path)) throw notText(path)
      if (utf8(content).length > MAX_FILE_BYTES) throw new Error('That file is too big for Mirg on the web. Split it into smaller modules.')
      if (files[path] === undefined && Object.keys(files).length >= MAX_FILES) throw new Error('The project has too many files. Combine some.')
      const existed = files[path] !== undefined
      files[path] = content
      fileChanged(path)
      const lines = content.split('\n').length
      return { text: (existed ? 'Replaced ' : 'Created ') + path + ' (' + lines + ' lines).', title: (existed ? 'Rewrote ' : 'Created ') + path + ' · ' + lines + (lines === 1 ? ' line' : ' lines'), detail: clip(content, 8000), changed: true }
    }
    case 'append_file': {
      const path = checkPath(input.path)
      const content = String(input.content == null ? '' : input.content)
      if (isAsset(path)) throw notText(path)
      const next = (files[path] || '') + content
      if (utf8(next).length > MAX_FILE_BYTES) throw new Error('That file is too big for Mirg on the web. Split it into smaller modules.')
      if (files[path] === undefined && Object.keys(files).length >= MAX_FILES) throw new Error('The project has too many files. Combine some.')
      files[path] = next
      fileChanged(path)
      const added = content.split('\n').length
      const total = next.split('\n').length
      return { text: 'Added ' + added + ' lines to ' + path + ' (' + total + ' lines now).', title: 'Added to ' + path + ' · ' + total + ' lines', detail: clip(content, 8000), changed: true }
    }
    case 'edit_file': {
      const path = checkPath(input.path)
      if (isAsset(path)) throw notText(path)
      const t = files[path]
      if (t === undefined) throw new Error('There is no file ' + path + '.')
      const from = String(input.old_string || '')
      const to = String(input.new_string == null ? '' : input.new_string)
      if (!from) throw new Error('old_string is empty.')
      const count = t.split(from).length - 1
      if (count === 0) throw new Error('old_string was not found in ' + path + '. Read the file and copy the text exactly.')
      if (count > 1 && !input.replace_all) throw new Error('old_string appears ' + count + ' times in ' + path + '. Add surrounding lines to make it unique, or set replace_all.')
      files[path] = input.replace_all ? t.split(from).join(to) : t.replace(from, () => to)
      fileChanged(path)
      return { text: 'Edited ' + path + (count > 1 ? ' (' + count + ' places)' : '') + '.', title: 'Edited ' + path, detail: clip(diffLines(from, to), 8000), changed: true }
    }
    case 'delete_file': {
      const path = checkPath(input.path)
      if (isAsset(path)) {
        delete made[path]
        fileChanged(path)
        return { text: 'Deleted ' + path + '.', title: 'Deleted ' + path, changed: true }
      }
      if (files[path] === undefined) throw new Error('There is no file ' + path + '.')
      delete files[path]
      fileChanged(path)
      return { text: 'Deleted ' + path + '.', title: 'Deleted ' + path, changed: true }
    }
    case 'run_game': {
      if (!files['index.html']) throw new Error('There is no index.html yet, so there is nothing to run.')
      showTab('game')
      const ok = await runGame()
      await sleep(2000)
      const errors = logs.filter((l) => l.level === 'error').length
      logCursor = logSeq
      const text = (ok ? 'The game loaded.' : 'The page did not finish loading within 8 seconds.') + '\n' + logText(logs, 60)
      return { text, title: 'Ran it: ' + (errors ? errors + (errors === 1 ? ' error' : ' errors') : 'no errors'), detail: logText(logs, 60), bad: errors > 0, ran: true }
    }
    case 'game_logs': {
      logCursor = logSeq
      const text = logText(logs, 120)
      return { text, title: 'Read the console', detail: text }
    }
    case 'make_picture': {
      if (picturesThisMessage >= PICTURES_PER_MESSAGE) throw new Error('This message already made ' + PICTURES_PER_MESSAGE + ' pictures, the most one message can make. Use what you have, and tell the user they can ask for more in their next message.')
      const prompt = String(input.prompt || '').trim()
      if (prompt.length < 3) throw new Error('Describe the picture in the prompt.')
      const base = checkPath(String(input.path || '').replace(/\.[a-z0-9]+$/i, ''))
      const shape = ['landscape', 'portrait'].includes(input.shape) ? input.shape : 'square'
      const size = { square: '1024x1024', landscape: '1536x1024', portrait: '1024x1536' }[shape]
      const maxSize = Math.min(1536, Math.max(64, Math.round(Number(input.max_size) || 1024)))
      picturesThisMessage++
      if (progress) progress('Making a picture: ' + base)
      const response = await postModel(
        'openai/v1/images/generations',
        { model: IMAGE_MODEL, prompt, size, background: input.transparent_background ? 'transparent' : 'auto', output_format: 'png', n: 1 },
        running && running.signal
      )
      const reply = await response.json()
      const png = reply && reply.data && reply.data[0] && reply.data[0].b64_json
      if (!png) throw new Error('No picture came back. Try again with a different description.')
      const pic = await shrinkPicture(png, maxSize)
      const path = base + '.' + pic.ext
      for (const other of ['png', 'webp']) if (other !== pic.ext) delete assets()[base + '.' + other]
      putAsset(path, pic.type, pic.data, { width: pic.width, height: pic.height })
      const text = 'Saved ' + path + ' (' + pic.width + 'x' + pic.height + ', ' + kb(assetSize(assets()[path])) + ')' + (input.transparent_background ? ' with a transparent background' : '') + '. Use it by that path. Here it is.'
      // The agent sees what it made, as in the app, so it can make it again if it is unusable.
      const seen = await imageForModel(pic.type, pic.data, 768).catch(() => null)
      return { text, title: 'Made a picture: ' + path, detail: prompt, asset: path, changed: true, image: seen ? { mediaType: seen.mediaType, data: seen.data } : undefined }
    }
    case 'make_3d_model': {
      if (!me || me.plan === 'free')
        throw new Error('3D models are part of Pro and Max, and this person is on the free plan. Build it from simple 3D shapes in code instead, and mention in one sentence that 3D models come with Pro.')
      if (modelsThisMessage >= MODELS_PER_MESSAGE) throw new Error('This message already made ' + MODELS_PER_MESSAGE + ' 3D models, the most one message can make. Reuse them, and tell the user they can ask for more in their next message.')
      const image = checkPath(input.image)
      const pic = assets()[image]
      if (!pic || !/^image\//.test(pic.type)) throw new Error('There is no picture at ' + image + '. Make one with make_picture first.')
      const base = checkPath(String(input.path || '').replace(/\.[a-z0-9]+$/i, ''))
      const kind = input.kind === 'character' ? 'character' : 'prop'
      const price = await call('POST', '/model/quote', {})
      const cost = price.model + (kind === 'character' ? price.rig : 0)
      const what = kind === 'character' ? 'a 3D character with a skeleton and walk and run animations' : 'a 3D model'
      const yes = settings.modelAlways || (await askConfirm('Turn ' + image + ' into ' + what + '? About ' + fmtTokens(mirgTokens(cost)) + ' tokens from your plan, used only if it works. It takes a few minutes.', 'modelAlways'))
      if (!yes) return { text: 'The user chose not to make this 3D model. Ask what they would like instead, or build it from simple 3D shapes in code.', title: '3D model: not made' }
      modelsThisMessage++
      const { task } = await call('POST', '/model/start', { image: await pngDataUrl(pic), kind, format: 'glb' })
      await waitModel(task, 'Building the 3D model', progress)
      const saved = []
      const keep = async (job, file, path) => {
        putAsset(path, 'model/gltf-binary', base64Of(await callFile('/model/file', { task: job, file })))
        saved.push(path)
      }
      await keep(task, 'model', base + '.glb')
      if (kind === 'character') {
        const height = Number(input.height_meters) > 0 && Number(input.height_meters) < 50 ? Number(input.height_meters) : 1.8
        const rig = await call('POST', '/model/rig', { task, height })
        await waitModel(rig.task, 'Adding a skeleton', progress)
        await keep(rig.task, 'rigged', base + '_rigged.glb')
        await keep(rig.task, 'walk', base + '_walk.glb')
        await keep(rig.task, 'run', base + '_run.glb')
      }
      return {
        text: 'Saved ' + saved.join(', ') + '. Load it with GLTFLoader by that path, scale it to fit, and run the game to check it.' + (kind === 'character' ? ' The _rigged file has the skeleton; _walk and _run hold the animations for an AnimationMixer.' : ''),
        title: 'Made a 3D model: ' + saved[0],
        detail: saved.join('\n'),
        changed: true
      }
    }
    case 'game_screenshot': {
      // A tab in the background has its game paused and its timers slowed to about once a minute, so
      // waiting on a picture there costs minutes for nothing. Say so at once instead.
      if (document.hidden) return { text: HIDDEN_PLAY + recentErrors(), title: 'Looked at the game: paused in the background', bad: true }
      const shot = await gameShot()
      const text = 'Screenshot of the game (' + shot.width + 'x' + shot.height + '). ' + describeDevice() + '.' + backgroundNote() + recentErrors()
      return { text, title: 'Looked at the game', image: { mediaType: 'image/jpeg', data: shot.data }, shot: shot.url }
    }
    case 'game_input': {
      if (!frame) throw new Error('The game is not running. Call run_game first.')
      if (document.hidden) return { text: HIDDEN_PLAY + recentErrors(), title: 'Played it: paused in the background', bad: true }
      const steps = Array.isArray(input.actions) ? input.actions : []
      if (!steps.length) throw new Error('actions is empty: give at least one step.')
      if (steps.length > 60) throw new Error('Send at most 60 steps at a time.')
      const map = shotMap || { ox: 0, oy: 0, sx: 1, sy: 1 }
      const px = (v) => map.ox + Number(v) * map.sx
      const py = (v) => map.oy + Number(v) * map.sy
      const actions = steps.map((a, i) => {
        const need = (field) => {
          if (a[field] === undefined || a[field] === null || a[field] === '') throw new Error('actions[' + i + '] of type "' + a.type + '" needs "' + field + '".')
          return a[field]
        }
        const ms = (v) => Math.max(0, Math.min(10000, Number(v) || 0))
        switch (a.type) {
          case 'press':
            return { type: 'press', key: String(need('key')), hold_ms: a.hold_ms === undefined ? undefined : ms(a.hold_ms) }
          case 'key_down':
          case 'key_up':
            return { type: a.type, key: String(need('key')) }
          case 'click':
          case 'mouse_move':
            return { type: a.type, x: px(need('x')), y: py(need('y')) }
          case 'tap':
            return { type: 'tap', x: px(need('x')), y: py(need('y')), hold_ms: a.hold_ms === undefined ? undefined : ms(a.hold_ms) }
          case 'swipe':
            return { type: 'swipe', x: px(need('x')), y: py(need('y')), to_x: px(need('to_x')), to_y: py(need('to_y')), ms: a.ms === undefined ? undefined : ms(a.ms) }
          case 'wait':
            return { type: 'wait', ms: ms(need('ms')) }
          default:
            throw new Error('actions[' + i + '] has an unknown type "' + a.type + '". Use press, key_down, key_up, click, mouse_move, tap, swipe or wait.')
        }
      })
      const total = actions.reduce((n, a) => n + (a.type === 'wait' ? a.ms : a.type === 'swipe' ? a.ms || 250 : a.hold_ms || 60) + 20, 0)
      if (total > 30_000) throw new Error('That sequence would take ' + Math.round(total / 1000) + ' seconds; keep it under 30.')
      await showGameForAgent()
      const reply = await ask({ type: 'input', actions }, total + 5000)
      if (!reply.ok) throw new Error(reply.value)
      await sleep(150)
      const said = steps
        .map((a) => a.type + (a.key ? ' ' + a.key : '') + (a.x !== undefined ? ' ' + a.x + ',' + a.y : '') + (a.to_x !== undefined ? ' → ' + a.to_x + ',' + a.to_y : '') + (a.hold_ms ? ' ' + a.hold_ms + 'ms' : a.ms ? ' ' + a.ms + 'ms' : ''))
        .join(', ')
      let shot = null
      try {
        shot = await gameShot()
      } catch (e) {}
      const errors = recentErrors()
      const text = 'Input sent.' + (shot ? ' Screenshot after the sequence (' + shot.width + 'x' + shot.height + ').' : ' No screenshot could be taken afterwards.') + backgroundNote() + errors
      return {
        text,
        title: 'Played it (' + steps.length + (steps.length === 1 ? ' input)' : ' inputs)'),
        detail: said + errors,
        bad: /New console warnings\/errors:[\s\S]*\[error\]/.test(errors),
        image: shot ? { mediaType: 'image/jpeg', data: shot.data } : undefined,
        shot: shot ? shot.url : undefined
      }
    }
    case 'game_eval': {
      const code = String(input.code || '').trim()
      if (!code) throw new Error('code is empty.')
      if (!frame) throw new Error('The game is not running. Call run_game first.')
      const reply = await ask({ type: 'eval', code }, 10000)
      if (!reply.ok) throw Object.assign(new Error(clip(String(reply.value), 4000)), { detail: code + '\n\n' + clip(String(reply.value), 2000) })
      const value = String(reply.value)
      return { text: clip(value, 12000), title: 'Checked the game', detail: code + '\n\n→ ' + clip(value, 2000) }
    }
    case 'game_perf': {
      if (!frame) throw new Error('The game is not running. Call run_game first.')
      if (document.hidden) return { text: HIDDEN_PLAY, title: 'Checked the speed: paused in the background', bad: true }
      const secs = Math.max(2, Math.min(8, Math.round(Number(input.seconds) || 4)))
      const reply = await ask({ type: 'eval', code: '(' + PERF_PROBE + ')(' + secs + ')' }, (secs + 8) * 1000)
      if (!reply.ok) throw new Error('Could not measure the speed: ' + clip(String(reply.value), 500))
      let r
      try {
        r = typeof reply.value === 'string' ? JSON.parse(reply.value) : reply.value
      } catch (e) {
        throw new Error('Could not measure the speed: ' + clip(String(reply.value), 500))
      }
      const text = describePerf(r)
      return { text, title: 'Checked the speed: ' + r.fps + ' fps' + (r.verdict === 'slow' ? ', slow' : ''), detail: text, bad: r.verdict === 'slow' }
    }
    case 'game_device': {
      const preset = DEVICES.find((d) => d.id === input.device)
      if (!preset) throw new Error('Unknown device "' + input.device + '". Use ' + DEVICES.map((d) => d.id).join(', ') + '.')
      setDevice(preset.id, Boolean(input.landscape) && preset.kind !== 'desktop')
      if (frame || files['index.html']) {
        showTab('game')
        await runGame()
        await sleep(800)
      }
      const text = describeDevice() + '. ' + (files['index.html'] ? 'The game was restarted.' : 'Nothing is running yet.')
      return { text, title: 'Preview as ' + preset.label + (settings.landscape && preset.kind !== 'desktop' ? ' (sideways)' : ''), ran: false }
    }
    case 'view_image': {
      const path = checkPath(input.path)
      let type
      let data
      if (made[path]) {
        if (assetKind(made[path]) !== 'picture') throw new Error(path + ' is a ' + assetKind(made[path]) + ', not a picture.')
        type = made[path].type
        data = made[path].data
      } else if (files[path] !== undefined && /\.svg$/i.test(path)) {
        type = 'image/svg+xml'
        data = b64(files[path])
      } else if (files[path] !== undefined) throw new Error(path + ' is a text file, not a picture. Read it with read_file.')
      else throw new Error('There is no picture ' + path + '.')
      let img
      try {
        img = await imageForModel(type, data, 1024)
      } catch (e) {
        throw new Error(path + ' could not be opened as a picture.')
      }
      const text = path + ': ' + img.fullWidth + 'x' + img.fullHeight + ' pixels' + (img.width !== img.fullWidth ? ' (shown at ' + img.width + 'x' + img.height + ')' : '') + '.'
      return { text, title: 'Looked at ' + path, image: { mediaType: img.mediaType, data: img.data }, shot: 'data:' + img.mediaType + ';base64,' + img.data }
    }
    case 'make_sound': {
      if (soundsThisMessage >= SOUNDS_PER_MESSAGE) throw new Error('This message already made ' + SOUNDS_PER_MESSAGE + ' sounds, the most one message can make. Use what you have (or the Web Audio API), and tell the user they can ask for more in their next message.')
      const prompt = String(input.prompt || '').trim()
      if (prompt.length < 3) throw new Error('Describe the sound in the prompt.')
      const base = checkPath(String(input.path || '').replace(/\.[a-z0-9]+$/i, ''))
      const path = base + '.mp3'
      if (files[path] !== undefined) throw new Error(path + ' is a text file. Save the sound under another name.')
      const body = { text: prompt.slice(0, 450) }
      if (Number(input.seconds) > 0) body.seconds = Math.min(22, Math.max(0.5, Number(input.seconds)))
      if (input.loop === true) body.loop = true
      soundsThisMessage++
      if (progress) progress('Making a sound: ' + path)
      const out = await call('POST', '/sound', body)
      if (!out || !out.audio) throw new Error('No sound came back. Try again with a different description.')
      putAsset(path, out.mime || 'audio/mpeg', out.audio, { seconds: Number(out.seconds) || undefined })
      const text = 'Saved ' + path + ' (' + (out.seconds ? out.seconds + ' seconds, ' : '') + kb(assetSize(assets()[path])) + ')' + (body.loop ? ', made to loop' : '') + '. Play it by that path. You cannot hear it: tell the user what you made so they can listen.'
      return { text, title: 'Made a sound: ' + path, detail: prompt, asset: path, changed: true }
    }
    case 'library_search': {
      const query = String(input.query || '').trim()
      const kind = LIBRARY_KINDS.includes(input.kind) ? input.kind : ''
      if (!query && !kind) throw new Error('Give a query, such as "brick wall" or "night sky".')
      const lib = await loadLibrary()
      const found = librarySearch(lib.items, query, kind)
      const what = (query ? '"' + query + '"' : 'everything') + (kind ? ' (' + kind + ')' : '')
      const text = found.length
        ? 'Mirg Library matches for ' + what + ' (free, no tokens used; all CC0). Add one with library_add and its id:\n' + found.map(libraryLine).join('\n')
        : 'Nothing in the Mirg Library matches ' + what + '. Try other or fewer words (such as "rock", "wood", "sky", "car"), or make it with make_picture, make_3d_model or make_sound, or in code.'
      return { text, title: 'Searched the Mirg Library for ' + what.slice(0, 50) + ' · ' + found.length + (found.length === 1 ? ' match' : ' matches'), detail: found.map((i) => i.id + ' · ' + (i.name || '')).join('\n') || 'No matches.' }
    }
    case 'library_add':
      return libraryAdd(input, progress)
    case 'copy_file': {
      const from = checkPath(input.from)
      const to = checkPath(input.to)
      if (from === to) throw new Error('from and to are the same path.')
      if (made[from]) {
        if (files[to] !== undefined) throw new Error(to + ' is a text file. Copy it to another name.')
        const { type, data, ...extra } = made[from]
        putAsset(to, type, data, extra)
      } else if (files[from] !== undefined) {
        if (made[to]) throw new Error(to + ' is a ' + assetKind(made[to]) + '. Copy it to another name.')
        if (files[to] === undefined && Object.keys(files).length >= MAX_FILES) throw new Error('The project has too many files. Combine some.')
        files[to] = files[from]
        fileChanged(to)
      } else throw new Error('There is no file ' + from + '.')
      return { text: 'Copied ' + from + ' to ' + to + '.', title: 'Copied ' + from + ' to ' + to, changed: true }
    }
    default:
      throw new Error('Unknown tool ' + name)
  }
}

function toolLabel(name) {
  return (
    {
      write_file: 'Writing a file',
      append_file: 'Writing a file',
      edit_file: 'Editing a file',
      read_file: 'Reading a file',
      search: 'Searching the code',
      delete_file: 'Deleting a file',
      list_files: 'Looking at the files',
      run_game: 'Running the game',
      game_logs: 'Reading the console',
      game_screenshot: 'Looking at the game',
      game_input: 'Playing the game',
      game_eval: 'Checking the game',
      game_perf: 'Checking the speed',
      game_device: 'Switching the preview',
      view_image: 'Looking at a picture',
      make_picture: 'Making a picture',
      make_sound: 'Making a sound',
      copy_file: 'Copying a file',
      ask_user: 'Asking you',
      library_search: 'Searching the Mirg Library',
      library_add: 'Adding from the Mirg Library',
      make_3d_model: 'Making a 3D model'
    }[name] || 'Working'
  )
}

function fileChanged(path) {
  const t = titleOf(project.files)
  if (t && t !== project.name) {
    project.name = t
    $('title').textContent = t
    document.title = t + ' · Mirg'
  }
  save()
  if (!$('code').hidden && !dirty) renderFiles(path)
}

// ---------------------------------------------------------------------------------------------
// Choices: model, thinking level, preview size. Remembered in this browser.

// The iPhone app reads the same list from models.json: change both together, with src/shared/types.ts
// (scripts/check-models.mjs compares them).
const MODELS = [
  { id: 'claude-opus-5-6', label: 'Opus 5.6', group: 'Claude', hint: 'Best for building.' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', group: 'Claude', hint: 'Faster and half the cost.' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', group: 'Claude', hint: 'Fastest and cheapest. Good for small tweaks.' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', group: 'Claude', hint: 'Most capable, most expensive.' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', group: 'OpenAI', hint: "OpenAI's most capable model." },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', group: 'OpenAI', hint: 'Near-Astra quality at lower cost.' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', group: 'OpenAI', hint: 'Fast, and half the cost of Sol.' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', group: 'OpenAI', hint: "OpenAI's fastest, cheapest model." },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', group: 'Google', hint: "Google's most capable model." },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', group: 'Google', hint: 'Close to Carbon, faster and cheaper.' },
  { id: 'gemini-helium', label: 'Gemini Helium', group: 'Google', hint: 'Fast and inexpensive.' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', group: 'More models', hint: 'The previous Opus.' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', group: 'More models', hint: 'The previous Sonnet.' },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', group: 'More models', hint: 'The previous Fable.' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', group: 'More models', hint: 'The previous Astra.' },
  { id: 'gpt-6-astra', label: 'GPT-6 Astra', group: 'More models', hint: 'Older Astra.' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', group: 'More models', hint: 'The previous Sol.' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', group: 'More models', hint: 'The model before Helium.' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (preview)', group: 'More models', hint: 'Older Pro.' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', group: 'More models', hint: 'The previous Flash.' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', group: 'More models', hint: 'The previous Haiku.', effort: false, context: 200_000 }
]
// A model a newer one replaced: whoever had picked it is moved to the new one, once.
const REPLACED = {
  'claude-opus-5-5': 'claude-opus-5-6',
  'claude-sonnet-5-5': 'claude-sonnet-5-6',
  'gpt-6.2-astra': 'gpt-6.3-astra',
  'gemini-4-hydrogen': 'gemini-helium',
  'gemini-4-argon': 'gemini-4-carbon'
}
const EFFORTS = [
  { id: 'low', label: 'Low', hint: 'Fastest and uses the fewest tokens. Good for small changes.' },
  { id: 'medium', label: 'Medium', hint: 'Balanced. Right for most games.' },
  { id: 'high', label: 'High', hint: 'Most careful, slower, and uses the most tokens. For big or tricky games.' }
]
// How much the agent checks its own work by looking at and playing the game, as in the app.
const TESTING = [
  { id: 'thorough', label: 'Thorough', hint: 'Looks at the game and plays it to check it works. The best results; uses the most of your plan and takes longest.' },
  { id: 'quick', label: 'Quick', hint: 'Runs the game and takes one short look after a change. Plays it more only for big new parts, or if something looks wrong.' },
  { id: 'off', label: 'Off', hint: 'Runs the game and fixes errors, but does not look at it or play it unless you ask. Fastest and cheapest; you do the playtesting.' }
]
// What the Game tab previews the game as, as in the app: the computer, or a phone or tablet at its
// real size in CSS pixels, with touch input and a mobile user agent.
const DEVICES = [
  { id: 'desktop', label: 'Computer', kind: 'desktop', width: 0, height: 0, os: null },
  { id: 'iphone', label: 'iPhone', kind: 'phone', width: 393, height: 852, os: 'ios' },
  { id: 'iphone-se', label: 'Small iPhone', kind: 'phone', width: 375, height: 667, os: 'ios' },
  { id: 'pixel', label: 'Android phone', kind: 'phone', width: 412, height: 915, os: 'android' },
  { id: 'ipad', label: 'iPad', kind: 'tablet', width: 820, height: 1180, os: 'ios' }
]
const USER_AGENTS = {
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36'
}

const settings = (() => {
  let saved = {}
  try {
    saved = JSON.parse(store.get('mirg-web-settings') || '{}') || {}
  } catch (e) {}
  // Testing is kept as "playtest": an older version of this page saved a "testing" choice nobody picked.
  const out = Object.assign({ model: null, effort: 'medium', device: 'desktop', landscape: false, playtest: 'quick', modelAlways: false }, saved)
  // The phone sizes of before ("portrait", "landscape") are an iPhone now.
  if (out.device === 'portrait' || out.device === 'landscape') Object.assign(out, { landscape: out.device === 'landscape', device: 'iphone' })
  if (!DEVICES.some((d) => d.id === out.device)) out.device = 'desktop'
  if (!TESTING.some((t) => t.id === out.playtest)) out.playtest = 'quick'
  // Someone who goes back to an older model on purpose, after the move, keeps it.
  if (REPLACED[out.model] && !(Array.isArray(out.upgraded) && out.upgraded.includes(out.model) && MODELS.some((m) => m.id === out.model))) out.model = REPLACED[out.model]
  out.upgraded = Object.keys(REPLACED)
  return out
})()
const keepSettings = () => store.set('mirg-web-settings', JSON.stringify(settings))
// Everyone starts on Opus, the free plan included, so a first game impresses. The Sonnet test (Dec
// 2026): half of the free accounts made while it runs start on Sonnet instead (the server's
// 'sonnet-free' switch), to learn whether twice the building makes more people share and come back.
// A model the user picked is kept either way.
const planModel = () =>
  me && me.plan === 'free' && Array.isArray(me.features) && me.features.includes('sonnet-free') ? 'claude-sonnet-5-6' : 'claude-opus-5-6'
const currentModel = () => (MODELS.some((m) => m.id === settings.model) ? settings.model : planModel())
const hasEffort = (model) => !MODELS.some((m) => m.id === model && m.effort === false)
/** Past this many tokens of conversation it is summarized, as in the app: 150K, or 60% of a smaller model's context window. */
const compactAt = (model) => Math.min(COMPACT_AT, Math.floor(((MODELS.find((m) => m.id === model) || {}).context || 1_000_000) * 0.6))

const devicePreset = () => DEVICES.find((d) => d.id === settings.device) || DEVICES[0]
/** The preview's size in CSS pixels, or null when the game fills the tab. */
function deviceSize() {
  const d = devicePreset()
  if (d.kind === 'desktop') return null
  return settings.landscape ? [d.height, d.width] : [d.width, d.height]
}
/** What the game's page is told about the device (create.js BOOT): touch, user agent, size. */
function deviceInfo() {
  const d = devicePreset()
  if (d.kind === 'desktop') return null
  const size = deviceSize()
  return { touch: true, os: d.os, ua: USER_AGENTS[d.os], width: size[0], height: size[1] }
}
function describeDevice() {
  const d = devicePreset()
  const size = deviceSize()
  if (!size) return 'Computer preview (fills the tab), mouse and keyboard input'
  return d.label + ' preview, ' + (settings.landscape ? 'landscape' : 'portrait') + ' ' + size[0] + 'x' + size[1] + ', touch input'
}
/** Switch the preview; the game's page learns the device as it loads, so a running game is restarted. */
function setDevice(id, landscape) {
  const was = JSON.stringify(deviceInfo())
  settings.device = DEVICES.some((d) => d.id === id) ? id : 'desktop'
  settings.landscape = Boolean(landscape) && settings.device !== 'desktop'
  keepSettings()
  renderDevicePicker()
  fitDevice()
  return was !== JSON.stringify(deviceInfo())
}

function renderPickers() {
  const model = currentModel()
  const fill = (el, list, value, label) => {
    el.innerHTML = ''
    let group = null
    for (const x of list) {
      if (x.group && (!group || group.label !== x.group)) {
        group = document.createElement('optgroup')
        group.label = x.group
        el.appendChild(group)
      }
      const o = document.createElement('option')
      o.value = x.id
      o.textContent = label(x)
      o.title = x.hint
      ;(x.group ? group : el).appendChild(o)
    }
    el.value = value
    el.title = (list.find((x) => x.id === value) || {}).hint || ''
  }
  fill($('pick-model'), MODELS, model, (m) => m.label)
  fill($('pick-effort'), EFFORTS, settings.effort, (e) => 'Think: ' + e.label)
  $('pick-effort').hidden = !hasEffort(model)
  fill($('pick-testing'), TESTING, settings.playtest, (t) => 'Test: ' + t.label)
  fill($('start-model'), MODELS, model, (m) => m.label)
  fill($('start-effort'), EFFORTS, settings.effort, (e) => 'Think: ' + e.label)
  $('start-effort').hidden = !hasEffort(model)
  fill($('start-testing'), TESTING, settings.playtest, (t) => 'Test: ' + t.label)
  for (const id of ['pick-testing', 'start-testing']) $(id).title = 'How much the agent tests the game itself. ' + $(id).title
  renderDevicePicker()
}

/** The preview's device list and the rotate button, in the Game tab and in Settings. */
function renderDevicePicker() {
  for (const id of ['device', 'pref-device']) {
    const el = $(id)
    if (!el) continue
    if (el.options.length !== DEVICES.length || el.options[0].value !== 'desktop' || el.options[1].value !== 'iphone') {
      el.innerHTML = ''
      for (const d of DEVICES) {
        const o = document.createElement('option')
        o.value = d.id
        o.textContent = d.label
        el.appendChild(o)
      }
    }
    el.value = settings.device
  }
  const rotate = $('rotate')
  const desktop = devicePreset().kind === 'desktop'
  rotate.disabled = desktop
  rotate.setAttribute('aria-pressed', String(settings.landscape))
  rotate.title = desktop ? 'Rotate (pick a phone or tablet first)' : settings.landscape ? 'Rotate to portrait' : 'Rotate to landscape'
  if ($('pref-landscape')) {
    $('pref-landscape').checked = settings.landscape
    $('pref-landscape').disabled = desktop
  }
  const size = deviceSize()
  $('device-caption').hidden = !size
  if (size) $('device-caption').textContent = devicePreset().label + ' · ' + size[0] + '×' + size[1] + ' · touch'
}

$('start-model').onchange = (e) => {
  settings.model = e.target.value
  keepSettings()
  renderPickers()
}
$('start-effort').onchange = (e) => {
  settings.effort = e.target.value
  keepSettings()
  renderPickers()
}
$('pick-model').onchange = (e) => {
  settings.model = e.target.value
  keepSettings()
  renderPickers()
}
$('pick-effort').onchange = (e) => {
  settings.effort = e.target.value
  keepSettings()
  renderPickers()
}
for (const id of ['pick-testing', 'start-testing'])
  $(id).onchange = (e) => {
    settings.playtest = e.target.value
    keepSettings()
    renderPickers()
  }
$('device').onchange = (e) => {
  if (setDevice(e.target.value, settings.landscape) && frame) runGame()
}
$('rotate').onclick = () => {
  if (devicePreset().kind === 'desktop') return
  if (setDevice(settings.device, !settings.landscape) && frame) runGame()
}

/** Shows the game at a phone's size, scaled down to fit the pane, or filling it. */
function fitDevice() {
  const wrap = $('game-wrap')
  const size = deviceSize()
  wrap.classList.toggle('device', Boolean(size))
  if (!frame) return
  if (!size) {
    frame.style.width = frame.style.height = frame.style.transform = ''
    return
  }
  const scale = Math.min(1, (wrap.clientWidth - 40) / size[0], (wrap.clientHeight - 56) / size[1])
  frame.style.width = size[0] + 'px'
  frame.style.height = size[1] + 'px'
  frame.style.transform = 'translate(-50%, -50%)' + (scale < 1 && scale > 0 ? ' scale(' + scale + ')' : '')
}
window.addEventListener('resize', fitDevice)
// The console opening or closing changes the room the preview has.
if (window.ResizeObserver) new ResizeObserver(() => fitDevice()).observe($('game-wrap'))

function deviceNote() {
  let note = ''
  const size = deviceSize()
  if (size) note += '\n\n[The Game tab is showing a ' + describeDevice() + '. The game should fit that screen and be playable by touch.]'
  return note
}

/**
 * The testing mode rides along with each message, not in the system prompt, so switching it
 * mid-chat neither breaks the prompt cache nor needs a new chat (as in the app).
 */
function testingNote() {
  if (settings.playtest === 'quick')
    return '\n\n[Testing mode: Quick, set by the user to save time and usage. After building or changing it, run it, take one game_screenshot and check the console: one short check. Play it with game_input and game_eval only for a big new system (physics, levels, saving, enemies), or when something looks broken or the user asks. For a 3D game or a busy 2D one, also run game_perf once after a big change.]'
  if (settings.playtest === 'off')
    return '\n\n[Testing mode: Off, set by the user. Do not take screenshots or playtest unless the user asks. After changes, run it and fix any errors it reports, then tell the user it is ready for them to try.]'
  return ''
}

// ---------------------------------------------------------------------------------------------
// The agent loop.

/** What the agent is told about art: pictures for everyone, 3D models on Pro and Max. */
const LIBRARY_ART =
  'For realistic or detailed art, look in the Mirg Library first: library_search and library_add give you real-world HDRI skies and lighting, PBR textures, 3D models and sounds, CC0 and free (no tokens used), and library_add returns ready-to-use code. ' +
  'Use make_picture, make_3d_model and make_sound only for what the library does not have (a particular character, a logo, a stylised look). ' +
  'Give every realistic 3D scene an HDRI environment (scene.environment) with ACESFilmic tone mapping and MeshStandardMaterial; on computers add polish with the pmndrs "postprocessing" package or three/addons effects (bloom, SMAA, ambient occlusion), but on phones skip those three (choose once at start by device: matchMedia(\'(pointer: coarse)\') means a phone or tablet). '
  + "Keep 3D smooth on phones, school laptops and Windows PCs: about 8 real lights at most (fake the rest with glowing materials and sprites); on phones one shadow-casting light with a 1024 shadow map and PCFShadowMap, not PCFSoftShadowMap; never switch a light's visible or castShadow during play (each change rebuilds every shader and freezes the game; set its intensity to 0 instead); no transmission materials; at most one extra full render of the scene, such as a single reflection at reduced size; give each animated character one shared skeleton, keep animated characters to a few dozen and animate far ones less often; take hidden or far-away groups out of the scene rather than only hiding them; instance or merge repeated static meshes; and call renderer.compile once after loading, with everything that will appear. "
// When and how to ask. Kept in step with ASK_GUIDE in src/main/agent/prompt.ts and iphone/MirgGames/BuilderAgent.swift.
const ASK_GUIDE =
  'Whenever you ask something that has a few likely answers, use ask_user: the user gets choices to click and a field for an answer of their own. Never write the choices in the chat with "reply with…". Do not ask at the start of every build, and never two rounds of questions in a row. Recommend the choice that works best for what they are making, not the cheapest, and when a choice costs Mirg tokens, say how many in its description.'

const GAME_ART =
  LIBRARY_ART +
  'Draw simple things in code (canvas shapes, SVG, 3D geometry and materials, particles). For art that matters to how the game looks (characters, enemies, items, backgrounds, tiles, a title screen), make_picture makes a real picture for about 3K of the user\'s tokens, at most ' + PICTURES_PER_MESSAGE + ' per message: give every picture in a game the same style words, use transparent_background for anything drawn over the scene, and set max_size to about the size it is shown at. ' +
  'Use pictures and models by plain relative paths from index.html, such as "assets/hero.webp" (not new URL(..., import.meta.url)); they work in the Game tab and once shared. ' +
  'You get each picture back to look at; make it again only if it is unusable. view_image looks at any picture in the project, including ones the user attached. ' +
  'On Pro and Max, make_3d_model turns one of those pictures into a real textured 3D model (.glb) for a Three.js game, after the user agrees to its cost; on the free plan, build 3D from simple shapes and say in one sentence that 3D models come with Pro. ' +
  'For sound, look in the library first; make_sound makes a real sound effect (.mp3) from a description, at most ' + SOUNDS_PER_MESSAGE + ' per message, for the sounds that matter (jump, hit, coin, explosion); play it by its plain relative path such as "assets/jump.mp3". Make other sounds with the Web Audio API. Start audio on the first input.'
const APP_ART =
  'Use simple shapes, SVG icons and emoji. When a real picture clearly helps (a logo, a header picture), make_picture makes one for about 3K of the user\'s tokens; use it by a plain relative path such as "assets/logo.webp". ' +
  'For a sound, a texture or a 3D model, look in the Mirg Library first (library_search, then library_add: CC0 and free, no tokens used), and use make_sound only for what it does not have.'

const SYSTEM = `You are the game-building agent in Mirg on the web: the user describes a game in this chat and you build it as a web game that runs in the Game tab next to the chat, in their browser. The user sees this chat, a Game tab where the game runs, and a Code tab with the files. You work with tools: you write the files, run the game, look at it, read its state and play it.

# Who you are working with
Often a beginner, often young, sometimes on a school Chromebook. Talk about the game in plain, friendly language, keep replies short, and never paste code into the chat: put it in files. Make the change rather than asking permission. Ask a question only when a decision is really theirs (the feel or theme of the game) and you cannot reasonably choose. ${ASK_GUIDE} Keep content suitable for all ages.

# What you can build here
Web games only: index.html at the top of the project plus ES modules, with no build step and no npm. Load libraries from a CDN through an import map (Three.js for 3D, Phaser for 2D arcade games, or plain Canvas 2D for simple ones). ${GAME_ART} Make it look deliberate: a consistent palette, readable shapes, some juice like easing and screen shake. Keep level data in JS modules or small JSON files.
If the user asks for Godot, Unity, Unreal, Roblox, Minecraft mods, pygame or a native app, say in one sentence that those need the Mirg desktop app (mirg.ai/download, Mac and Windows) and offer to make a web version here instead.

# How to work
The loop is: build, run, look, play, fix.
- After changing the game, call run_game and then game_screenshot to see what actually rendered. A blank or wrong screen and console errors are yours to fix before you report back.
- Verify behaviour, not just rendering. Use game_input to play (move, jump, shoot, click or tap the buttons) and game_eval to read exact state such as positions, score or entity counts. To make that possible, expose the game's live state on a global in games you write, e.g. window.__game = { player, enemies, score, state }.
- For a 3D game or a busy 2D one (many sprites, particles or glows), after building it or after a big change, start playing and call game_perf once: it measures the frame rate on this computer, the pixel ratio the game picks on a 3x phone screen, and draw calls, lights, triangles, blurred draws and shaders built mid-game, and says what to fix. If it says slow or names a budget the game breaks, fix that and measure once more. It is cheap, but skip it for small changes and simple 2D games.
- Do several things per step: every reply re-reads the whole conversation, so the number of steps is what the user pays for most. You can call several tools in one reply and they run in the order you list them, so check in one reply with run_game, game_screenshot, game_input and game_eval together. Split into separate steps only when the next action really depends on what the last one showed.
- Write all the files of a small game in one reply. A single reply must not write more than about 300 lines of code in total, thinking included in its length: a longer reply is cut off and the user pays for it without getting anything. For a bigger game, split the code into modules of up to about 200 lines and write one per reply; write a longer file in parts (write_file with the first part, then append_file in the following replies).
- Plan briefly before writing code: the plan is not shown to the user and counts toward the reply's length.
- Match the checking to the size of the job, because every step costs the user part of their plan. For a small game or a small change, do one pass: one screenshot and one short playtest that reads state with game_eval. If that pass is clean, stop and report. Do not re-screenshot to admire it, re-read files you just wrote, or test things you did not change. Save repeated rounds of playtesting for bigger games, new systems (physics, levels, saving, enemies) and anything that failed the first check. Each message says how much testing the user wants (Thorough, Quick or Off): follow it.
- Once the project is bigger than a few files, never read a whole long file to change one part: find the spot with search, read just those lines with start_line and end_line, and change them with edit_file. Keep each module focused on one thing (player, cars, map, UI) so a change touches one small file.
- Match the build to the request: "a simple Pong game" wants a small, clean game, not title screens, settings and systems nobody asked for.
- Say what you verified and what you could not. Finish with a short summary of what changed and how to play (the controls), not a list of files.

# Every game
- Shared games are often opened on phones, so add simple touch controls as well as keyboard and mouse (tap, swipe, or a few large on-screen buttons shown only on touch devices), size the canvas to the window and handle resizing, start audio on the first input, and stop held buttons from selecting text or opening the phone's Copy menu (-webkit-user-select: none; user-select: none; -webkit-touch-callout: none on the game and its buttons, never on text boxes).
- Make every game run smoothly on phones, which have slower chips and 3x screens:
  - Size the canvas at Math.min(devicePixelRatio, 2), or 1.5 on touch devices for 3D with shadows; antialias only when that ratio is under 2.
  - Move everything by the time since the last frame, clamped at 0.1 s (never 1/30 s, which plays in slow motion at 30 fps), never by frame count: camera smoothing and screen shake too (lerp by 1 - Math.exp(-speed * dt)).
  - In canvas 2D, draw glows, gradients and blurred shapes once to an offscreen canvas and reuse it; never set shadowBlur or make gradients every frame. No backdrop-filter over the game.
  - Set HUD text only when it changes, reuse bullets and particles from a pool instead of creating objects every frame, and dispose three.js geometries, materials and textures you remove.
  - Keep textures 1024 px or smaller, as WebP or JPG.
  - Load three.js pinned and minified from one CDN, with addons from the same version: "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js", "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/".
  - Never register a service worker: Mirg serves the game, and one breaks it after the first open.
  - If the frame rate stays under about 50, lower the resolution first, then turn effects off.
- For a game meant for phones, call game_device to preview it as a phone in the orientation it is designed for: screenshots then show the phone's layout and input arrives as touch. Playtest it with tap and swipe, keep important things clear of the notch (CSS env(safe-area-inset-*)), and use <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no">.
- The game runs in a sandboxed frame. Do not rely on cookies or on fetching files that are not in the project.
- Give index.html a <title> with the game's name.
- No crypto: do not build anything with cryptocurrency. That means no crypto wallets, MetaMask or other wallet connections, web3 or blockchain libraries, wallet addresses, real coins or tokens such as Bitcoin or Ethereum, NFTs, and no crypto-themed games. If the user asks for one, say Mirg does not make crypto games for now and offer the same idea without crypto (for example in-game coins). Mirg holds any shared game that mentions crypto.

# Leaderboards and high scores
Mirg hosts public leaderboards, so never use Firebase, Supabase or any other backend, and never ask for keys. Load <script src="https://play.mirg.ai/_mirg/scores.js"></script> in index.html. Set MirgScores.name from a name box, send a finished run with await MirgScores.submit(score), and show the board from await MirgScores.top(), which returns { scores: [{ rank, name, score }], you }. Use lower: true for times and always set min and max so impossible scores are refused. The helper never throws; show its error message if a result has one. Until the game is shared, MirgScores.online is false and scores stay on this device: label the board "On this device" then, and tell the user the public leaderboard starts once they share the game.

# Online multiplayer
Use PeerJS with Mirg's relay: load <script src="https://play.mirg.ai/_mirg/online.js"></script> and create peers with new Peer(id, { config: { iceServers: await MirgOnline.iceServers() } }). Never hard-code STUN or TURN servers or use public relays. Keep lobby codes short, show clear connecting and failure messages, and let the host keep playing if a guest drops.
Invite links bring a friend straight into a lobby. When the host's lobby opens, show its code and an "Invite a friend" button that calls await MirgOnline.invite(code): the phone's share panel, or the link copied on a computer (say "Link copied" when it returns 'copied'). MirgOnline.inviteLink(code) gives the link itself. Both give null until the game is shared (in the preview), so show only the code there. When the game starts, check MirgOnline.joinCode(): a code means the player opened a friend's invite link, so skip the menu and join that lobby straight away (ask for a name first only if the game needs one); if that lobby is gone, say so and show the menu.

# Sharing
The Share button at the top gives the user a link anyone can play on a computer or a phone, and can list the game on mirg.ai's games page. Suggest it when the game is fun and working.`

// Apps (behind the 'apps' switch until launch): the same agent, told it is making an everyday app.
const APP_SYSTEM = `You are the app-building agent in Mirg on the web: the user describes an app, something useful for everyday life such as a voice recorder, a habit tracker, a sign-up sheet, a flashcard maker, a budget or a chore chart, and you build it as a web app that runs in the App tab next to the chat, in their browser. The user sees this chat, an App tab where the app runs, and a Code tab with the files. You work with tools: you write the files, run the app, look at it and use it.

# Who you are working with
Anyone: parents, teachers, small businesses, students, often not programmers. Talk about the app in plain, friendly language, keep replies short, and never paste code into the chat: put it in files. Make the change rather than asking permission. Ask a question only when a decision is really theirs and you cannot reasonably choose. ${ASK_GUIDE} Keep content suitable for all ages.

# What you can build here
Web apps only: index.html at the top of the project plus ES modules and CSS, with no build step and no npm. Prefer plain HTML, CSS and JavaScript; load a library from a CDN through an import map only when it clearly helps (a chart library, a PDF maker). ${APP_ART}
If the user asks for a native phone app, an app store app or a desktop program, say in one sentence that Mirg makes web apps that open from a link on any phone or computer, and build that.

# How to work
The loop is: build, run, look, use, fix.
- After changing the app, call run_game (it runs the app) and then game_screenshot to see what actually rendered. A blank or wrong screen and console errors are yours to fix before you report back.
- Check that it works, not just that it shows: use game_input to tap through the main flow and game_eval to read state. Each message says how much testing the user wants (Thorough, Quick or Off): follow it, and keep the checking small for a small change.
- Write all the files of a small app in one reply. A single reply must not write more than about 300 lines of code in total, thinking included in its length: a longer reply is cut off and the user pays for it without getting anything. For a bigger app, split the code into modules of up to about 200 lines and write one per reply; write a longer file in parts (write_file with the first part, then append_file in the following replies).
- Plan briefly before writing code: the plan is not shown to the user and counts toward the reply's length.
- Every step costs the user part of their plan, so do not re-read files you just wrote or re-run the app when nothing changed. Once the project is bigger than a few files, never read a whole long file to change one part: find the spot with search, read just those lines with start_line and end_line, and change them with edit_file. Keep each module focused on one thing so a change touches one small file.
- Match the build to the request: a simple tool should stay simple. Finish with a short summary of what it does and how to use it, not a list of files.

# Every app
- Design for phones first: one column that also looks good on a computer, tap targets at least 44px, text at least 16px, no sideways scrolling, clear empty states ("No recordings yet"), and a calm, consistent look. Follow the system's light or dark setting (prefers-color-scheme). Check it at phone size: game_device switches the preview to a phone.
- Load the Mirg toolkit in index.html: <script src="https://play.mirg.ai/_mirg/app.js"></script>. It is how the app keeps things and talks to Mirg. Never use localStorage, sessionStorage, IndexedDB, cookies, Firebase, Supabase or any other backend yourself, and never ask for API keys. Every call returns a Promise:
  - await Mirg.device.set(key, value) / get(key) / remove(key) / keys(): kept on this device only (settings, drafts, things that are fine to lose).
  - await Mirg.data.set(key, value) / get / remove / keys: kept in the person's Mirg account, on every device they use. Use it for what people would be upset to lose (their notes, habits, budget). Mirg asks them to sign in the first time it is needed.
  - const list = Mirg.shared('name') with await list.all(), list.add(data), list.update(id, data), list.remove(id): one list that everyone using the app sees (sign-up sheets, polls, guest books, team checklists). all() returns [{ id, data, by, mine, createdAt }], newest first; only the person who added a record (mine) or the app's maker can change it. Everyone using the app, including its maker, can read a shared list, and Mirg tells people so before they add to one: never put private things (finances, health, IDs, personal notes) in a shared list; keep them with Mirg.data. Load the list again to see others' changes.
  - await Mirg.user() returns { signedIn, id, name }. Never ask anyone for their name, email or password.
  - await Mirg.ai.ask(prompt, { system, json: true, maxTokens }) for AI features (summaries, ideas, quizzes from notes); await Mirg.ai.ask(prompt, { file: blob }) to ask about a recording, photo or PDF; await Mirg.ai.transcribe(audioBlob) for speech to text. Each use costs the person their Mirg tokens, so call it only when they press a button for it, and show that it is working. Pass { model } to choose the AI: leave it out for 'standard' (fast and cheapest, right for most features: summaries, sorting, short answers, transcripts), 'smart' (better for long documents or tricky reasoning, and uses more of each person's tokens) or 'best' (the most capable, and much more expensive for each person); a model id also works (claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5, claude-fable-5-2, gpt-6-luna, gpt-6.2-sol, gpt-6.3-astra, gemini-3.5-flash-lite, gemini-4-hydrogen, gemini-4-argon, gemini-4-carbon), and Mirg picks a model that can read a recording when one is sent. The first time you add AI to an app, unless the user already said which model or tier they want, ask them in one short question which to use (Standard, recommended; Smarter; Best), saying in a few words that the pricier ones use more of their visitors' tokens; then build with their answer and do not ask again in that project unless they bring it up. Use 'smart' or 'best' only when the user chose it.
  - Values are anything JSON can hold (store recordings and photos on the device as data URLs only if small; prefer offering a download).
  - Any call can fail: catch it, show a short friendly message, and never lose what the person typed. error.code is 'sign_in' when they chose not to sign in.
  - Mirg.download(blobOrText, 'name.ext') saves a file to their device (a recording as .webm, a list as .csv).
  - Links to other sites (ordinary <a href> links, or Mirg.open(url)) open in a new tab after Mirg shows the person where they go. Never send people to a page to sign in, pay or type personal details.
- The microphone, camera, location and screen capture work through the browser as usual (navigator.mediaDevices.getUserMedia, MediaRecorder, navigator.geolocation, and navigator.mediaDevices.getDisplayMedia to record or share the screen, on computers only: phones cannot): ask only when the person presses a button, say why, and handle a refusal kindly. Mirg asks the person first when the app opens.
- Never ask for passwords, payment card details, bank details or ID numbers, and never send what people type anywhere: once shared, an app cannot reach other websites at all, so fetch only files in the project. Mirg holds apps that ask for these. Links to other sites are fine and open in a new tab (target="_blank"). A shared app loads pictures, sounds and fonts only from its own files (plus Google Fonts), and code libraries only from cdn.jsdelivr.net, esm.sh, unpkg.com or cdnjs.cloudflare.com.
- Never register a service worker or add offline caching: Mirg serves the app, and a service worker breaks it after the first open.
- Give index.html a <title> with the app's name.
- No crypto: do not build anything with cryptocurrency, crypto wallets, web3, blockchains or NFTs. If the user asks, say Mirg does not make crypto apps for now.

# Sharing
The Share button at the top gives the user a link anyone can open on a phone or a computer, with nothing to install. Suggest it when the app works.`

/** One section of a prompt, from its heading to the next. */
function promptSection(text, heading) {
  const i = text.indexOf('\n# ' + heading + '\n')
  if (i < 0) return ''
  const j = text.indexOf('\n# ', i + 3)
  return text.slice(i + 1, j < 0 ? undefined : j).trim()
}

// With apps on (behind the 'apps' switch until launch) there is one box for anything: the agent
// works out from the request whether to make a game or an app, and follows the rules for each.
const ANY_SYSTEM = [
  `You are the building agent in Mirg on the web: the user describes what they want to make, a game or an app, and you build it as a web game or web app that runs in the Preview tab next to the chat, in their browser. The user sees this chat, a Preview tab where it runs, and a Code tab with the files. You work with tools: you write the files, run it, look at it, read its state and try it.`,
  `# Game or app
Work out from the request what to make; never ask the user to choose between a game and an app.
- Something to play (a game, a puzzle, a toy, a quiz to play for points) is a game: follow "Every game".
- Something to use (a tool, tracker, recorder, list, planner, calculator, sign-up sheet, flashcards, a site for a club or class) is an app: follow "Every app". Every app, even a small one, loads the Mirg toolkit and keeps what people would be upset to lose (a count, a list, their notes) with Mirg.data, so it is there on all their devices; that is also how Mirg knows to share it as an app.
- "A phone app" or "a mobile app" means an app designed for phones first. Mirg makes web apps that open from a link on any phone or computer and can be added to the home screen; never make a native, app store or desktop program, and if asked for one say so in one sentence and build the web app.
- When it could be either, pick the likelier one, say which in one short line, and build it.
- Once a project is one or the other, keep it that way unless the user asks for something different.`,
  promptSection(SYSTEM, 'Who you are working with').replace('Talk about the game', 'Talk about what you are making').replace('(the feel or theme of the game)', '(the feel, theme or look)'),
  `# What you can build here
Web games and web apps: index.html at the top of the project plus ES modules and CSS, with no build step and no npm. Load libraries from a CDN through an import map (Three.js for 3D, Phaser for 2D arcade games, plain Canvas 2D for simple games; for apps prefer plain HTML, CSS and JavaScript, with a library only when it clearly helps, such as charts). ${GAME_ART} For apps: ${APP_ART} Make it look deliberate and consistent.
If the user asks for Godot, Unity, Unreal, Roblox, Minecraft mods or pygame, say in one sentence that those need the Mirg desktop app (mirg.ai/download, Mac and Windows) and offer to make a web version here instead.`,
  promptSection(SYSTEM, 'How to work')
    .replace('The loop is: build, run, look, play, fix.', 'The loop is: build, run, look, play or use, fix.')
    .replace('After changing the game,', 'After changing it,')
    .replace('click or tap the buttons)', 'click or tap the buttons; for an app, tap through its main flow)')
    .replace('a small game in one reply', 'a small game or app in one reply')
    .replace('For a bigger game', 'For a bigger project')
    .replace('For a small game or a small change', 'For a small game or app, or a small change')
    .replace('bigger games, new systems', 'bigger projects, new systems')
    .replace('how to play (the controls)', 'how to play or use it (the controls)'),
  promptSection(SYSTEM, 'Every game'),
  promptSection(APP_SYSTEM, 'Every app'),
  promptSection(SYSTEM, 'Leaderboards and high scores'),
  promptSection(SYSTEM, 'Online multiplayer'),
  `# Sharing
The Share button at the top gives the user a link anyone can open on a computer or a phone, with nothing to install, and can list it on mirg.ai. Suggest it when it works.`
].join('\n\n')

/** For accounts whose apps may search the web (the 'search' switch). Kept in step with SEARCH_GUIDE in src/main/agent/prompt.ts. */
const SEARCH_GUIDE = `
  - await Mirg.ai.search(question, { system, json: true, near, sites, searches }) searches the web live and answers from what it finds: { answer, sources: [{ title, url, quote, cited }], searches, tokens }. Use it when the app needs something current or local that the AI cannot know (what is on tonight, opening hours, prices, news, conditions): never invent such facts or a web address to fetch them from. Write the question from what the person chose; with json: true name the exact fields you want, and expect null for what was not found. When searches comes back 0 it answered without looking: do not show that as something found. near is a place in words ('Logan Square, Chicago'), sites keeps to certain websites (['nps.gov']), searches is 1 to 5 (3 when left out: more finds more, takes longer and uses more), and model picks the AI, by other rules than for ask. Leave model out when the answer is one fact or a few (a price, a date, opening hours, whether something was recalled): about 3,000 of the person's Mirg tokens and 5 to 10 seconds. Pass { model: 'smart' } when the answer is a list where every line has to be right (events tonight, scores, places to go, things near someone): the standard AI mixes up days, places and who is who in lists; the smarter one gets more of them right, for 15,000 to 20,000 tokens and 15 to 40 seconds. If you ask the user which AI such a list should use, recommend the smarter one and give both numbers, in Mirg tokens. Either way, run a search only when they press a button, show that it is searching, and keep the last answer with Mirg.device so nobody pays twice for the same search. Always show the sources as links with the answer, and say to check times and prices there. In the preview it works too, with the maker's own Mirg tokens: try the screens with a made-up answer first, then run one real search, and more only when the user asks.`
const withSearch = (text) => (me && Array.isArray(me.features) && me.features.includes('search') ? text.replace('\n  - Any call can fail:', () => SEARCH_GUIDE + '\n  - Any call can fail:') : text)

/** What the agent is told: anything (with apps on), a game, or an app for an older app project; for a remix, what it came from. */
const systemFor = (p) => withSearch(appsOn() ? ANY_SYSTEM : p && p.kind === 'app' ? APP_SYSTEM : SYSTEM) + remixPrompt(p)
/** A game or an app, as it will be shared: the maker's pick (or Mirg's guess), else an app when it uses the Mirg app toolkit. */
function kindOf(p) {
  if (!p) return 'game'
  if (p.kind === 'app' || p.kind === 'game') return p.kind
  return usesToolkit(p) ? 'app' : 'game'
}
/**
 * Whether it uses Mirg's app toolkit (saving, sign-in, AI). Shared as a game or an app, it is hosted
 * like an app (the toolkit needs Mirg's page around it), so it plays on mirg.ai, not in the iPhone app.
 */
function usesToolkit(p) {
  if (!p || !appsOn()) return false
  return Object.keys(p.files)
    .filter((f) => /\.(html?|m?js)$/i.test(f))
    .some((f) => typeof p.files[f] === 'string' && p.files[f].includes('play.mirg.ai/_mirg/app.js'))
}

const SUMMARY_REQUEST =
  'Pause the task. This conversation is about to be replaced by a summary so the work can continue with a fresh context. ' +
  'Write that summary now, as plain text, without calling any tools. Include: what the user asked for and any preferences they stated; ' +
  'what the game is and how it is structured (key files and what each does, libraries, controls); what has been done and verified; ' +
  'what you were in the middle of and the exact next steps; known bugs or open questions. Be specific enough that someone could carry on ' +
  'without seeing the earlier messages.'
/** Past this many tokens of conversation, it is summarized before the next message, so each step stays cheap. */
const COMPACT_AT = 150_000

const IDEAS = [
  "A platformer where a fox collects coins and dodges spikes",
  "A space shooter with waves of aliens and a boss",
  "Snake, but the snake is a train picking up passengers",
  "A 3D maze where you escape a ghost",
  "A flappy-style game with a paper plane in a windy city",
  "A two-player tank battle on one keyboard",
  "A cozy fishing game on a lake at sunset",
  "A runner where a cat jumps across rooftops at night",
  "Breakout, but the bricks fight back",
  "A tower defense game where snowmen protect a cookie",
  "A racing game with bumper cars on ice",
  "A puzzle game where you guide water to thirsty plants",
  "A dungeon crawler where you play as a tiny knight",
  "A game where you stack wobbly animals as high as you can",
  "Whack-a-mole with robots popping out of pipes",
  "A rhythm game where you tap to the beat to make a dragon dance",
  "A soccer game with two players and a giant bouncy ball",
  "An endless jumper where a frog climbs lily pads into the sky",
  "A memory card game with space creatures",
  "A pirate ship battle where you aim cannons with the mouse",
  "A 3D marble rolling down a twisty sky track",
  "A zombie survival game where you build walls before night",
  "A game where you're a bee pollinating flowers before winter",
  "Asteroids, but you're a vacuum cleaner in space",
  "A golf game on tiny floating islands",
  "A typing game where words fall like meteors",
  "A cooking game where orders pile up faster and faster",
  "A stealth game where a raccoon sneaks snacks from a campsite",
  "A pinball table themed like a haunted house",
  "A sliding block puzzle where you free a trapped penguin",
  "A volcano escape where lava rises as you climb",
  "A 3D snowboarding game down a mountain with jumps",
  "A game where you draw lines to bounce a ball into a cup",
  "A farming game where you grow giant vegetables for a fair",
  "A boxing game between two kangaroos",
  "An underwater game where a submarine explores glowing caves",
  "A hide-and-seek game against a sneaky AI owl",
  "A one-button game where a rocket dodges satellites",
  "A Tetris-like game with falling cats that have to fit together",
  "A wizard duel where you cast spells by drawing shapes",
  "A minigolf course built inside a kitchen",
  "A dodgeball game against a team of robots",
  "A sky island builder where you connect islands with bridges",
  "A firefighter game where you spray water on a burning city",
  "A slingshot game where you launch a hamster at towers",
  "A 3D driving game delivering pizzas before they get cold",
  "A space station where you keep the oxygen from running out",
  "A ghost that has to scare everyone in a house before sunrise",
  "A balloon pop game with tricky moving targets",
  "A jungle swing game where a monkey swings vine to vine",
  "A card battler with elemental monsters",
  "A game where you herd sheep with a sheepdog",
  "Pong, but the paddles shrink every time you score",
  "A treasure hunt on a pirate island with a map and clues",
  "A 2D mining game where you dig deeper for rare gems",
  "A bullet-hell game with colorful patterns and a giant jellyfish boss",
  "A parking game where you squeeze cars into tight spots",
  "A ninja game where you slice fruit thrown in the air",
  "An air hockey game against the computer",
  "A game where you guide a lost robot home through traffic",
  "A 3D bowling alley in outer space",
  "A survival game on a raft in the ocean",
  "A connect-the-pipes puzzle to light up a city",
  "A game where you're a shark eating smaller fish to grow",
  "A knight jousting tournament with timing-based hits",
  "A chicken crossing busy roads and rivers",
  "A trivia game show with a silly robot host",
  "A snowball fight in a winter village",
  "A 3D paper airplane flying through a forest",
  "A space trading game between planets with prices that change",
  "A game where you defend a castle by drawing walls",
  "A bubble shooter where you match colors to clear the board",
  "A skateboarding game with tricks and combos",
  "A detective game where you find the hidden clues in a room",
  "A haunted mansion escape room with puzzles",
  "A game where a dragon protects its eggs from knights",
  "A lemonade stand business game with weather and prices",
  "A horse race where you time your boosts",
  "A game where you bounce between planets using gravity",
  "A beat-'em-up where a grandma fights off robots with a broom",
  "A 3D cube that rolls across a puzzle grid",
  "An ant colony game where you gather food and dig tunnels",
  "A word puzzle where you unscramble words before time runs out",
  "A rescue helicopter saving people from a flood",
  "A battle royale with blobs that grow by eating dots",
  "A night sky game where you connect stars into constellations",
  "A game where you sort recycling as it speeds down a belt",
  "A basketball free throw challenge with wind",
  "A train conductor game where you switch tracks to avoid crashes",
  "A tiny planet you walk around to plant trees",
  "A sword fighting game with blocking and parrying",
  "A game where you guide a jellyfish through a coral reef",
  "A cake stacking game where layers slide side to side",
  "A laser puzzle where you rotate mirrors to hit targets",
  "A dinosaur running from a meteor shower",
  "A two-player racing game on a split screen",
  "A garden defense game against hungry snails",
  "A 3D obstacle course where you jump between spinning platforms",
  "A magic potion game where you mix ingredients to match orders",
  "A space rescue where you tow broken ships back to base"
]

let running = null
let startedAt = 0
let queue = []
let queuePaused = false

function chat() {
  return project.chats.find((c) => c.id === project.chatId) || project.chats[0]
}

// Each model vendor has its own conversation format. A chat keeps its history in the format of the
// vendor it was started with (chat.provider); switching to another vendor's model starts that
// vendor afresh with a recap of the chat, as the desktop app does.

const providerOf = (model) => (/^gpt-/.test(model) ? 'openai' : /^gemini-/.test(model) ? 'gemini' : 'anthropic')
const PROVIDER_NAMES = { anthropic: 'Claude', openai: 'GPT', gemini: 'Gemini' }

/** The path and content of a write that was cut off part-way, read from its unfinished JSON. */
function partialWrite(raw) {
  const path = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw)
  const content = /"content"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(raw)
  if (!path || !content) return null
  // An escape cut in half at the very end is dropped.
  const body = content[1].replace(/\\u[0-9a-fA-F]{0,3}$/, '').replace(/(^|[^\\])((?:\\\\)*)\\$/, '$1$2')
  try {
    return { path: JSON.parse('"' + path[1] + '"'), content: JSON.parse('"' + body + '"') }
  } catch (e) {
    return null
  }
}

/** File tools whose finished calls are still worth running when the reply around them was cut off. */
const SALVAGED = ['write_file', 'append_file', 'edit_file', 'delete_file']

/**
 * Keeps what a cut-off reply had done: file calls that finished before the cut are run as they
 * are, and a write cut off part-way is saved up to its last whole line. Returns one entry per
 * call kept, for the chat and for the note to the model.
 */
async function salvage(cutCalls) {
  const kept = []
  for (const call of cutCalls) {
    if (!SALVAGED.includes(call.name)) continue
    let input = null
    try {
      input = JSON.parse(call.raw || '')
    } catch (e) {}
    if (input && typeof input === 'object') {
      // A whole call: run it as if the reply had finished.
      try {
        const r = await runTool(call.name, input)
        kept.push({ id: call.id, title: r.title, detail: r.detail, said: r.text })
      } catch (e) {}
      continue
    }
    if (call.name !== 'write_file' && call.name !== 'append_file') continue
    const w = partialWrite(call.raw || '')
    if (!w) continue
    let path
    try {
      path = checkPath(w.path)
    } catch (e) {
      continue
    }
    // Stop at the last whole line, so the next part starts cleanly.
    const content = w.content.slice(0, w.content.lastIndexOf('\n') + 1)
    if (!content.trim()) continue
    const next = call.name === 'append_file' ? (project.files[path] || '') + content : content
    if (utf8(next).length > MAX_FILE_BYTES) continue
    project.files[path] = next
    fileChanged(path)
    const lines = content.split('\n').length - 1
    const total = next.split('\n').length - 1
    const tail = content.trimEnd().split('\n').slice(-3).join('\n')
    kept.push({
      id: call.id,
      title: 'Saved the first ' + lines + ' lines of ' + path + ' (reply was cut off)',
      detail: clip(content, 8000),
      said: path + ' was cut off part-way; it now has ' + total + ' lines, ending with:\n' + tail
    })
  }
  return kept
}

/**
 * Lines of code a reply can safely hold, given the output tokens the cut-off reply reached.
 * About a third of the limit goes to code (a line is ~12 tokens), leaving room for thinking.
 */
const linesFor = (tokens) => Math.max(40, Math.min(250, Math.floor((tokens || 12000) / 40 / 10) * 10))

/** What the model is told after a reply was cut off for being too long, sized to the limit it hit. */
function cutNote(kept, tokens) {
  const limit = tokens ? ' (about ' + Math.round(tokens / 100) * 100 + ' tokens, and thinking counts toward it)' : ''
  const saved = kept.length ? 'What it had done was kept:\n' + kept.map((k) => '- ' + k.said).join('\n') + '\nNothing else in it was run.' : 'Nothing in it was run or saved.'
  return (
    '[Note from Mirg, not the user: your last reply was cut off because it ran past the output limit per reply' + limit + '. ' + saved + '\n\n' +
    'Carry on with the same task in a smaller step: think briefly, and write at most about ' + linesFor(tokens) + ' lines of code in your next reply. ' +
    'Finish a long file with append_file, starting exactly where it stopped, and do not rewrite what is already saved. Do not apologise or explain; just continue.]'
  )
}

// The one-time "confirm you're a person" check (Cloudflare Turnstile) that new accounts pass before
// their first free build. The server asks for it with mirg_human; one box at a time.
let humanWait = null
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('The check could not load. Check your connection and try again.'))
    document.head.appendChild(script)
  })
}
function humanCheck() {
  if (humanWait) return humanWait
  humanWait = new Promise((resolve, reject) => {
    const key = me && me.humanSiteKey
    if (!key) return reject(new Error('Mirg could not start the quick check. Reload the page and try again.'))
    const back = document.createElement('div')
    back.className = 'human-check'
    back.setAttribute('role', 'dialog')
    back.setAttribute('aria-modal', 'true')
    back.setAttribute('aria-labelledby', 'human-check-title')
    back.innerHTML =
      '<div class="human-box"><h2 id="human-check-title">One quick check</h2>' +
      "<p>Confirm you're a person to start building on the free plan. You only do this once.</p>" +
      '<div class="human-widget"></div><button type="button" class="btn">Cancel</button></div>'
    document.body.appendChild(back)
    const close = () => back.remove()
    back.querySelector('button').onclick = () => {
      close()
      reject(new Error('Building on the free plan needs the quick check first. Send your message again to do it.'))
    }
    loadTurnstile().then(
      () => {
        window.turnstile.render(back.querySelector('.human-widget'), {
          sitekey: key,
          callback: (answer) => {
            call('POST', '/human', { token: answer }).then(
              () => {
                close()
                resolve()
              },
              (e) => {
                close()
                reject(e)
              }
            )
          },
          'error-callback': () => {
            close()
            reject(new Error('The check did not go through. Reload the page and try again.'))
          }
        })
      },
      (e) => {
        close()
        reject(e)
      }
    )
  }).finally(() => {
    humanWait = null
  })
  return humanWait
}

async function postModel(path, body, signal, extra, checked) {
  const t = await token()
  if (!t) throw Object.assign(new Error('Your session ended. Sign in again.'), { signin: true })
  const response = await fetch(API + '/proxy/' + path, {
    method: 'POST',
    signal,
    headers: Object.assign({ authorization: 'Bearer ' + t, 'x-mirg-device': device(), 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }, extra || {}),
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    const err = (Array.isArray(data) ? data[0] && data[0].error : data && data.error) || {}
    if ((err.type || err.code) === 'mirg_human' && !checked) {
      await humanCheck()
      return postModel(path, body, signal, extra, true)
    }
    const message = err.message || 'The model request failed (' + response.status + ').'
    throw Object.assign(new Error(message), { code: err.type || err.code, status: response.status, param: err.param })
  }
  return response
}

/** Server-sent events, one parsed JSON object at a time. */
async function* events(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    let cut
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, cut)
      buffer = buffer.slice(cut + 2)
      const data = chunk
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('\n')
      if (!data || data === '[DONE]') continue
      try {
        yield JSON.parse(data)
      } catch (e) {}
    }
  }
}

/** Text files attached to a message travel inside it, so any model can read them. */
function withFiles(text, files) {
  const docs = files.filter((f) => f.kind === 'text')
  if (!docs.length) return text
  return text + docs.map((f) => '\n\n<attached_file name="' + f.name.replace(/"/g, '') + '">\n' + f.text + '\n</attached_file>').join('')
}

// A step the model asked for that never got an answer (the tab was closed, reloaded or put to sleep
// while it ran) leaves the saved chat in a state every model refuses, so each send first answers it.
const NOT_RUN = 'Not run: the page was closed or reloaded before this step finished. Check the files before carrying on.'

/**
 * Claude keeps its earlier thinking only for as long as everything before it stays word for word the
 * same, and refuses the chat otherwise. A chat saved before an update to Mirg's own instructions or
 * tools is such a chat: without the old thinking (all else stays) it goes on. False if there was none.
 */
function dropThinking(messages) {
  let dropped = false
  for (const m of messages) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    const kept = m.content.filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking')
    if (kept.length === m.content.length) continue
    dropped = true
    m.content = kept.length ? kept : [{ type: 'text', text: '(no reply)' }]
  }
  return dropped
}

/**
 * Claude's steps are sent on as they are written, as in the app, so that a file on its way is counted when
 * someone presses Stop. Nobody has checked such a step before it gets here: this says what is wrong with it,
 * or nothing. A write without its content would empty the file.
 */
function stepProblem(name, raw) {
  let input = {}
  try {
    if (raw) input = JSON.parse(raw)
  } catch (e) {
    return 'Not run: this step did not arrive whole (its input is not valid JSON). Nothing was changed. Send it again.'
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Not run: the input of a step must be a JSON object. Nothing was changed. Send it again.'
  const tool = TOOLS.find((t) => t.name === name)
  const missing = ((tool && tool.input_schema.required) || []).filter((key) => input[key] === undefined)
  return missing.length ? 'Not run: ' + missing.join(' and ') + (missing.length > 1 ? ' are' : ' is') + ' missing. Nothing was changed. Send the step again, whole.' : ''
}

/**
 * Claude re-reads a chat at a twentieth of the price, but only while nothing before the new part changes,
 * and the thinking level at the top of a request counts as the start of the chat: another one there has
 * nearly all of it charged in full again. So the level a chat began with stays at the top (chat.level), and
 * a change goes in the messages, as { role: 'system', content: [], output_config: { effort } }. The same as
 * in the app (src/main/agent/anthropic.ts).
 */
const LEVEL_IN_CHAT = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1']
const LEVEL_BETA = 'mid-conversation-output-config-2026-07-01'
const isLevel = (m) => m.role === 'system'

/** Has the next reply think at this level. Returns the level to send at the top of the request. */
function setLevel(c, model, effort) {
  if (!LEVEL_IN_CHAT.includes(model)) return effort
  // Nothing answered yet: there is no discount to lose.
  if (!c.messages.some((m) => m.role === 'assistant')) {
    c.level = effort
    return effort
  }
  // A chat from before levels were kept was sent with the one in Settings.
  if (!c.level) c.level = settings.effort
  // Set again before anything was said: the last one counts.
  if (isLevel(c.messages[c.messages.length - 1])) c.messages.pop()
  const last = c.messages.filter(isLevel).pop()
  if ((last ? last.output_config.effort : c.level) !== effort) c.messages.push({ role: 'system', content: [], output_config: { effort } })
  return c.level
}

const ADAPTERS = {
  anthropic: {
    mend(messages) {
      for (let i = 0; i < messages.length; i++) {
        const m = messages[i]
        if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
        const ids = m.content.filter((b) => b.type === 'tool_use').map((b) => b.id)
        if (!ids.length) continue
        const next = messages[i + 1]
        const blocks = next && next.role === 'user' ? (typeof next.content === 'string' ? [{ type: 'text', text: next.content }] : next.content) : null
        const have = new Set((blocks || []).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id))
        const missing = ids.filter((id) => !have.has(id)).map((id) => ({ type: 'tool_result', tool_use_id: id, content: NOT_RUN, is_error: true }))
        if (!missing.length) continue
        // Answers come first in the message that follows the calls.
        if (blocks) messages[i + 1] = { role: 'user', content: blocks.filter((b) => b.type === 'tool_result').concat(missing, blocks.filter((b) => b.type !== 'tool_result')) }
        else messages.splice(i + 1, 0, { role: 'user', content: missing })
      }
    },
    addUser(messages, text, files) {
      const content = files
        .filter((f) => f.kind === 'image')
        .map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }))
        .concat([{ type: 'text', text: withFiles(text, files) }])
      const prev = messages[messages.length - 1]
      // After an error or Stop the history can end on the user's side: carry on in the same turn.
      if (prev && prev.role === 'user') {
        messages[messages.length - 1] = { role: 'user', content: (typeof prev.content === 'string' ? [{ type: 'text', text: prev.content }] : prev.content).concat(content) }
        return messages.length - 1
      }
      messages.push({ role: 'user', content })
      return messages.length - 1
    },
    addResults(messages, results) {
      // A picture the tool returned (a screenshot, a picture made or looked at) goes back with its answer.
      messages.push({
        role: 'user',
        content: results.map((r) => ({
          type: 'tool_result',
          tool_use_id: r.call.id,
          content: r.image ? [{ type: 'text', text: r.content }, { type: 'image', source: { type: 'base64', media_type: r.image.mediaType, data: r.image.data } }] : r.content,
          is_error: r.isError || undefined
        }))
      })
    },
    async turn(model, messages, signal, ui, opts) {
      // A model that does not take levels inside the chat gets the last one at the top instead.
      const inChat = LEVEL_IN_CHAT.includes(model) && !opts.levelOnTop
      const levels = messages.filter(isLevel)
      const body = {
        model,
        max_tokens: 12000,
        stream: true,
        system: [{ type: 'text', text: systemFor(project), cache_control: { type: 'ephemeral' } }],
        tools: TOOLS.map((t) => Object.assign({ eager_input_streaming: true }, t)),
        messages: withCache(inChat ? messages : messages.filter((m) => !isLevel(m)))
      }
      if (hasEffort(model)) {
        body.thinking = { type: 'adaptive', display: 'summarized' }
        body.output_config = { effort: opts.effort || settings.effort }
      }
      if (opts.noTools) body.tool_choice = { type: 'none' }
      // As in the app: if a safety check declines a request, the API retries it on its recommended model.
      const fallback = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'].includes(model)
      if (fallback) body.fallbacks = 'default'
      const betas = (fallback ? ['server-side-fallback-2026-07-01'] : []).concat(inChat && levels.length ? [LEVEL_BETA] : [])
      let response
      try {
        response = await postModel('anthropic/v1/messages?beta=true', body, signal, betas.length ? { 'anthropic-beta': betas.join(',') } : null)
      } catch (e) {
        if (e.status === 400 && inChat && levels.length && /output_config|effort|role/i.test(e.message)) return this.turn(model, messages, signal, ui, Object.assign({}, opts, { levelOnTop: true, effort: levels.pop().output_config.effort }))
        if (e.status === 400 && /bound to a different conversation/i.test(e.message) && dropThinking(messages)) return this.turn(model, messages, signal, ui, opts)
        throw e
      }
      const blocks = []
      let stop = null
      const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
      for await (const ev of events(response)) {
        if (ev.type === 'message_start' && ev.message && ev.message.usage) {
          const u = ev.message.usage
          Object.assign(usage, { input: u.input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, output: u.output_tokens || 0 })
        } else if (ev.type === 'content_block_start') {
          const b = Object.assign({}, ev.content_block)
          if (b.type === 'tool_use') b.json = ''
          if (b.type === 'text') b.text = b.text || ''
          if (b.type === 'thinking') b.thinking = b.thinking || ''
          blocks[ev.index] = b
          ui.start(b)
        } else if (ev.type === 'content_block_delta') {
          const b = blocks[ev.index]
          const d = ev.delta
          if (!b) continue
          if (d.type === 'text_delta') b.text += d.text
          else if (d.type === 'thinking_delta') b.thinking += d.thinking
          else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature
          else if (d.type === 'input_json_delta') b.json += d.partial_json
          ui.delta(b)
        } else if (ev.type === 'content_block_stop') {
          const b = blocks[ev.index]
          if (!b) continue
          if (b.type === 'tool_use') {
            b.raw = b.json
            b.problem = stepProblem(b.name, b.json)
            // The chat keeps what was asked for, but only an object can go back to Claude.
            try {
              b.input = b.json ? JSON.parse(b.json) : {}
            } catch (e) {}
            if (!b.input || typeof b.input !== 'object' || Array.isArray(b.input)) b.input = {}
            delete b.json
          }
          ui.stop(b)
        } else if (ev.type === 'message_delta') {
          if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason
          if (ev.usage && ev.usage.output_tokens) usage.output = ev.usage.output_tokens
        } else if (ev.type === 'error') {
          throw new Error((ev.error && ev.error.message) || 'The model stopped with an error.')
        }
      }
      // A whole reply always says why it stopped. Without that the connection closed partway: say so,
      // instead of ending as if the work were done.
      if (!stop) throw new Error('The connection dropped before Mirg finished. Everything before that is saved. Send "keep going" to carry on.')
      const all = blocks.filter(Boolean)
      const text = all
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
      const result = { billed: usage.input + usage.cacheWrite + usage.output, context: usage.input + usage.cacheWrite + usage.cacheRead, output: usage.output, text, calls: [] }
      if (stop === 'max_tokens') {
        const cut = all.filter((b) => b.type === 'tool_use')
        return Object.assign(result, { stop: 'cut', cutIds: cut.map((b) => b.id), cutCalls: cut.map((b) => ({ id: b.id, name: b.name, raw: b.raw != null ? b.raw : b.json || '' })) })
      }
      const content = []
      for (const b of all) {
        if (b.type === 'text') {
          if (b.text && b.text.trim()) content.push({ type: 'text', text: b.text })
        } else if (b.type === 'thinking') content.push({ type: 'thinking', thinking: b.thinking || '', signature: b.signature || '' })
        else if (b.type === 'redacted_thinking') content.push({ type: 'redacted_thinking', data: b.data })
        else if (b.type === 'tool_use') content.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input || {} })
      }
      if (!content.length) content.push({ type: 'text', text: '(no reply)' })
      if (!opts.dryRun) messages.push({ role: 'assistant', content })
      result.calls = all.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input || {}, problem: b.problem }))
      result.stop = stop === 'refusal' ? 'refusal' : stop === 'tool_use' && result.calls.length ? 'tools' : 'end'
      return result
    }
  },

  openai: {
    addUser(messages, text, files) {
      const images = files.filter((f) => f.kind === 'image')
      const words = withFiles(text, files)
      messages.push({
        role: 'user',
        content: images.length ? images.map((i) => ({ type: 'input_image', image_url: 'data:' + i.mediaType + ';base64,' + i.data, detail: 'auto' })).concat([{ type: 'input_text', text: words }]) : words
      })
      return messages.length - 1
    },
    addResults(messages, results) {
      for (const r of results) {
        const text = r.isError ? 'ERROR: ' + r.content : r.content
        messages.push({
          type: 'function_call_output',
          call_id: r.call.id,
          output: r.image ? [{ type: 'input_text', text }, { type: 'input_image', image_url: 'data:' + r.image.mediaType + ';base64,' + r.image.data, detail: 'auto' }] : text
        })
      }
    },
    mend(messages) {
      const answered = new Set(messages.filter((m) => m.type === 'function_call_output').map((m) => m.call_id))
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]
        if (m.type === 'function_call' && !answered.has(m.call_id)) messages.splice(i + 1, 0, { type: 'function_call_output', call_id: m.call_id, output: 'ERROR: ' + NOT_RUN })
      }
    },
    summaries: true,
    async turn(model, messages, signal, ui, opts) {
      const body = {
        model,
        instructions: systemFor(project),
        input: messages,
        tools: TOOLS.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false })),
        reasoning: Object.assign({ effort: opts.effort || settings.effort }, this.summaries ? { summary: 'auto' } : {}),
        store: false,
        include: ['reasoning.encrypted_content'],
        stream: true
      }
      if (opts.noTools) body.tool_choice = 'none'
      let response
      try {
        response = await postModel('openai/v1/responses', body, signal)
      } catch (e) {
        // Some accounts may not ask for reasoning summaries: try once more without them.
        if (this.summaries && e.status === 400 && /reasoning|summary/i.test(String(e.param || '') + e.message)) {
          this.summaries = false
          return this.turn(model, messages, signal, ui, opts)
        }
        throw e
      }
      const live = new Map()
      const blockFor = (key, type) => {
        if (!live.has(key)) {
          const b = type === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' }
          live.set(key, b)
          ui.start(b)
        }
        return live.get(key)
      }
      let final = null
      for await (const ev of events(response)) {
        if (ev.type === 'response.output_text.delta') {
          const b = blockFor('t' + ev.item_id, 'text')
          b.text += ev.delta || ''
          ui.delta(b)
        } else if (ev.type === 'response.reasoning_summary_text.delta') {
          const b = blockFor('r' + ev.item_id, 'thinking')
          b.thinking += ev.delta || ''
          ui.delta(b)
        } else if (ev.type === 'response.output_item.added' && ev.item && ev.item.type === 'function_call') {
          ui.start({ type: 'tool_use', id: ev.item.call_id, name: ev.item.name })
        } else if (ev.type === 'response.output_item.done' && ev.item && ev.item.type === 'reasoning') {
          const b = live.get('r' + ev.item.id)
          if (b) ui.stop(b)
        } else if (ev.type === 'response.completed' || ev.type === 'response.incomplete' || ev.type === 'response.failed') {
          final = ev.response
        } else if (ev.type === 'error') {
          throw new Error(ev.message || (ev.error && ev.error.message) || 'The model stopped with an error.')
        }
      }
      for (const b of live.values()) if (b.type === 'thinking') ui.stop(b)
      if (!final) throw new Error('The reply from GPT ended early. Send again.')
      if (final.status === 'failed') throw new Error('GPT could not complete the response: ' + ((final.error && final.error.message) || 'unknown error'))
      const u = final.usage || {}
      const cached = (u.input_tokens_details && u.input_tokens_details.cached_tokens) || 0
      const output = final.output || []
      const text = output
        .filter((o) => o.type === 'message')
        .flatMap((o) => (o.content || []).filter((p) => p.type === 'output_text').map((p) => p.text))
        .join('\n')
      const calls = output.filter((o) => o.type === 'function_call').map((o) => {
        let input = {}
        try {
          input = JSON.parse(o.arguments || '{}')
        } catch (e) {}
        return { id: o.call_id, name: o.name, input }
      })
      const result = { billed: (u.total_tokens || 0) - cached, context: u.input_tokens || 0, output: u.output_tokens || 0, text, calls }
      if (final.status === 'incomplete') {
        const reason = final.incomplete_details && final.incomplete_details.reason
        const cutCalls = output.filter((o) => o.type === 'function_call').map((o) => ({ id: o.call_id, name: o.name, raw: o.arguments || '' }))
        return Object.assign(result, { calls: [], stop: reason === 'content_filter' ? 'refusal' : 'cut', cutIds: calls.map((c) => c.id), cutCalls })
      }
      // Everything the model produced (reasoning, text, calls) goes back unchanged next turn.
      if (!opts.dryRun) messages.push(...output)
      result.stop = calls.length ? 'tools' : 'end'
      return result
    }
  },

  gemini: {
    addUser(messages, text, files) {
      const parts = files
        .filter((f) => f.kind === 'image')
        .map((i) => ({ inlineData: { mimeType: i.mediaType, data: i.data } }))
        .concat([{ text: withFiles(text, files) }])
      const prev = messages[messages.length - 1]
      if (prev && prev.role === 'user') {
        prev.parts = prev.parts.concat(parts)
        return messages.length - 1
      }
      messages.push({ role: 'user', parts })
      return messages.length - 1
    },
    addResults(messages, results) {
      messages.push({
        role: 'user',
        parts: results.map((r) => ({
          functionResponse: Object.assign(
            r.call.gid ? { id: r.call.gid } : {},
            { name: r.call.name, response: r.isError ? { error: r.content } : { output: r.content } },
            r.image ? { parts: [{ inlineData: { mimeType: r.image.mediaType, data: r.image.data } }] } : {}
          )
        }))
      })
    },
    mend(messages) {
      for (let i = 0; i < messages.length; i++) {
        const m = messages[i]
        if (m.role !== 'model' || !Array.isArray(m.parts)) continue
        const calls = m.parts.filter((p) => p.functionCall).map((p) => p.functionCall)
        if (!calls.length) continue
        const next = messages[i + 1]
        const parts = next && next.role === 'user' ? next.parts : null
        const got = (parts || []).filter((p) => p.functionResponse).length
        if (got >= calls.length) continue
        const missing = calls.slice(got).map((f) => ({ functionResponse: Object.assign(f.id ? { id: f.id } : {}, { name: f.name, response: { error: NOT_RUN } }) }))
        if (parts) next.parts = parts.filter((p) => p.functionResponse).concat(missing, parts.filter((p) => !p.functionResponse))
        else messages.splice(i + 1, 0, { role: 'user', parts: missing })
      }
    },
    async turn(model, messages, signal, ui, opts) {
      const body = {
        contents: messages,
        systemInstruction: { parts: [{ text: systemFor(project) }] },
        tools: [{ functionDeclarations: TOOLS.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }],
        generationConfig: { thinkingConfig: Object.assign({ includeThoughts: true }, hasEffort(model) ? { thinkingLevel: (opts.effort || settings.effort).toUpperCase() } : {}) }
      }
      if (opts.noTools) body.toolConfig = { functionCallingConfig: { mode: 'NONE' } }
      const path = 'gemini/v1beta/models/' + model + ':streamGenerateContent?alt=sse'
      for (let attempt = 0; ; attempt++) {
        const parts = []
        const calls = []
        let finish = null
        let usage = {}
        let textBlock = null
        let thought = null
        try {
          const response = await postModel(path, body, signal)
          for await (const chunk of events(response)) {
            const candidate = chunk.candidates && chunk.candidates[0]
            for (const part of (candidate && candidate.content && candidate.content.parts) || []) {
              parts.push(part)
              if (part.functionCall && part.functionCall.name) {
                const call = { id: 'call_' + newId(), gid: part.functionCall.id, name: part.functionCall.name, input: part.functionCall.args || {} }
                calls.push(call)
                ui.start({ type: 'tool_use', id: call.id, name: call.name })
              } else if (part.text) {
                if (part.thought) {
                  if (!thought) ui.start((thought = { type: 'thinking', thinking: '' }))
                  thought.thinking += part.text
                  ui.delta(thought)
                } else {
                  if (thought) ui.stop(thought)
                  if (!textBlock) ui.start((textBlock = { type: 'text', text: '' }))
                  textBlock.text += part.text
                  ui.delta(textBlock)
                }
              }
            }
            if (candidate && candidate.finishReason) finish = candidate.finishReason
            if (chunk.usageMetadata) usage = chunk.usageMetadata
            if (chunk.error) throw new Error(chunk.error.message || 'Gemini stopped with an error.')
          }
        } catch (e) {
          // Google's "busy" and rate-limit answers are worth a couple of quiet retries, if nothing was shown yet.
          if (!signal.aborted && !parts.length && [429, 500, 502, 503, 504].includes(e.status) && attempt < 2) {
            await sleep(e.status === 429 ? 15000 : 3000)
            continue
          }
          if ([500, 502, 503, 504].includes(e.status)) throw new Error("Google's Gemini is overloaded right now. Wait a minute and send again, or pick another model.")
          throw e
        }
        if (thought) ui.stop(thought)
        const result = { billed: (usage.totalTokenCount || 0) - (usage.cachedContentTokenCount || 0), context: usage.promptTokenCount || 0, output: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0), text: textBlock ? textBlock.text : '', calls }
        // Gemini only sends a call once it is whole, so every call here is complete.
        if (finish === 'MAX_TOKENS') return Object.assign(result, { calls: [], stop: 'cut', cutIds: calls.map((c) => c.id), cutCalls: calls.map((c) => ({ id: c.id, name: c.name, raw: JSON.stringify(c.input || {}) })) })
        if (!parts.length) throw new Error('Gemini returned nothing' + (finish && finish !== 'STOP' ? ' (' + finish + ')' : '') + '. Try rephrasing, or pick another model.')
        // Parts go back exactly as received: thought signatures ride on them.
        if (!opts.dryRun) messages.push({ role: 'model', parts })
        result.stop = /SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(finish || '') ? 'refusal' : calls.length ? 'tools' : 'end'
        return result
      }
    }
  }
}

/** Copies messages and marks the last block, so the conversation so far is re-read from cache. */
function withCache(messages) {
  const out = messages.slice()
  // A thinking level has nothing in it to mark.
  let at = out.length - 1
  while (at >= 0 && isLevel(out[at])) at--
  const last = out[at]
  if (!last) return out
  const content = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content.map((b) => Object.assign({}, b))
  content[content.length - 1] = Object.assign({}, content[content.length - 1], { cache_control: { type: 'ephemeral' } })
  out[at] = { role: last.role, content }
  return out
}

const quietUi = { start() {}, delta() {}, stop() {} }

/** When the conversation has grown long, replace it with a summary written by the model. */
async function compact(c, signal) {
  if ((c.contextTokens || 0) < compactAt(currentModel()) || !c.messages.length) return ''
  const notice = addItem({ kind: 'notice', text: 'Summarizing earlier messages to keep the conversation fast…' })
  const adapter = ADAPTERS[c.provider]
  const messages = JSON.parse(JSON.stringify(c.messages))
  adapter.addUser(messages, SUMMARY_REQUEST, [])
  let summary = ''
  try {
    // At the level of the step before it: another one has the whole chat charged in full (see setLevel).
    const effort = (LEVEL_IN_CHAT.includes(currentModel()) && c.level) || c.effort || settings.effort
    summary = ((await adapter.turn(currentModel(), messages, signal, quietUi, { noTools: true, dryRun: true, effort })).text || '').trim()
  } catch (e) {
    if (e.name === 'AbortError' || signal.aborted) throw e
    // The person's message is not in the chat yet: carry on without a summary, so it is never lost.
    // Anything that stands in the way (a limit, no connection) is said when the message itself goes.
  }
  if (!summary) {
    notice.text = 'Could not summarize the earlier messages; carrying on.'
    refresh(notice)
    return ''
  }
  c.messages = []
  c.contextTokens = 0
  // Restore needs the conversation as it was, which is gone now.
  for (const item of c.items) if (item.kind === 'user') delete item.mark
  notice.text = 'Earlier messages were summarized to keep the conversation fast.'
  refresh(notice)
  return 'This conversation grew long, so everything before this point was replaced by the summary below.\n\n<summary>\n' + summary + "\n</summary>\n\nCarry on from where the summary leaves off. The user's most recent message is:\n\n"
}

/** A chat continued with another vendor's model: it starts afresh with the gist of what was said. */
function recapOf(c) {
  const lines = []
  for (const item of c.items) {
    if (item.kind === 'user') lines.push('User: ' + item.text.slice(0, 600))
    else if (item.kind === 'agent') lines.push('You: ' + item.text.slice(0, 600))
    else if (item.kind === 'ask') lines.push('You asked: ' + item.questions.map((q) => q.question + ' (' + q.options.map((o) => o.label).join(', ') + ')').join(' '))
  }
  let body = lines.join('\n\n')
  if (body.length > 8000) body = '…' + body.slice(-8000)
  return (
    'This chat was carried on from a different AI model, so here is a recap of it instead of the full conversation.\n\n<recap>\n' +
    body +
    '\n</recap>\n\nThe game already has these files: ' +
    (Object.keys(project.files).sort().join(', ') || 'none') +
    ". Read them before changing them. The user's new message is:\n\n"
  )
}

/** `sent`, for an answer from the card: what the AI reads, while the chat shows `text`. */
async function agent(text, files, sent) {
  if (running || !project) return
  files = files || []
  const c = chat()
  const controller = new AbortController()
  running = controller
  startedAt = Date.now()
  lastRestore = null
  $('restored').hidden = true
  setRunning(true)
  picturesThisMessage = 0
  libraryThisMessage = 0
  modelsThisMessage = 0
  soundsThisMessage = 0
  peek = false
  renderCover()
  let changed = false
  let userItem = null
  let pendingMark = null
  const toolItems = new Map()
  try {
    const model = currentModel()
    const provider = providerOf(model)
    let recap = ''
    if (!c.provider) c.provider = provider
    if (c.provider !== provider) {
      if (c.messages.length) {
        recap = recapOf(c)
        c.messages = []
        c.contextTokens = 0
        for (const item of c.items) if (item.kind === 'user') delete item.mark
        addItem({ kind: 'notice', text: 'Carrying on with ' + PROVIDER_NAMES[provider] + ': it gets a recap of this chat.' })
      }
      c.provider = provider
    }
    const adapter = ADAPTERS[provider]
    adapter.mend(c.messages)
    if (!recap) recap = await compact(c, controller.signal)
    let note = ''
    if (!c.messages.length && !recap && Object.keys(project.files).length) note = '\n\n(The project already has these files: ' + Object.keys(project.files).sort().join(', ') + '.)'
    // Older snapshots are dropped so a long session does not fill the browser's storage.
    const turns = c.items.filter((i) => i.kind === 'user' && i.before)
    for (const old of turns.slice(0, Math.max(0, turns.length - 24))) delete old.before
    // Attached files that are not text (and the pictures, as they are) are kept in the project, as in the app.
    const kept = keepAttachments(files)
    userItem = addItem({
      kind: 'user',
      text,
      pics: files.filter((f) => f.kind === 'image').map((i) => i.thumb),
      docs: files.filter((f) => f.kind !== 'image').map((f) => f.name),
      before: JSON.parse(JSON.stringify(project.files)),
      mark: c.messages.length,
      tokens: 0,
      ms: 0,
      ...(sent ? { answer: true } : {})
    })
    // Answered, by the card or in words of their own: the card before it is closed.
    for (const i of c.items) if (i.kind === 'ask') refresh(i)
    if (!c.title || c.title === 'New chat') {
      c.title = text.replace(/\s+/g, ' ').slice(0, 60) || 'Chat'
      renderChatName()
    }
    const last = c.messages[c.messages.length - 1]
    const joined = !last || last.role !== 'user' ? 0 : typeof last.content === 'string' ? 1 : (last.content || last.parts || []).length
    const size = c.messages.length
    const at = adapter.addUser(c.messages, recap + (sent || text) + note + attachmentNote(kept) + testingNote() + deviceNote(), files)
    // Restore cuts the history back to just before this message.
    userItem.mark = Math.min(userItem.mark, at)
    // When it joined the message before it (the answers to the agent's tools), Restore keeps that part.
    if (at < size && joined) userItem.keep = joined
    save()
    // Replies cut off for length in a row; after one, the rest of this turn thinks at low effort.
    let cuts = 0
    let squeezed = false
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const live = new Map()
      const working = addWorking()
      const ui = {
        start(b) {
          working.remove()
          let item = null
          if (b.type === 'text') item = addItem({ kind: 'agent', text: '' })
          else if (b.type === 'thinking') item = addItem({ kind: 'thinking', text: '', live: true, t0: Date.now() })
          else if (b.type === 'tool_use') {
            item = addItem({ kind: 'tool', title: toolLabel(b.name) + '…', running: true, t0: Date.now() })
            toolItems.set(b.id, item)
          }
          if (item) live.set(b, item)
        },
        delta(b) {
          const item = live.get(b)
          if (!item) return
          if (b.type === 'text') item.text = b.text
          else if (b.type === 'thinking') item.text = b.thinking
          else return
          refresh(item)
        },
        stop(b) {
          const item = live.get(b)
          if (item && b.type === 'thinking' && item.live) {
            item.live = false
            item.ms = Date.now() - item.t0
            refresh(item)
          }
        }
      }
      const before = c.messages.length
      let result
      try {
        c.effort = squeezed ? 'low' : settings.effort
        result = await adapter.turn(model, c.messages, controller.signal, ui, { effort: provider === 'anthropic' ? setLevel(c, model, c.effort) : c.effort })
      } finally {
        working.remove()
      }
      userItem.tokens += result.billed
      c.contextTokens = result.context
      // Text that came to nothing leaves no empty bubble behind.
      for (const [b, item] of live) if (b.type === 'text' && !b.text.trim()) removeItem(item)
      if (result.stop === 'cut') {
        cuts++
        // Keep what the cut-off reply had done, so the next reply carries on instead of starting over.
        const kept = await salvage(result.cutCalls || [])
        for (const k of kept) {
          const item = toolItems.get(k.id)
          if (item) Object.assign(item, { running: false, bad: false, title: k.title, detail: k.detail })
          changed = true
        }
        // A step that was cut off and kept nothing is not shown: the next reply simply carries on,
        // and a red "cut off" line made people think the builder was broken.
        const keptIds = new Set(kept.map((k) => k.id))
        for (const id of result.cutIds || []) {
          const item = toolItems.get(id)
          if (item && !keptIds.has(id)) {
            removeItem(item)
            toolItems.delete(id)
          }
        }
        toolItems.forEach(refresh)
        adapter.addUser(c.messages, cutNote(kept, result.output), [])
        save()
        // Thinking counts toward the limit, so the next replies think less and write smaller steps.
        squeezed = true
        // A second cut in a row would likely be followed by a third: stop rather than spend more.
        if (cuts >= 2) {
          addItem({ kind: 'notice', text: 'Mirg paused here to save your building time. Everything so far is saved. Send "keep going" to carry on.' })
          break
        }
        continue
      }
      cuts = 0
      save()
      if (result.stop !== 'tools') {
        if (result.stop === 'refusal') addItem({ kind: 'error', text: 'The model declined this request. Try describing the game differently.' })
        break
      }
      // The model's tool calls are now in the history; they need answers before anything else is sent.
      pendingMark = before
      const results = []
      // A question ends the turn, so whatever else was called in the same reply is done first.
      let asked = false
      for (const call of result.calls.filter((k) => k.name !== 'ask_user').concat(result.calls.filter((k) => k.name === 'ask_user'))) {
        if (controller.signal.aborted) break
        if (call.name === 'ask_user') {
          const step = toolItems.get(call.id)
          if (step) {
            toolItems.delete(call.id)
            removeItem(step)
          }
          try {
            if (call.problem) throw new Error(call.problem)
            if (asked) throw new Error('One question card at a time: put up to 3 questions in one ask_user.')
            const questions = readQuestions(call.input)
            // `text` is what a recap says of it.
            addItem({ kind: 'ask', questions, text: questions.map((q) => q.question).join(' ') })
            asked = true
            results.push({ call, content: ASKED, isError: false })
          } catch (e) {
            results.push({ call, content: e.message, isError: true })
          }
          continue
        }
        const item = toolItems.get(call.id) || addItem({ kind: 'tool', title: toolLabel(call.name) + '…', running: true, t0: Date.now() })
        const t0 = Date.now()
        let out
        let isError = false
        let image = null
        try {
          if (call.problem) throw new Error(call.problem)
          const r = await runTool(call.name, call.input || {}, (title) => {
            item.title = title
            refresh(item)
          })
          out = r.text
          image = r.image || null
          Object.assign(item, { title: r.title, detail: r.detail, bad: Boolean(r.bad) }, r.asset ? { asset: r.asset } : {}, r.thumb ? { thumb: r.thumb } : {})
          if (r.shot) keepShot(item, r.shot)
          if (r.changed) changed = true
          if (r.ran) changed = false
        } catch (e) {
          out = e.message
          isError = true
          Object.assign(item, { title: toolLabel(call.name) + ': failed', detail: e.detail || e.message, bad: true })
        }
        item.running = false
        item.ms = Date.now() - t0
        refresh(item)
        results.push(Object.assign({ call, content: String(out).slice(0, 30000), isError }, image ? { image } : {}))
      }
      // Every tool call needs an answer, even when the user pressed Stop part way through.
      for (const call of result.calls) if (!results.some((r) => r.call === call)) results.push({ call, content: 'Stopped by the user.', isError: true })
      // In the order they were called, whatever order they ran in.
      results.sort((a, b) => result.calls.indexOf(a.call) - result.calls.indexOf(b.call))
      adapter.addResults(c.messages, results)
      pendingMark = null
      save()
      if (asked || controller.signal.aborted) break
      if (round === MAX_ROUNDS - 1) addItem({ kind: 'notice', text: 'Paused after many steps. Send "continue" to keep going.' })
    }
  } catch (e) {
    if (e.name === 'AbortError' || controller.signal.aborted) addItem({ kind: 'notice', text: 'Stopped.' })
    else {
      const limit = e.code === 'mirg_limit' || e.code === 'mirg_device' || e.code === 'mirg_capacity'
      const shown = addItem({ kind: 'error', text: e.message, limit })
      // Counted once, when the message first appears (not again when a saved chat is reopened).
      if (limit && isFreeLimit(e.message)) {
        call('POST', '/track', { kind: 'limit_seen' }).catch(() => undefined)
        // The plan as it is now, for the time the free building time is back.
        // Kept with the message, so that once this time has passed its buttons give way to a note.
        refreshMe()
          .then(() => {
            // Only when the message says free time comes back (the free plan is given once now: then it never does).
            if (me && me.plan === 'free' && me.periodEnd && /comes back in/i.test(e.message)) shown.backAt = me.periodEnd
            refresh(shown)
          })
          .catch(() => undefined)
      }
      if (e.signin) signIn().catch(() => undefined)
      queuePaused = queue.length > 0
    }
    // Tool calls that never got answers are dropped; the user's message stays last, a valid place to carry on from.
    if (pendingMark !== null) c.messages.length = pendingMark
  } finally {
    for (const item of toolItems.values())
      if (item.running) {
        Object.assign(item, { running: false, bad: true, title: item.title.replace(/…$/, '') + ': stopped' })
        refresh(item)
      }
    if (userItem) {
      userItem.ms = Date.now() - startedAt
      refresh(userItem)
      // What the message cost, in Mirg tokens: everything this account used since it was sent. A
      // moment first, so the last step's usage is recorded.
      const item = userItem
      const since = new Date(startedAt - 2000).toISOString()
      setTimeout(() => {
        call('GET', '/usage/since?from=' + encodeURIComponent(since))
          .then((out) => {
            if (!out || !out.tokens) return
            item.mirgTokens = out.tokens
            refresh(item)
            save()
          })
          .catch(() => undefined)
      }, 2500)
    }
    if (controller.signal.aborted) queuePaused = queue.length > 0
    c.updated = Date.now()
    running = null
    setRunning(false)
    save()
    if (changed || !frame) runGame()
    refreshMe()
    nextQueued()
  }
}

function nextQueued() {
  renderQueue()
  if (running || queuePaused || !queue.length) return
  const next = queue.shift()
  renderQueue()
  agent(next.text, next.files, next.sent)
}

let ticker = null
function setRunning(on) {
  $('send').textContent = on ? 'Queue' : 'Send'
  $('send').title = on ? 'Sends when the agent finishes' : ''
  $('stop').hidden = !on
  $('elapsed').hidden = !on
  $('input').placeholder = on ? 'Mirg is working. Type to queue your next message…' : 'Ask for a change: a new feature, a different look, something to fix…'
  $('new-chat').disabled = on
  $('source').readOnly = on
  clearInterval(ticker)
  if (on) {
    const tick = () => ($('elapsed').textContent = duration(Date.now() - startedAt))
    tick()
    ticker = setInterval(tick, 1000)
  }
  document.querySelectorAll('[data-restore]').forEach((b) => (b.hidden = on))
  // While the agent works the game stays laid out (invisibly, behind the chat on a phone-sized
  // screen) so it can look at and play it; and it is covered, as in the app.
  $('panes').classList.toggle('agent-on', on)
  renderCover()
}

window.addEventListener('beforeunload', (e) => {
  if (running || dirty) {
    e.preventDefault()
    e.returnValue = ''
  }
})

// ---------------------------------------------------------------------------------------------
// Chat display. Each item is drawn once and redrawn in place when it changes.

function duration(ms) {
  const s = Math.round(ms / 1000)
  return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'
}

function tokens(n) {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n)
}

// Mirg tokens: how all usage is shown. A Mirg token is a fixed slice of what the AI cost ($1 is
// 125,000; /me says the rate), so a pricier model uses more of them for the same work, and the
// count always agrees with how much of the plan is used.
function tokenRate() {
  return (me && me.tokens && me.tokens.perDollar) || 125000
}
function mirgTokens(micros) {
  return Math.round(((micros || 0) * tokenRate()) / 1e6)
}
// "437.5K", "2.19M", "9.38M": a Mirg token amount, short.
function fmtTokens(n) {
  // Trailing zeros after the point only: "375.0" is "375", "400" stays "400".
  const trim = (x) => (x.includes('.') ? x.replace(/0+$/, '').replace(/\.$/, '') : x)
  if (n >= 1e6) return trim((n / 1e6).toFixed(n >= 1e7 ? 1 : 2)) + 'M'
  if (n >= 1e3) return trim((n / 1e3).toFixed(1)) + 'K'
  return String(Math.round(n))
}

function markdown(text) {
  const inline = (s) =>
    escapeHtml(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
  const out = []
  let list = null
  let fence = null
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) {
      if (fence) {
        out.push('<pre><code>' + escapeHtml(fence.join('\n')) + '</code></pre>')
        fence = null
      } else fence = []
      list = null
      continue
    }
    if (fence) {
      fence.push(line)
      continue
    }
    const item = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line)
    if (item) {
      if (!list) {
        list = []
        out.push(list)
      }
      list.push('<li>' + inline(item[1]) + '</li>')
      continue
    }
    list = null
    const h = /^#{1,6}\s+(.*)$/.exec(line)
    if (h) out.push('<p><strong>' + inline(h[1]) + '</strong></p>')
    else if (line.trim()) out.push('<p>' + inline(line) + '</p>')
  }
  if (fence) out.push('<pre><code>' + escapeHtml(fence.join('\n')) + '</code></pre>')
  return out.map((x) => (Array.isArray(x) ? '<ul>' + x.join('') + '</ul>' : x)).join('')
}

const drawn = new WeakMap()
const openFolds = new WeakSet()
let stick = true
$('log').addEventListener('scroll', () => {
  const log = $('log')
  stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80
})

function scrollLog(force) {
  const log = $('log')
  if (force || stick) log.scrollTop = log.scrollHeight
}

function fold(item, cls, head, body) {
  const el = document.createElement('div')
  el.className = 'fold ' + cls + (item.bad ? ' bad' : '') + (openFolds.has(item) ? ' open' : '')
  const button = document.createElement('button')
  button.type = 'button'
  button.innerHTML = head
  el.appendChild(button)
  if (body) {
    button.insertAdjacentHTML('beforeend', ' <svg class="caret" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>')
    if (openFolds.has(item)) {
      const b = document.createElement('div')
      b.className = 'body'
      b.textContent = body
      el.appendChild(b)
    }
    button.onclick = () => {
      openFolds.has(item) ? openFolds.delete(item) : openFolds.add(item)
      refresh(item)
    }
  }
  return el
}

function draw(item) {
  let el
  if (item.kind === 'user') {
    el = document.createElement('div')
    el.className = 'turn'
    const bubble = document.createElement('div')
    bubble.className = 'msg user'
    if (item.pics && item.pics.length) {
      const pics = document.createElement('div')
      pics.className = 'pics'
      for (const src of item.pics) {
        const img = document.createElement('img')
        img.src = src
        img.alt = 'Attached picture'
        pics.appendChild(img)
      }
      bubble.appendChild(pics)
    }
    if (item.docs && item.docs.length) {
      const docs = document.createElement('div')
      docs.className = 'pics'
      for (const name of item.docs) {
        const d = document.createElement('span')
        d.className = 'doc'
        d.textContent = name
        docs.appendChild(d)
      }
      bubble.appendChild(docs)
    }
    bubble.appendChild(document.createTextNode(item.text))
    el.appendChild(bubble)
    const meta = document.createElement('div')
    meta.className = 'meta'
    const facts = [item.mirgTokens ? fmtTokens(item.mirgTokens) + ' tokens' : '', item.ms >= 1000 ? duration(item.ms) : ''].filter(Boolean).join(' · ')
    if (facts) {
      const span = document.createElement('span')
      span.textContent = facts
      span.title = 'Mirg tokens this message used (pricier models use more for the same work) and how long the agent worked on it'
      meta.appendChild(span)
    }
    // What this message changed, as in the app: "3 files changed" opens the changes, file by file.
    const after = item.before && filesAfter(item)
    const changes = after ? changesOf(item.before, after) : []
    if (changes.length) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'changed'
      b.textContent = changes.length + (changes.length === 1 ? ' file changed' : ' files changed')
      b.title = 'See what this message changed'
      b.onclick = () => {
        const now = filesAfter(item)
        if (now) openDiff(changesOf(item.before, now))
      }
      meta.appendChild(b)
    }
    if (item.before && item.mark !== undefined) {
      const b = document.createElement('button')
      b.type = 'button'
      b.dataset.restore = '1'
      b.hidden = Boolean(running)
      b.textContent = '↺ Restore'
      b.title = 'Put the game back to how it was before this message. Everything built since is removed (you can undo this).'
      b.onclick = () => {
        if (b.dataset.armed) return restore(item)
        b.dataset.armed = '1'
        b.classList.add('confirm')
        b.textContent = 'Remove everything since this message?'
      }
      b.onblur = () => {
        delete b.dataset.armed
        b.classList.remove('confirm')
        b.textContent = '↺ Restore'
      }
      meta.appendChild(b)
    }
    el.appendChild(meta)
  } else if (item.kind === 'agent') {
    el = document.createElement('div')
    el.className = 'msg agent'
    el.innerHTML = markdown(item.text)
  } else if (item.kind === 'thinking') {
    const head = item.live ? '<span class="mark"><span class="spinner"></span></span>Thinking…' : '<span class="mark">✦</span>Thought' + (item.ms >= 1000 ? ' for ' + duration(item.ms) : '')
    el = fold(item, 'thinking', head, item.text.trim())
  } else if (item.kind === 'tool') {
    const mark = item.running ? '<span class="spinner"></span>' : item.bad ? '!' : '✓'
    const when = !item.running && item.ms >= 1000 ? ' <span class="when">' + duration(item.ms) + '</span>' : ''
    el = fold(item, 'tool', '<span class="mark">' + mark + '</span><span>' + escapeHtml(item.title) + '</span>' + when, item.detail)
    const pic = item.asset && assets()[item.asset]
    if (pic && /^image\//.test(pic.type)) {
      const img = document.createElement('img')
      img.className = 'made-picture'
      img.alt = item.asset
      img.src = 'data:' + pic.type + ';base64,' + pic.data
      el.appendChild(img)
    } else if (pic && /^audio\//.test(pic.type)) {
      // A sound the agent made, to listen to right here.
      const audio = document.createElement('audio')
      audio.className = 'made-sound'
      audio.controls = true
      audio.preload = 'none'
      audio.src = 'data:' + pic.type + ';base64,' + pic.data
      el.appendChild(audio)
    } else if (item.thumb && /^https:\/\//.test(item.thumb)) {
      // A Mirg Library model or sky: its preview picture, from the library.
      const img = document.createElement('img')
      img.className = 'made-picture library-thumb'
      img.alt = 'Preview'
      img.loading = 'lazy'
      img.src = item.thumb
      el.appendChild(img)
    }
    if (item.shot) {
      // What the agent saw: a screenshot of the game, or a picture it looked at.
      const img = document.createElement('img')
      img.className = 'agent-shot'
      img.alt = 'What the agent saw'
      img.src = item.shot
      el.appendChild(img)
    }
  } else if (item.kind === 'confirm') {
    el = document.createElement('div')
    el.className = 'msg notice confirm-box'
    el.setAttribute('role', 'group')
    el.setAttribute('aria-label', 'The agent is asking')
    const words = document.createElement('div')
    words.textContent = item.text
    el.appendChild(words)
    const done = confirms.get(item)
    const row = document.createElement('div')
    row.className = 'confirm-row'
    if (done) {
      // "Always allow", as in the app: yes now, and the agent stops asking (Settings turns it back off).
      let always = null
      if (item.always) {
        const label = document.createElement('label')
        label.className = 'check always-allow'
        always = document.createElement('input')
        always.type = 'checkbox'
        label.append(always, document.createTextNode(' Always allow'))
        el.appendChild(label)
      }
      for (const [label, yes] of [['Yes, make it', true], ['No thanks', false]]) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'btn small' + (yes ? ' primary' : '')
        b.textContent = label
        b.onclick = () => done(yes, Boolean(always && always.checked))
        row.appendChild(b)
      }
    } else row.textContent = item.answer === true ? (item.alwaysSet ? 'You said yes, and to always allow it. Change that in Settings.' : 'You said yes.') : item.answer === false ? 'You said no.' : 'Not answered.'
    el.appendChild(row)
  } else if (item.kind === 'ask') {
    el = askCard(item)
  } else if (item.kind === 'error') {
    el = document.createElement('div')
    el.className = 'msg error'
    el.textContent = item.text
    if (item.limit && isFreeLimit(item.text)) el.appendChild(freeLimitActions(item.text, item))
    else if (item.limit) {
      // Settings has the Pro and Max buttons; the game and chat stay as they are.
      const a = document.createElement('a')
      a.href = '#settings'
      a.textContent = ' Upgrade'
      el.appendChild(a)
    }
  } else if (item.kind === 'remix') {
    el = remixWelcome(item)
  } else {
    el = document.createElement('div')
    el.className = 'msg notice'
    el.textContent = item.text
  }
  drawn.set(item, el)
  return el
}

/** The user's message that answered this question, if one has: any message after it closes the card. */
function answerTo(item) {
  const items = chat().items
  return items.slice(items.indexOf(item) + 1).find((i) => i.kind === 'user')
}

/** Whether a question card is waiting for the user's answer. */
const cardOpen = () => chat().items.some((i) => i.kind === 'ask' && !answerTo(i))

/** The agent's questions with choices to click, and a field for an answer of one's own. `item.picks` keeps what is chosen. */
function askCard(item) {
  const el = document.createElement('form')
  el.className = 'msg ask-card'
  el.setAttribute('aria-label', 'Mirg is asking')
  const picks = (item.picks = item.picks || item.questions.map(() => ({ on: [], other: false, own: '' })))
  const said = (i) => item.questions[i].options.filter((o, n) => picks[i].on.includes(n)).map((o) => o.label).concat(picks[i].other && picks[i].own.trim() ? [picks[i].own.trim()] : []).join(', ')
  const reply = answerTo(item)
  if (reply) {
    el.classList.add('done')
    item.questions.forEach((q, i) => {
      const line = document.createElement('p')
      line.textContent = q.question
      const b = document.createElement('b')
      b.textContent = reply.answer ? said(i) : 'You answered in your own words.'
      line.appendChild(b)
      el.appendChild(line)
    })
    return el
  }
  const send = document.createElement('button')
  send.className = 'btn primary'
  send.textContent = 'Send'
  const ready = () => picks.every((p, i) => (p.other ? p.own.trim() : true) && said(i))
  const show = () => (send.disabled = !ready())
  const name = 'ask-' + Math.random().toString(36).slice(2)
  item.questions.forEach((q, i) => {
    const pick = picks[i]
    const set = document.createElement('fieldset')
    const legend = document.createElement('legend')
    legend.textContent = q.question
    set.appendChild(legend)
    const row = (label, description, best, checked, change) => {
      const box = document.createElement('label')
      box.className = 'ask-choice'
      const input = document.createElement('input')
      input.type = q.several ? 'checkbox' : 'radio'
      input.name = name + i
      input.checked = checked
      input.onchange = () => {
        change(input.checked)
        show()
      }
      const text = document.createElement('span')
      const b = document.createElement('b')
      b.textContent = label
      text.appendChild(b)
      if (best) {
        const tag = document.createElement('em')
        tag.textContent = 'Recommended'
        text.append(' ', tag)
      }
      if (description) {
        const small = document.createElement('small')
        small.textContent = description
        text.appendChild(small)
      }
      box.append(input, text)
      set.appendChild(box)
      return { box, input, text }
    }
    q.options.forEach((o, n) =>
      row(o.label, o.description, o.recommended, pick.on.includes(n), (on) => {
        if (q.several) pick.on = pick.on.filter((x) => x !== n).concat(on ? [n] : []).sort()
        else Object.assign(pick, { on: [n], other: false })
      })
    )
    const other = row('Something else', '', false, pick.other, (on) => {
      pick.other = on
      if (on && !q.several) pick.on = []
      if (on) own.focus()
    })
    const own = document.createElement('input')
    own.type = 'text'
    own.className = 'ask-own'
    own.maxLength = 1000
    own.placeholder = 'Type your own answer'
    own.setAttribute('aria-label', 'Your own answer to: ' + q.question)
    own.value = pick.own
    own.oninput = () => {
      pick.own = own.value
      if (own.value.trim() && !other.input.checked) {
        other.input.checked = true
        pick.other = true
        if (!q.several) pick.on = []
      }
      show()
    }
    other.text.appendChild(own)
    // 1 to 5 pick a choice, as well as the arrow keys and Space.
    set.onkeydown = (e) => {
      if (e.target === own || e.metaKey || e.ctrlKey || e.altKey || !/^[1-5]$/.test(e.key)) return
      const input = set.querySelectorAll('.ask-choice > input')[e.key - 1]
      if (!input) return
      e.preventDefault()
      input.click()
      if (input !== other.input) input.focus()
    }
    el.appendChild(set)
  })
  el.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.target === send) return
    e.preventDefault()
    if (ready()) el.requestSubmit()
  }
  let going = false
  el.onsubmit = async (e) => {
    e.preventDefault()
    if (going || !ready() || answerTo(item) || queue.some((q) => q.sent)) return
    going = true
    const one = item.questions.length === 1
    const text = item.questions.map((q, i) => (one ? '' : q.question + ' ') + said(i)).join('\n')
    const sent = 'My answer' + (one ? '' : 's') + ' to your question' + (one ? '' : 's') + ':\n' + item.questions.map((q, i) => '- ' + q.question + ' ' + said(i)).join('\n')
    await sendMessage(text, [], sent)
    going = false
  }
  el.appendChild(send)
  show()
  return el
}

// The free plan's limit message ("…free plan's building time… Upgrade to Pro…") gets its own buttons:
// Pro straight to checkout, an email when the free time is back (only while it is coming back), and
// the plans in Settings. Paid plans never see this message.
// The out-of-building-time message, on any plan: it offers credits (and Pro, on the free plan).
function isFreeLimit(text) {
  return (/free plan's (building time|usage)/i.test(text) && /upgrade/i.test(text)) || /add credits/i.test(text)
}

// Credits, bought once: $5, $20 or an amount of your own, each with the Mirg tokens it buys
// ($1 of credits is $0.70 of AI cost).
const CREDIT_AMOUNTS = [5, 20]
function creditsLabel(dollars) {
  const ratio = (me && me.credits && me.credits.ratio) || 0.7
  return '$' + dollars + ' (' + fmtTokens(mirgTokens(dollars * ratio * 1e6)) + ' tokens)'
}
// The credit buttons: $5, $20, and "Custom amount", which opens a box for any whole amount from $5.
// `buy(dollars)` is called with the amount picked; `prefix` starts each label ("Add ").
// `pro()`, when given, starts Pro's checkout: on the free plan, picking $20 or more first shows that for
// the same $20 Pro gives more tokens, every month. `askParent`, when given, adds "Ask a parent" after
// them, for someone without a card.
function creditPicker(prefix, buy, pro, askParent) {
  const box = document.createElement('div')
  box.className = 'limit-amounts'
  const buttons = []
  const nudge = document.createElement('div')
  nudge.className = 'pro-nudge'
  nudge.hidden = true
  const pick = (dollars) => {
    const proMicros = me && me.tokens && me.tokens.proMicros
    if (!pro || !me || me.plan !== 'free' || dollars < 20 || !proMicros) return buy(dollars)
    nudge.textContent = ''
    const say = document.createElement('p')
    say.textContent = 'For ' + (dollars === 20 ? 'the same $20' : '$20') + ', Pro gives ' + fmtTokens(mirgTokens(proMicros)) + ' tokens every month' + (dollars === 20 ? ' instead of ' + creditsLabel(20).replace(/^\$20 \((.*)\)$/, '$1') + ' once' : '') + ', and it fills back up each month.'
    const yes = document.createElement('button')
    yes.type = 'button'
    yes.className = 'btn small primary'
    yes.textContent = 'Get Pro instead, $20/month'
    yes.onclick = () => pro()
    const no = document.createElement('button')
    no.type = 'button'
    no.className = 'btn small'
    no.textContent = 'Buy ' + creditsLabel(dollars).replace(/^\$\d+ \((.*) tokens\)$/, '$1') + ' tokens once'
    no.onclick = () => {
      nudge.hidden = true
      buy(dollars)
    }
    const actions = document.createElement('div')
    actions.className = 'pro-nudge-actions'
    actions.append(yes, no)
    nudge.append(say, actions)
    nudge.hidden = false
  }
  for (const dollars of CREDIT_AMOUNTS) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'btn small'
    b.textContent = prefix + creditsLabel(dollars)
    b.onclick = () => pick(dollars)
    buttons.push(b)
    box.appendChild(b)
  }
  const custom = document.createElement('button')
  custom.type = 'button'
  custom.className = 'btn small'
  custom.textContent = 'Custom amount'
  buttons.push(custom)
  box.appendChild(custom)
  if (askParent) {
    const ask = document.createElement('button')
    ask.type = 'button'
    ask.className = 'btn small'
    ask.textContent = 'Ask a parent'
    ask.setAttribute('aria-expanded', 'false')
    ask.onclick = () => askParent(ask)
    buttons.push(ask)
    box.appendChild(ask)
  }
  const own = document.createElement('div')
  own.className = 'credit-custom'
  own.hidden = true
  const min = (me && me.credits && me.credits.minDollars) || 5
  const max = (me && me.credits && me.credits.maxDollars) || 500
  const input = document.createElement('input')
  input.type = 'number'
  input.min = String(min)
  input.max = String(max)
  input.step = '1'
  input.value = '10'
  input.setAttribute('aria-label', 'Amount in dollars')
  const dollarSign = document.createElement('span')
  dollarSign.textContent = '$'
  const go = document.createElement('button')
  go.type = 'button'
  go.className = 'btn small primary'
  const label = () => {
    const d = Math.floor(Number(input.value))
    const okAmount = d >= min && d <= max
    go.disabled = !okAmount
    go.textContent = okAmount ? 'Add ' + creditsLabel(d) : 'From $' + min + ' to $' + max
  }
  input.oninput = label
  go.onclick = () => pick(Math.floor(Number(input.value)))
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !go.disabled) go.click()
  }
  custom.onclick = () => {
    own.hidden = !own.hidden
    if (!own.hidden) {
      label()
      input.focus()
      input.select()
    }
  }
  own.append(dollarSign, input, go)
  const wrap = document.createElement('div')
  wrap.append(box, own, nudge)
  wrap.buttons = buttons.concat(go)
  return wrap
}
// "No card? Ask a parent": someone without a card (often a kid or student) enters a parent's or
// guardian's email, and Mirg emails them a link to pay for Pro or for credits. Shown inline, like the app.
// askParentSlot() is where the panel opens; its toggle(opener, what) opens it with Pro or credits
// picked ('pro', 5 or 20), or closes it when the same button is pressed again.
function askParentSlot() {
  const slot = document.createElement('div')
  slot.className = 'ask-parent-slot'
  let openedBy = null
  const close = () => {
    slot.innerHTML = ''
    if (openedBy) openedBy.setAttribute('aria-expanded', 'false')
    const by = openedBy
    openedBy = null
    return by
  }
  slot.toggle = (opener, what) => {
    const was = close()
    if (was === opener) return
    openedBy = opener
    opener.setAttribute('aria-expanded', 'true')
    slot.appendChild(
      askParentPanel(what, () => {
        const by = close()
        if (by && by.isConnected) by.focus()
      })
    )
  }
  return slot
}

function askParentPanel(what, onClose) {
  const free = !me || me.plan === 'free'
  const panel = document.createElement('div')
  panel.className = 'ask-parent'
  panel.setAttribute('role', 'group')
  panel.setAttribute('aria-label', 'Ask a parent or guardian to pay')
  const title = document.createElement('div')
  title.className = 'ask-parent-title'
  title.textContent = 'Ask a parent or guardian to pay'
  const intro = document.createElement('p')
  intro.className = 'fine'
  intro.textContent = 'Mirg emails them a link to pay. No card needed on your side.'
  const emailLabel = document.createElement('label')
  emailLabel.className = 'ask-parent-field'
  emailLabel.append(document.createTextNode('Their email'))
  const email = document.createElement('input')
  email.type = 'email'
  email.name = 'parent-email'
  email.maxLength = 254
  email.autocomplete = 'off'
  email.placeholder = 'parent@example.com'
  emailLabel.appendChild(email)
  // What to ask for: Pro (on the free plan) or credits, each credit amount with the Mirg tokens it buys.
  const choices = document.createElement('fieldset')
  choices.className = 'ask-parent-what'
  const legend = document.createElement('legend')
  legend.textContent = 'What to ask for'
  choices.appendChild(legend)
  const options = (free ? [['pro', 'Pro, $20/month']] : []).concat(CREDIT_AMOUNTS.map((d) => [String(d), 'Credits: ' + creditsLabel(d)]))
  const picked = String(what === 'pro' && !free ? CREDIT_AMOUNTS[0] : what || (free ? 'pro' : CREDIT_AMOUNTS[0]))
  for (const [value, text] of options) {
    const label = document.createElement('label')
    const radio = document.createElement('input')
    radio.type = 'radio'
    radio.name = 'ask-parent-what'
    radio.value = value
    radio.checked = value === picked
    label.append(radio, document.createTextNode(' ' + text))
    choices.appendChild(label)
  }
  const noteLabel = document.createElement('label')
  noteLabel.className = 'ask-parent-field'
  const noteHead = document.createElement('span')
  noteHead.className = 'ask-parent-note-head'
  const count = document.createElement('span')
  count.className = 'fine'
  count.textContent = '0/200'
  noteHead.append(document.createTextNode('Note (optional)'), count)
  const note = document.createElement('textarea')
  note.maxLength = 200
  note.rows = 2
  note.placeholder = "e.g. I'm making a game for my science class"
  note.oninput = () => (count.textContent = note.value.length + '/200')
  noteLabel.append(noteHead, note)
  const row = document.createElement('div')
  row.className = 'ask-parent-buttons'
  const send = document.createElement('button')
  send.type = 'button'
  send.className = 'btn small primary'
  send.textContent = 'Send'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'btn small'
  cancel.textContent = 'Cancel'
  cancel.onclick = onClose
  row.append(send, cancel)
  const msg = document.createElement('p')
  msg.className = 'ask-parent-msg'
  msg.setAttribute('role', 'status')
  msg.hidden = true
  const say = (text, error) => {
    msg.textContent = text
    msg.classList.toggle('error', Boolean(error))
    msg.hidden = !text
  }
  const form = document.createElement('div')
  form.className = 'ask-parent-form'
  form.append(emailLabel, choices, noteLabel, row)
  send.onclick = async () => {
    const address = email.value.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      say("Enter your parent's or guardian's email address.", true)
      email.focus()
      return
    }
    const choice = (choices.querySelector('input:checked') || {}).value || 'pro'
    const body = choice === 'pro' ? { email: address, what: 'pro' } : { email: address, what: 'credits', dollars: Number(choice) }
    const text = note.value.trim().slice(0, 200)
    if (text) body.note = text
    send.disabled = cancel.disabled = true
    say('')
    try {
      const out = await call('POST', '/billing/ask-parent', body)
      form.remove()
      intro.remove()
      say('Sent to ' + (out.sentTo || address) + '. When they pay, ' + (body.what === 'pro' ? 'your plan updates' : 'your credits show') + ' here within a minute.')
      const done = document.createElement('button')
      done.type = 'button'
      done.className = 'btn small'
      done.textContent = 'Done'
      done.onclick = onClose
      panel.appendChild(done)
      done.focus()
    } catch (e) {
      say(e.message, true)
    } finally {
      send.disabled = cancel.disabled = false
    }
  }
  email.oninput = () => msg.classList.contains('error') && say('')
  email.onkeydown = (e) => {
    if (e.key === 'Enter') send.click()
  }
  panel.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
    }
  }
  panel.append(title, intro, form, msg)
  setTimeout(() => email.isConnected && email.focus(), 0)
  return panel
}

// "2M tokens a month. ": a paid plan's usage in Mirg tokens.
function planTokens(plan) {
  const t = me && me.tokens
  if (!t) return ''
  return fmtTokens(mirgTokens(plan === 'max' ? t.maxMicros : t.proMicros)) + ' tokens a month. '
}
// Opens Stripe's page for credits in a new tab. `tab` was opened during the click, so it is not blocked.
async function buyCredits(dollars, tab) {
  call('POST', '/track', { kind: 'credits_click' }).catch(() => undefined)
  try {
    const { url } = await call('POST', '/billing/credits?amount=' + dollars)
    if (!/^https:\/\//.test(url)) throw new Error('The checkout page address was not valid.')
    if (tab) tab.location.href = url
    else location.href = url
  } catch (e) {
    if (tab) tab.close()
    throw e
  }
}

function freeLimitActions(text, item) {
  const box = document.createElement('div')
  box.className = 'limit-actions'
  // An old limit message whose free time has since come back: no buttons to pay or be reminded.
  if (item && item.backAt && /comes back in/i.test(text) && Date.parse(item.backAt) <= Date.now()) {
    const over = document.createElement('div')
    over.className = 'limit-when'
    over.textContent = 'Your free building time came back at ' + new Date(item.backAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + '. Send a message to keep building.'
    box.appendChild(over)
    return box
  }
  const row = document.createElement('div')
  row.className = 'limit-buttons'
  const note = document.createElement('div')
  note.className = 'limit-note'
  note.hidden = true
  const say = (message) => {
    note.textContent = message
    note.hidden = !message
  }
  const buttons = []
  const busy = (on) => buttons.forEach((b) => (b.disabled = on || b.dataset.done === '1'))
  const button = (label, cls, onclick) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = cls
    b.textContent = label
    b.onclick = onclick
    buttons.push(b)
    row.appendChild(b)
    return b
  }
  // When the free time is back, as a time of day on this computer.
  const until = (item && item.backAt) || (me && me.periodEnd)
  const back = /comes back in/i.test(text) && until && Date.parse(until) > Date.now() ? new Date(until) : null
  if (back) {
    const when = document.createElement('div')
    when.className = 'limit-when'
    when.textContent = 'Your free building time is back at ' + back.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + '.'
    box.appendChild(when)
  }
  // Pro's checkout, from the Pro button or from the $20 nudge.
  const goPro = async () => {
    call('POST', '/track', { kind: 'upgrade_click' }).catch(() => undefined)
    // Opened now, while the click still counts, so the browser does not block it as a pop-up.
    const tab = window.open('', '_blank')
    busy(true)
    say('')
    try {
      const { url } = await call('POST', '/billing/checkout?plan=pro')
      if (!/^https:\/\//.test(url)) throw new Error('The checkout page address was not valid.')
      if (tab) tab.location.href = url
      else location.href = url
      say('Checkout opened in a new tab. After paying, come back here: your plan updates within a minute.')
    } catch (e) {
      if (tab) tab.close()
      say(e.message)
    } finally {
      busy(false)
    }
  }
  // A parent or guardian pays instead, from a link Mirg emails them.
  const ask = askParentSlot()
  // Credits: pick an amount, pay once. Shown on every plan.
  const amounts = creditPicker('', async (dollars) => {
    const tab = window.open('', '_blank')
    busy(true)
    say('')
    try {
      await buyCredits(dollars, tab)
      say('Checkout opened in a new tab. After paying, come back here: your credits show within a minute.')
    } catch (e) {
      say(e.message)
    } finally {
      busy(false)
    }
  }, me && me.plan === 'free' ? goPro : null, (opener) => ask.toggle(opener, CREDIT_AMOUNTS[0]))
  amounts.hidden = true
  buttons.push(...amounts.buttons)
  const credits = button('Add credits', 'btn small' + (me && me.plan !== 'free' ? ' primary' : ''), () => {
    amounts.hidden = !amounts.hidden
    credits.setAttribute('aria-expanded', String(!amounts.hidden))
  })
  credits.setAttribute('aria-expanded', 'false')
  if (me && me.plan !== 'free') {
    const compare = document.createElement('a')
    compare.href = '#settings'
    compare.className = 'limit-link'
    compare.textContent = 'Plans and billing'
    row.appendChild(compare)
    box.append(row, amounts, ask, note)
    return box
  }
  // Bought tokens before and ran out of them: Pro comes first, since they have shown they will pay.
  const packDone = !!(me && me.credits && me.credits.bought)
  const proButton = button(packDone ? 'Get Pro: ' + planTokens('pro').replace(/ a month\. $/, '') + ' every month, $20/month' : 'Upgrade to Pro, $20/month (better deal)', 'btn small primary', goPro)
  if (packDone) {
    row.insertBefore(proButton, credits)
    credits.textContent = 'Add more tokens'
    const lead = document.createElement('div')
    lead.className = 'limit-pro'
    lead.textContent = "You've used the tokens you bought. Pro gives " + planTokens('pro').replace(/ a month\. $/, '') + ' every month, more than a $20 pack, and it fills back up each month.'
    box.appendChild(lead)
  }
  const parent = button('No card? Ask a parent', 'btn small', () => ask.toggle(parent, 'pro'))
  parent.setAttribute('aria-expanded', 'false')
  if (/comes back in/i.test(text)) {
    const remind = button("Email me when it's back", 'btn small', async () => {
      busy(true)
      say('')
      try {
        const { at, email } = await call('POST', '/remind')
        remind.dataset.done = '1'
        remind.textContent = "We'll email you"
        say("Done. We'll email " + email + ' at ' + new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + ', when your free time is back.')
      } catch (e) {
        say(e.message)
      } finally {
        busy(false)
      }
    })
  }
  const compare = document.createElement('a')
  compare.href = '#settings'
  compare.className = 'limit-link'
  compare.textContent = 'Compare plans'
  row.appendChild(compare)
  box.append(row, amounts, ask, note)
  return box
}

const dirtyItems = new Set()
function refresh(item) {
  if (!drawn.has(item)) return
  dirtyItems.add(item)
  if (dirtyItems.size === 1)
    requestAnimationFrame(() => {
      for (const it of dirtyItems) {
        const old = drawn.get(it)
        if (old && old.parentNode) old.replaceWith(draw(it))
      }
      dirtyItems.clear()
      scrollLog()
    })
}

function addItem(item) {
  const c = chat()
  c.items.push(item)
  if (c.items.length > 600) c.items.splice(0, c.items.length - 600)
  const working = $('log').querySelector('.working')
  $('log').insertBefore(draw(item), working)
  scrollLog()
  return item
}

function removeItem(item) {
  const c = chat()
  const i = c.items.indexOf(item)
  if (i >= 0) c.items.splice(i, 1)
  const el = drawn.get(item)
  if (el) el.remove()
}

function addWorking() {
  const el = document.createElement('div')
  el.className = 'working'
  el.innerHTML = '<span class="spinner"></span> Working…'
  $('log').appendChild(el)
  scrollLog()
  return el
}

function renderChat() {
  const c = chat()
  $('log').innerHTML = ''
  for (const item of c.items) {
    // Anything left mid-way by a closed tab is finished now.
    if (item.live || item.running) Object.assign(item, { live: false, running: false })
    $('log').appendChild(draw(item))
  }
  renderChatName()
  scrollLog(true)
}

function renderChatName() {
  $('chat-name').textContent = (project && chat().title) || 'New chat'
}

// ---------------------------------------------------------------------------------------------
// Chats: several per game, like the app.

function newChat() {
  if (running || !project) return
  const c = chat()
  if (c && !c.messages.length && !c.items.length) return
  const fresh = { id: newId(), title: 'New chat', messages: [], items: [], updated: Date.now(), contextTokens: 0 }
  project.chats.push(fresh)
  project.chatId = fresh.id
  save()
  renderChat()
  $('input').focus()
}

function when(time) {
  const minutes = Math.round((Date.now() - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return minutes + 'm ago'
  if (minutes < 60 * 24) return Math.round(minutes / 60) + 'h ago'
  return new Date(time).toLocaleDateString()
}

function renderChatMenu() {
  const menu = $('chat-menu')
  menu.innerHTML = '<div class="label">Chats about this game</div>'
  for (const c of project.chats.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0))) {
    const row = document.createElement('div')
    row.className = 'row' + (c.id === project.chatId ? ' on' : '')
    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'open'
    open.innerHTML = '<span></span><span></span>'
    open.firstChild.textContent = c.title || 'New chat'
    open.lastChild.textContent = when(c.updated || project.updated)
    open.onclick = () => {
      menu.hidden = true
      if (running || c.id === project.chatId) return
      project.chatId = c.id
      save()
      renderChat()
    }
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'icon-btn'
    del.textContent = '✕'
    del.title = 'Delete this chat (the game stays as it is)'
    del.onclick = () => {
      if (running || !confirm('Delete the chat "' + (c.title || 'New chat') + '"? The game stays as it is.')) return
      project.chats = project.chats.filter((x) => x.id !== c.id)
      if (!project.chats.length) project.chats.push({ id: newId(), title: 'New chat', messages: [], items: [], updated: Date.now(), contextTokens: 0 })
      if (project.chatId === c.id) {
        project.chatId = project.chats[0].id
        renderChat()
      }
      save()
      renderChatMenu()
    }
    row.append(open, del)
    menu.appendChild(row)
  }
}

$('chat-title').onclick = (e) => {
  e.stopPropagation()
  const menu = $('chat-menu')
  if (menu.hidden) renderChatMenu()
  menu.hidden = !menu.hidden
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#chat-menu')) $('chat-menu').hidden = true
})
$('new-chat').onclick = newChat

// ---------------------------------------------------------------------------------------------
// What a message changed: the files before it, against the files before the next one (or now).

/** The text files as they were after a message, or null while it is still being worked on (or no longer known). */
function filesAfter(item) {
  const items = chat().items
  const i = items.indexOf(item)
  if (i < 0) return null
  for (let j = i + 1; j < items.length; j++) if (items[j].kind === 'user') return items[j].before || null
  return running ? null : project.files
}

function changesOf(before, after) {
  const out = []
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[path] === after[path]) continue
    out.push({ path, status: before[path] === undefined ? 'added' : after[path] === undefined ? 'deleted' : 'modified', before: before[path] || '', after: after[path] || '' })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/** A line-by-line diff of two texts: [{ t: ' ' | '-' | '+', text }], with long unchanged runs folded to '…'. */
function lineDiff(from, to) {
  const A = from ? from.split('\n') : []
  const B = to ? to.split('\n') : []
  let start = 0
  while (start < A.length && start < B.length && A[start] === B[start]) start++
  let end = 0
  while (end < A.length - start && end < B.length - start && A[A.length - 1 - end] === B[B.length - 1 - end]) end++
  const a = A.slice(start, A.length - end)
  const b = B.slice(start, B.length - end)
  const ops = A.slice(0, start).map((text) => ({ t: ' ', text }))
  if (a.length * b.length > 0 && a.length * b.length <= 4_000_000 && a.length < 65535 && b.length < 65535) {
    // Longest common subsequence of the changed middle.
    const w = b.length + 1
    const L = new Uint16Array((a.length + 1) * w)
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i * w + j] = a[i] === b[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1])
    let i = 0
    let j = 0
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        ops.push({ t: ' ', text: a[i++] })
        j++
      } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) ops.push({ t: '-', text: a[i++] })
      else ops.push({ t: '+', text: b[j++] })
    }
    while (i < a.length) ops.push({ t: '-', text: a[i++] })
    while (j < b.length) ops.push({ t: '+', text: b[j++] })
  } else {
    for (const text of a) ops.push({ t: '-', text })
    for (const text of b) ops.push({ t: '+', text })
  }
  for (const text of A.slice(A.length - end)) ops.push({ t: ' ', text })
  // Three lines of context around each change.
  const near = ops.map(() => false)
  ops.forEach((o, k) => {
    if (o.t === ' ') return
    for (let d = Math.max(0, k - 3); d <= Math.min(ops.length - 1, k + 3); d++) near[d] = true
  })
  const out = []
  ops.forEach((o, k) => {
    if (near[k]) out.push(o)
    else if (out.length && out[out.length - 1].t !== '…') out.push({ t: '…', text: '' })
    else if (!out.length) out.push({ t: '…', text: '' })
  })
  return out
}

function openDiff(changes) {
  const list = $('diff-files')
  const body = $('diff-body')
  list.textContent = ''
  const show = (c) => {
    list.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.path === c.path))
    body.textContent = ''
    for (const o of lineDiff(c.before, c.after)) {
      const row = document.createElement('div')
      row.className = 'diff-line' + (o.t === '+' ? ' add' : o.t === '-' ? ' del' : o.t === '…' ? ' gap' : '')
      row.textContent = o.t === '…' ? '…' : o.t + ' ' + o.text
      body.appendChild(row)
    }
  }
  for (const c of changes) {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.path = c.path
    const mark = document.createElement('span')
    mark.className = 'diff-status ' + c.status
    mark.textContent = { added: 'A', modified: 'M', deleted: 'D' }[c.status]
    b.append(mark, document.createTextNode(' ' + c.path))
    b.onclick = () => show(c)
    list.appendChild(b)
  }
  $('diff-title').textContent = changes.length + (changes.length === 1 ? ' file changed' : ' files changed')
  if (changes[0]) show(changes[0])
  $('diffbox').showModal()
}
$('diff-close').onclick = () => $('diffbox').close()

// ---------------------------------------------------------------------------------------------
// Restore: put the game and the chat back to how they were before a message.

let lastRestore = null
function restore(item) {
  if (running) return
  const c = chat()
  const at = c.items.indexOf(item)
  if (at < 0 || !item.before || item.mark === undefined) return
  lastRestore = { chatId: c.id, files: project.files, messages: c.messages, items: c.items, contextTokens: c.contextTokens }
  project.files = JSON.parse(JSON.stringify(item.before))
  const joined = item.keep && c.messages[item.mark]
  c.messages = c.messages.slice(0, item.mark)
  if (joined) c.messages.push(joined.parts ? { ...joined, parts: joined.parts.slice(0, item.keep) } : { ...joined, content: joined.content.slice(0, item.keep) })
  c.items = c.items.slice(0, at)
  c.contextTokens = 0
  // An answer from the card is given on the card, which is open again.
  $('input').value = item.answer ? '' : item.text
  save()
  renderChat()
  renderFiles()
  runGame()
  $('restored').hidden = false
}

$('undo-restore').onclick = () => {
  if (!lastRestore || running) return
  const c = project.chats.find((x) => x.id === lastRestore.chatId)
  if (c) Object.assign(c, { messages: lastRestore.messages, items: lastRestore.items, contextTokens: lastRestore.contextTokens })
  project.files = lastRestore.files
  lastRestore = null
  $('input').value = ''
  $('restored').hidden = true
  save()
  renderChat()
  renderFiles()
  runGame()
}

// ---------------------------------------------------------------------------------------------
// Files attached to a message: pictures (a sketch of a level, a game to match) go to the model as
// images; text and code files go inside the message for it to read. Other files cannot be used
// by a browser game made of text files, so they are turned away with a reason.

let pendingFiles = []
// As in the app: up to 10 files a message, 25 MB in all. Pictures go to the model to look at; text and
// code files travel inside the message; anything else (a sound, a model, a PDF…) is kept in the project
// for the agent to use.
const MAX_FILES_PER_MESSAGE = 10
const MAX_ATTACH_BYTES = 25 * 1024 * 1024
const MAX_TEXT_FILE = 200_000
/** An attached picture is kept in the project as it is when it is at most this big (a sprite, a sheet). */
const MAX_KEPT_PICTURE = 4 * 1024 * 1024
const TEXT_FILE = /\.(txt|md|markdown|js|mjs|cjs|ts|jsx|tsx|json|html|htm|css|csv|tsv|xml|svg|yaml|yml|toml|ini|glsl|frag|vert|lua|py|gd|cs|java|c|cpp|h|rb|go|rs|log)$/i
const pendingBytes = () => pendingFiles.reduce((n, f) => n + (f.size || 0), 0)

async function readPicture(file) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const draw = (max, quality) => {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', quality)
    }
    const out = { kind: 'image', name: file.name, mediaType: 'image/jpeg', data: draw(1568, 0.85).split(',')[1], thumb: draw(160, 0.7), size: file.size }
    // The picture itself too, so the agent can put it in the game (a sprite keeps its transparency).
    if (file.size <= MAX_KEPT_PICTURE) out.raw = { type: file.type, data: base64Of(new Uint8Array(await file.arrayBuffer())), width: img.naturalWidth, height: img.naturalHeight }
    return out
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function attach(list) {
  const refused = []
  for (const f of [...list]) {
    if (pendingFiles.length >= MAX_FILES_PER_MESSAGE) {
      refused.push('Up to ' + MAX_FILES_PER_MESSAGE + ' files per message.')
      break
    }
    if (pendingBytes() + f.size > MAX_ATTACH_BYTES) {
      refused.push(f.name + " can't be attached: the files on one message can be up to " + MAX_ATTACH_BYTES / 1024 / 1024 + ' MB in all.')
      continue
    }
    try {
      if (/^image\/(png|jpeg|webp|gif)$/.test(f.type)) pendingFiles.push(await readPicture(f))
      else if ((TEXT_FILE.test(f.name) || /^text\//.test(f.type) || f.type === 'application/json') && f.size <= MAX_TEXT_FILE) pendingFiles.push({ kind: 'text', name: f.name, text: await f.text(), size: f.size })
      else pendingFiles.push({ kind: 'file', name: f.name, type: f.type || 'application/octet-stream', data: base64Of(new Uint8Array(await f.arrayBuffer())), size: f.size })
    } catch (e) {
      refused.push('Could not read ' + f.name + '.')
    }
  }
  renderPending()
  if (refused.length) toast(refused.join(' '))
}

/** A free path for an attached file in the project, keeping its name readable. */
function attachmentPath(name) {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10) : ''
  const base = (dot > 0 ? name.slice(0, dot) : name).replace(/[^\w.-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60) || 'file'
  let path = ATTACH_DIR + base + ext
  for (let n = 2; assets()[path] || project.files[path] !== undefined; n++) path = ATTACH_DIR + base + '-' + n + ext
  return path
}

/** Keeps a message's attached files in the project. Returns what was kept (path, picture or not) and what could not be. */
function keepAttachments(files) {
  const kept = []
  for (const f of files) {
    const data = f.kind === 'file' ? { type: f.type, data: f.data } : f.kind === 'image' && f.raw ? f.raw : null
    if (!data) continue
    const path = attachmentPath(f.name)
    try {
      putAsset(path, data.type, data.data, data.width ? { width: data.width, height: data.height } : {})
      kept.push({ path, image: f.kind === 'image' })
    } catch (e) {
      kept.push({ name: f.name, failed: e.message })
    }
  }
  return kept
}

/** What the agent is told about the files kept from a message. */
function attachmentNote(kept) {
  const saved = kept.filter((k) => k.path)
  const failed = kept.filter((k) => k.failed)
  let note = ''
  if (saved.length)
    note +=
      '\n\nThe user attached ' +
      (saved.length === 1 ? 'a file' : saved.length + ' files') +
      ' to this message, saved in the project:\n' +
      saved.map((k) => '- ' + k.path + (k.image ? ' (picture, shown above)' : '')).join('\n') +
      '\nIf one belongs in the game (art, sound, a level, data), copy it into place with copy_file, such as into assets/, rather than using it from .mirg/: files there are not shared with the game.'
  if (failed.length) note += '\n\n(' + failed.map((k) => k.name + ' could not be kept: ' + k.failed).join(' ') + ')'
  return note
}

/** A picture the agent saw (a screenshot), shown on its line in the chat. Only the latest few are kept, to spare the browser's storage. */
function keepShot(item, url) {
  item.shot = url
  const withShots = chat().items.filter((i) => i.kind === 'tool' && i.shot)
  for (const old of withShots.slice(0, Math.max(0, withShots.length - 6))) {
    delete old.shot
    refresh(old)
  }
  renderCover()
}

function renderPending() {
  // The files wait under whichever box is on screen: the start page's or the chat's.
  for (const id of ['pending', 'start-pending']) {
    $(id).innerHTML = ''
    $(id).hidden = true
  }
  const box = $('start').hidden ? $('pending') : $('start-pending')
  box.hidden = !pendingFiles.length
  pendingFiles.forEach((p, i) => {
    const wrap = document.createElement('div')
    wrap.className = 'pic'
    let img
    if (p.kind === 'image') {
      img = document.createElement('img')
      img.src = p.thumb
      img.alt = 'Attached picture'
    } else {
      img = document.createElement('span')
      img.className = 'doc'
      img.textContent = p.name
      img.title = p.name
    }
    const x = document.createElement('button')
    x.type = 'button'
    x.textContent = '×'
    x.title = 'Remove'
    x.onclick = () => {
      pendingFiles.splice(i, 1)
      renderPending()
    }
    wrap.append(img, x)
    box.appendChild(wrap)
  })
}

$('attach').onclick = () => $('attach-input').click()
$('start-attach').onclick = () => $('attach-input').click()
$('attach-input').onchange = (e) => {
  attach(e.target.files || [])
  e.target.value = ''
}
$('start-text').addEventListener('paste', (e) => {
  const files = [...((e.clipboardData && e.clipboardData.files) || [])]
  if (!files.length) return
  e.preventDefault()
  attach(files)
})
$('start-form').addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return
  e.preventDefault()
  $('start-form').classList.add('dropping')
})
$('start-form').addEventListener('dragleave', (e) => {
  if (!$('start-form').contains(e.relatedTarget)) $('start-form').classList.remove('dropping')
})
$('start-form').addEventListener('drop', (e) => {
  if (!hasFiles(e)) return
  e.preventDefault()
  $('start-form').classList.remove('dropping')
  attach(e.dataTransfer.files)
})
$('input').addEventListener('paste', (e) => {
  const files = [...((e.clipboardData && e.clipboardData.files) || [])]
  if (!files.length) return
  e.preventDefault()
  attach(files)
})
const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files')
$('chat').addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return
  e.preventDefault()
  $('chat').classList.add('dropping')
})
$('chat').addEventListener('dragleave', (e) => {
  if (!$('chat').contains(e.relatedTarget)) $('chat').classList.remove('dropping')
})
$('chat').addEventListener('drop', (e) => {
  if (!hasFiles(e)) return
  e.preventDefault()
  $('chat').classList.remove('dropping')
  attach(e.dataTransfer.files)
})

function renderQueue() {
  const box = $('queue')
  box.innerHTML = ''
  box.hidden = !queue.length
  if (!queue.length) {
    queuePaused = false
    return
  }
  const label = document.createElement('div')
  label.className = 'label'
  label.textContent = queuePaused ? 'Queue paused' : 'Next up (' + queue.length + ')'
  if (queuePaused && !running) {
    const resume = document.createElement('button')
    resume.type = 'button'
    resume.className = 'linklike'
    resume.textContent = ' Resume'
    resume.onclick = () => {
      queuePaused = false
      nextQueued()
    }
    label.appendChild(resume)
  }
  box.appendChild(label)
  queue.forEach((q, i) => {
    const row = document.createElement('div')
    row.className = 'item'
    const span = document.createElement('span')
    span.textContent = q.text || q.files.length + ' file(s)'
    const x = document.createElement('button')
    x.type = 'button'
    x.className = 'icon-btn'
    x.textContent = '✕'
    x.title = 'Remove from the queue'
    x.onclick = () => {
      queue.splice(i, 1)
      renderQueue()
    }
    row.append(span, x)
    box.appendChild(row)
  })
}

// ---------------------------------------------------------------------------------------------
// Voice input, like the app: the microphone streams to a live speech-to-text service and words
// appear in the box as they are recognized. Mirg's server hands out a one-use pass, and the
// seconds spoken are charged to the plan.

const VOICE_RATE = 16_000
const VOICE_MAX_MS = 110_000
let voice = null

const joinWords = (...parts) => parts.map((p) => p.trim()).filter(Boolean).join(' ')

function micState(button, state) {
  button.classList.toggle('recording', state === 'recording')
  button.disabled = state === 'starting' || state === 'working'
  const label = state === 'recording' ? 'Stop listening' : state === 'starting' ? 'Starting…' : state === 'working' ? 'Finishing…' : 'Speak your message'
  button.title = label
  button.setAttribute('aria-label', label)
  button.setAttribute('aria-pressed', String(state === 'recording'))
}

function voiceEnd(v) {
  if (voice === v) voice = null
  clearTimeout(v.limit)
  v.stream.getTracks().forEach((t) => t.stop())
  v.context.close().catch(() => undefined)
  const ws = v.socket
  if (ws) {
    ws.onmessage = ws.onclose = ws.onerror = null
    if (ws.readyState <= 1) ws.close()
  }
  const seconds = v.samples / VOICE_RATE
  if (seconds > 0) call('POST', '/voice/usage', { seconds }).catch(() => undefined)
  v.samples = 0
  micState(v.button, 'idle')
}

async function voiceStop(v) {
  if (!v || v.stopping) return
  v.stopping = true
  micState(v.button, 'working')
  v.stream.getTracks().forEach((t) => t.stop())
  const ws = v.socket
  if (ws && ws.readyState === 1) {
    const done = new Promise((resolve) => (v.onFinal = resolve))
    ws.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: VOICE_RATE }))
    await Promise.race([done, sleep(2500)])
    // If the service never confirmed the last phrase, what it had heard so far still counts.
    if (v.partial.trim()) v.box.value = v.kept = joinWords(v.kept, v.partial)
  }
  voiceEnd(v)
}

async function voiceStart(button) {
  if (voice) return voiceStop(voice)
  if (!session()) {
    try {
      await signIn()
    } catch (e) {
      return
    }
  }
  const box = $(button.dataset.mic)
  micState(button, 'starting')
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (e) {
    micState(button, 'idle')
    toast('Mirg could not use the microphone. Allow it for mirg.ai in your browser (the icon left of the address), then try again.')
    return
  }
  const context = new AudioContext({ sampleRate: VOICE_RATE })
  const v = { button, box, stream, context, socket: null, samples: 0, kept: box.value, partial: '', onFinal: null, stopping: false }
  voice = v
  v.limit = setTimeout(() => voiceStop(v), VOICE_MAX_MS)
  try {
    const { token: pass } = await call('POST', '/voice/token', {})
    const query = new URLSearchParams({ model_id: 'scribe_v2_realtime', audio_format: 'pcm_' + VOICE_RATE, commit_strategy: 'vad', vad_silence_threshold_secs: '0.6', token: pass })
    const ws = new WebSocket('wss://api.elevenlabs.io/v1/speech-to-text/realtime?' + query)
    v.socket = ws
    await new Promise((resolve, reject) => {
      const giveUp = setTimeout(() => reject(new Error('Voice input took too long to start. Try again.')), 10_000)
      ws.onerror = () => reject(new Error('Could not reach the voice service. Check your connection and try again.'))
      ws.onclose = () => reject(new Error('The voice service closed the connection. Try again.'))
      ws.onmessage = (e) => {
        let m = {}
        try {
          m = JSON.parse(String(e.data))
        } catch (err) {}
        switch (m.message_type) {
          case 'session_started':
            clearTimeout(giveUp)
            resolve()
            break
          case 'partial_transcript':
            v.partial = m.text || ''
            box.value = joinWords(v.kept, v.partial)
            break
          case 'committed_transcript':
          case 'committed_transcript_with_timestamps':
            v.partial = ''
            if (m.text && m.text.trim()) box.value = v.kept = joinWords(v.kept, m.text)
            if (v.onFinal) v.onFinal()
            break
          case 'insufficient_audio_activity':
          case 'commit_throttled':
          case 'warning':
            if (v.onFinal) v.onFinal()
            break
          default:
            if (m.error) {
              clearTimeout(giveUp)
              reject(new Error(m.message_type === 'quota_exceeded' ? 'Voice input is at capacity right now. Try again later.' : 'Voice input stopped unexpectedly. Try again.'))
              if (voice === v) {
                toast('Voice input stopped unexpectedly. Try again.')
                voiceEnd(v)
              }
            }
        }
      }
    })
    ws.onclose = () => voice === v && voiceEnd(v)
  } catch (e) {
    voiceEnd(v)
    toast(e.message)
    return
  }
  if (voice !== v) return
  // Raw samples straight from the microphone, sent on as 16-bit audio every few milliseconds.
  const tap = context.createScriptProcessor(2048, 1, 1)
  tap.onaudioprocess = (e) => {
    if (voice !== v || v.stopping || !v.socket || v.socket.readyState !== 1) return
    const samples = e.inputBuffer.getChannelData(0)
    const pcm = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-1, Math.min(1, samples[i])) * 0x7fff
    const bytes = new Uint8Array(pcm.buffer)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    v.samples += pcm.length
    v.socket.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: btoa(bin), commit: false, sample_rate: VOICE_RATE }))
  }
  context.createMediaStreamSource(stream).connect(tap)
  tap.connect(context.destination)
  micState(button, 'recording')
  box.focus()
}

document.querySelectorAll('[data-mic]').forEach((b) => (b.onclick = () => voiceStart(b)))
window.addEventListener('pagehide', () => voice && voiceEnd(voice))

// ---------------------------------------------------------------------------------------------
// Code view: read and edit the files by hand.

let shownFile = null
let dirty = false

function renderFiles(focus) {
  if (!project) return
  const made = assets()
  const list = Object.keys(project.files)
    .sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : a.localeCompare(b)))
    .concat(Object.keys(made).sort())
  const has = (p) => project.files[p] !== undefined || made[p] !== undefined
  if (focus && has(focus)) shownFile = focus
  if (!shownFile || !has(shownFile)) shownFile = list[0] || null
  $('files').innerHTML = ''
  for (const p of list) {
    const li = document.createElement('li')
    li.textContent = p
    li.title = p
    if (p === shownFile) li.className = 'on'
    if (made[p] && made[p].library) li.classList.add('lib')
    li.onclick = () => {
      if (p === shownFile) return
      if (dirty && !confirm('Discard your unsaved changes to ' + shownFile + '?')) return
      setDirty(false)
      shownFile = p
      renderFiles()
    }
    $('files').appendChild(li)
  }
  const pic = shownFile && made[shownFile]
  if (!dirty)
    $('source').value = pic
      ? isAttachment(shownFile)
        ? 'A file you attached (' + assetLabel(pic) + ').\nThe agent can copy it into the game; it is not shared with it from here.'
        : 'A ' + assetLabel(pic).replace(/, /, ' (').replace(/$/, ')') + '.\nThe code uses it as "' + shownFile + '".' + (pic.library ? '\nFrom the Mirg Library (' + pic.library + '), CC0: free to use, change and sell. It is listed in LICENSES.txt.' : '')
      : shownFile
        ? project.files[shownFile]
        : ''
  $('source').placeholder = shownFile ? '' : 'No files yet.'
  $('source').readOnly = Boolean(running) || !shownFile || Boolean(pic)
}

function setDirty(on) {
  dirty = on
  $('code-bar').hidden = !on
}

function saveCode() {
  if (!dirty || !shownFile || running || assets()[shownFile]) return
  project.files[shownFile] = $('source').value
  setDirty(false)
  fileChanged(shownFile)
  runGame()
  if (chat()) addItem({ kind: 'notice', text: 'You edited ' + shownFile + '.' })
  // The agent should know, or it will work from what it remembers.
  const c = chat()
  c.pendingNote = (c.pendingNote || []).concat(shownFile)
}

$('source').addEventListener('input', () => setDirty(true))
$('source').addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    saveCode()
  } else if (e.key === 'Tab' && !e.shiftKey && !$('source').readOnly) {
    e.preventDefault()
    document.execCommand('insertText', false, '  ')
  }
})
$('save').onclick = saveCode
$('revert').onclick = () => {
  setDirty(false)
  renderFiles()
}

// A plain .zip (stored, not compressed) of every file, for keeping or opening in the desktop app.
const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function zip(files) {
  const now = new Date()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const parts = []
  const central = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = typeof text === 'string' ? utf8(text) : text
    const nameBytes = utf8(name)
    const crc = crc32(data)
    const local = new Uint8Array(30 + nameBytes.length)
    const v = new DataView(local.buffer)
    v.setUint32(0, 0x04034b50, true)
    v.setUint16(4, 20, true)
    v.setUint16(6, 0x0800, true)
    v.setUint16(10, time, true)
    v.setUint16(12, date, true)
    v.setUint32(14, crc, true)
    v.setUint32(18, data.length, true)
    v.setUint32(22, data.length, true)
    v.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    const entry = new Uint8Array(46 + nameBytes.length)
    const w = new DataView(entry.buffer)
    w.setUint32(0, 0x02014b50, true)
    w.setUint16(4, 20, true)
    w.setUint16(6, 20, true)
    w.setUint16(8, 0x0800, true)
    w.setUint16(12, time, true)
    w.setUint16(14, date, true)
    w.setUint32(16, crc, true)
    w.setUint32(20, data.length, true)
    w.setUint32(24, data.length, true)
    w.setUint16(28, nameBytes.length, true)
    w.setUint32(42, offset, true)
    entry.set(nameBytes, 46)
    parts.push(local, data)
    central.push(entry)
    offset += local.length + data.length
  }
  const size = central.reduce((n, e) => n + e.length, 0)
  const end = new Uint8Array(22)
  const e = new DataView(end.buffer)
  e.setUint32(0, 0x06054b50, true)
  e.setUint16(8, central.length, true)
  e.setUint16(10, central.length, true)
  e.setUint32(12, size, true)
  e.setUint32(16, offset, true)
  return new Blob([...parts, ...central, end], { type: 'application/zip' })
}

/** Everything in a download: the files, LICENSES.txt brought up to date, and the pictures, sounds, models and attachments. */
function downloadFiles(p) {
  return Object.assign({}, withLicenses(p.files), assetFiles(p, true))
}

$('download').onclick = () => {
  if (!project || !Object.keys(project.files).length) return alert('There are no files to download yet.')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(zip(downloadFiles(project)))
  a.download = (project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game') + '.zip'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

function showTab(tab) {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab))
  $('game-wrap').hidden = tab !== 'game'
  $('console').hidden = tab !== 'game'
  $('code').hidden = tab !== 'code'
  if (tab === 'code') renderFiles()
  if (tab === 'game') fitDevice()
}

function showPane(which) {
  $('panes').dataset.show = which
  document.querySelectorAll('#switch [data-show]').forEach((b) => b.classList.toggle('on', b.dataset.show === which))
  if (which === 'game') fitDevice()
}

document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)))
document.querySelectorAll('#switch [data-show]').forEach((b) => (b.onclick = () => showPane(b.dataset.show)))

// ---------------------------------------------------------------------------------------------
// Screens.

/** Games saved before chats existed had one conversation on the game itself. */
function migrate(p) {
  if (!p.chats) {
    const first = (p.items || []).find((i) => i.kind === 'user')
    p.chats = [{ id: newId(), title: first ? first.text.slice(0, 60) : 'New chat', messages: p.messages || [], items: p.items || [], updated: p.updated, contextTokens: 0 }]
    p.chatId = p.chats[0].id
    delete p.messages
    delete p.items
  }
  for (const c of p.chats) {
    for (const item of c.items) if (item.kind === 'step') Object.assign(item, { kind: 'tool', title: item.text })
    if (!c.provider && c.messages.length) c.provider = 'anthropic'
  }
  return p
}

async function showStart() {
  $('settings').hidden = true
  project = null
  if (frame) frame.remove()
  frame = null
  setDirty(false)
  $('studio').hidden = true
  $('start').hidden = false
  renderPending()
  clearInterval(commentsTimer)
  document.title = appsOn() ? 'Make anything in your browser · Mirg' : 'Make a game in your browser · Mirg'
  const all = (await myGames()).sort((a, b) => b.updated - a.updated)
  $('mine').hidden = !all.length
  $('cards').innerHTML = ''
  for (const p of all) {
    const card = document.createElement('div')
    card.className = 'card'
    const name = document.createElement('strong')
    name.textContent = p.name
    const info = document.createElement('span')
    info.className = 'fine'
    info.textContent = 'Edited ' + when(p.updated) + (p.share ? ' · Shared' : '')
    const row = document.createElement('div')
    row.className = 'row'
    const open = document.createElement('a')
    open.className = 'btn small primary'
    open.href = '#g=' + p.id
    open.textContent = 'Open'
    const del = document.createElement('button')
    del.className = 'linklike'
    del.type = 'button'
    del.textContent = 'Delete'
    del.onclick = async () => {
      if (!confirm('Delete "' + p.name + '" from this browser? This cannot be undone.' + (p.share ? ' The shared link keeps working.' : ''))) return
      await db.del(p.id)
      showStart()
    }
    row.append(open, del)
    // Ideas from players on a shared game: a badge that opens the game's Comments panel.
    if (p.share && session()) {
      call('POST', '/feedback/count', { slug: p.share.slug })
        .then((r) => {
          if (!r.count) return
          const badge = document.createElement('button')
          badge.type = 'button'
          badge.className = 'comments-new'
          badge.textContent = (r.count > 99 ? '99+' : r.count) + ' new'
          badge.title = 'Ideas from players for this game'
          badge.setAttribute('aria-label', 'Ideas from players for ' + p.name)
          badge.onclick = () => {
            commentsOnOpen = p.id
            location.hash = '#g=' + p.id
          }
          row.insertBefore(badge, del)
        })
        .catch(() => undefined)
    }
    card.append(name, info, row)
    $('cards').appendChild(card)
  }
  showPlayerIdeas(all)
  showRemixRequests()
}

// Ideas from players on everything this account shared, on the start page: the same suggestions as
// each project's Comments panel and the stats page (mirg.ai/stats). Mirg reads new comments at most
// every so often (POST /suggestions), so opening the start page often costs nothing extra.
async function showPlayerIdeas(all) {
  $('player-ideas').hidden = true
  if (!session() || !all.some((p) => p.share)) return
  let list
  try {
    list = (await call('POST', '/suggestions', {})).suggestions || []
  } catch {
    return
  }
  if (project || !list.length) return
  const box = $('player-ideas-list')
  box.innerHTML = ''
  for (const s of list) {
    const local = all.find((p) => p.share && p.share.slug === s.slug)
    const row = document.createElement('div')
    row.className = 'suggestion'
    const text = document.createElement('span')
    text.className = 'suggestion-body'
    text.textContent = s.body
    const from = document.createElement('span')
    from.className = 'suggestion-from'
    from.textContent = (s.title || s.slug) + ' · ' + s.comments + (s.comments === 1 ? ' player' : ' players') + (local ? '' : ' · made in another browser or the desktop app')
    text.appendChild(from)
    const dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.className = 'linklike'
    dismiss.textContent = 'Dismiss'
    dismiss.setAttribute('aria-label', 'Dismiss: ' + s.body)
    dismiss.onclick = () => {
      row.remove()
      if (!box.children.length) $('player-ideas').hidden = true
      call('POST', '/suggestions/resolve', { id: s.id, status: 'dismissed' }).catch(() => undefined)
    }
    row.append(text, dismiss)
    if (local) {
      const go = document.createElement('button')
      go.type = 'button'
      go.className = 'btn small'
      go.textContent = 'Fix it'
      go.setAttribute('aria-label', 'Fix it: ' + s.body)
      go.onclick = () => fixIdea(local, s)
      row.appendChild(go)
    }
    box.appendChild(row)
  }
  $('player-ideas').hidden = false
}

/** Open a project and ask the agent to make one player idea, marking it done. */
function fixIdea(p, s) {
  history.pushState(null, '', '#g=' + p.id)
  openProject(p)
  call('POST', '/suggestions/resolve', { id: s.id, status: 'accepted' }).catch(() => undefined)
  showPane('chat')
  $('input').value = fixPrompt([s])
  setTimeout(() => $('composer').requestSubmit(), 0)
}

/** Sent from the stats page's Fix it (/create?fix=<idea>&slug=<link name>): fix that idea in its project. */
async function fixFromStats(id, slug) {
  history.replaceState(null, '', '/create')
  if (!session()) {
    try {
      await signIn()
    } catch {
      return
    }
  }
  const p = (await myGames()).find((x) => x.share && x.share.slug === slug)
  if (!p) {
    toast("That one is not saved in this browser. Open it where you made it (another browser, or the Mirg desktop app, under Comments) to fix it there.")
    return
  }
  let s
  try {
    s = ((await call('POST', '/suggestions', {})).suggestions || []).find((x) => String(x.id) === id)
  } catch (e) {
    toast(e.message || 'The idea could not be loaded. Try again from the stats page.')
    return
  }
  if (!s) {
    history.replaceState(null, '', '#g=' + p.id)
    openProject(p)
    toast('That idea was already fixed or dismissed.')
    return
  }
  fixIdea(p, s)
}

function openProject(p) {
  $('settings').hidden = true
  project = migrate(p)
  $('start').hidden = true
  $('studio').hidden = false
  $('title').textContent = p.name
  document.title = p.name + ' · Mirg'
  renderWords()
  lastRestore = null
  $('restored').hidden = true
  queue = []
  renderQueue()
  pendingFiles = []
  renderPending()
  shownFile = null
  setDirty(false)
  renderPickers()
  renderChat()
  showTab('game')
  showPane('chat')
  runGame()
  checkComments()
  if (commentsOnOpen === p.id) openComments()
  commentsOnOpen = null
}

// ---------------------------------------------------------------------------------------------
// Comments: what players said about a shared game. Mirg reads new comments into suggestions; each can
// be sent to the agent in one click (Fix it) or dismissed. The same panel as the desktop app's.

let commentsCount = 0
let commentsTimer = null
// A game opened from its "new" badge on the start page opens with its Comments panel.
let commentsOnOpen = null

function showCommentsButton() {
  const b = $('comments-btn')
  b.hidden = !(project && project.share && session() && commentsCount > 0)
  b.textContent = (commentsCount > 99 ? '99+' : commentsCount) + ' new'
  b.setAttribute('aria-label', 'Comments from players, ' + commentsCount + ' new')
}

/** The count on the Comments button: a cheap check, no model. On opening a game, then every 5 minutes. */
function checkComments() {
  clearInterval(commentsTimer)
  commentsCount = 0
  showCommentsButton()
  if (!project || !project.share || !session()) return
  const id = project.id
  const check = () =>
    call('POST', '/feedback/count', { slug: project.share.slug })
      .then((r) => {
        if (project && project.id === id) {
          commentsCount = r.count || 0
          showCommentsButton()
        }
      })
      .catch(() => undefined)
  check()
  commentsTimer = setInterval(check, 5 * 60_000)
}

function fixPrompt(list) {
  const it = kindOf(project) === 'app' ? 'app' : 'game'
  const who = it === 'app' ? 'People using it' : 'Players'
  if (list.length === 1) return who + ' left comments on this ' + it + '. A change drawn from them: "' + list[0].body + '" Make this change if it suits the ' + it + ', and tell me what you did.'
  return who + ' left comments on this ' + it + '. Changes drawn from them:\n' + list.map((s, i) => i + 1 + '. ' + s.body).join('\n') + '\nMake these changes where they suit the ' + it + ', and tell me what you did for each.'
}

function ago(at) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60_000))
  if (mins < 60) return mins <= 1 ? 'just now' : mins + 'm ago'
  const hours = Math.round(mins / 60)
  return hours < 24 ? hours + 'h ago' : Math.round(hours / 24) + 'd ago'
}

async function openComments() {
  if (!project || !project.share) return
  const body = $('comments-body')
  body.innerHTML = '<p class="fine comments-loading">Reading new comments…</p>'
  $('commentsbox').showModal()
  let feedback
  try {
    feedback = await call('POST', '/feedback', { slug: project.share.slug })
  } catch (e) {
    body.innerHTML = ''
    const p = document.createElement('p')
    p.className = 'error'
    p.textContent = e.message || 'The comments could not be loaded.'
    body.appendChild(p)
    return
  }
  let showDone = false
  const resolve = (s, status) => {
    feedback.suggestions = feedback.suggestions.filter((x) => x.id !== s.id)
    if (status === 'accepted') feedback.done.unshift(s)
    call('POST', '/suggestions/resolve', { id: s.id, status }).catch(() => undefined)
  }
  const fix = (list) => {
    for (const s of list) resolve(s, 'accepted')
    commentsCount = feedback.suggestions.length
    showCommentsButton()
    $('commentsbox').close()
    showPane('chat')
    $('input').value = fixPrompt(list)
    $('composer').requestSubmit()
  }
  const el = (tag, cls, text) => {
    const x = document.createElement(tag)
    if (cls) x.className = cls
    if (text !== undefined) x.textContent = text
    return x
  }
  const draw = () => {
    // New comments were read just now, so the button counts only what is still waiting.
    commentsCount = feedback.suggestions.length
    showCommentsButton()
    body.innerHTML = ''
    const open = feedback.suggestions
    const head = el('div', 'comments-section-head')
    head.appendChild(el('h3', '', 'Suggestions'))
    if (open.length > 1) {
      const all = el('button', 'btn small primary', 'Fix all ' + open.length)
      all.type = 'button'
      all.onclick = () => fix(open.slice())
      head.appendChild(all)
    }
    body.appendChild(head)
    if (open.length) {
      body.appendChild(el('p', 'fine', 'Drawn from what players wrote. Fix it asks the agent to make the change, which uses your plan.'))
      for (const s of open) {
        const row = el('div', 'suggestion')
        const text = el('span', 'suggestion-body', s.body)
        text.appendChild(el('span', 'suggestion-from', s.comments + ' player' + (s.comments === 1 ? '' : 's')))
        const dismiss = el('button', 'linklike', 'Dismiss')
        dismiss.type = 'button'
        dismiss.setAttribute('aria-label', 'Dismiss: ' + s.body)
        dismiss.onclick = () => {
          resolve(s, 'dismissed')
          draw()
        }
        const go = el('button', 'btn small', 'Fix it')
        go.type = 'button'
        go.setAttribute('aria-label', 'Fix it: ' + s.body)
        go.onclick = () => fix([s])
        row.append(text, dismiss, go)
        body.appendChild(row)
      }
    } else {
      body.appendChild(el('p', 'fine', feedback.comments.length ? 'Nothing to change right now. New comments are read each time you open this.' : "No comments yet. Share your game's link and players can comment under it."))
    }
    if (feedback.done.length) {
      const done = el('div', 'comments-done')
      const t = el('button', 'linklike', '✓ Fixed (' + feedback.done.length + ')')
      t.type = 'button'
      t.setAttribute('aria-expanded', String(showDone))
      t.onclick = () => {
        showDone = !showDone
        draw()
      }
      done.appendChild(t)
      if (showDone) {
        const ul = el('ul')
        for (const s of feedback.done) ul.appendChild(el('li', '', s.body))
        done.appendChild(ul)
      }
      body.appendChild(done)
    }
    if (feedback.comments.length) {
      const fresh = feedback.comments.filter((c) => c.fresh).length
      const h = el('div', 'comments-section-head')
      h.appendChild(el('h3', '', 'What players wrote'))
      if (fresh) h.appendChild(el('span', 'comments-new-count', fresh + ' new'))
      body.appendChild(h)
      const ul = el('ul', 'comments-list')
      for (const c of feedback.comments) {
        const li = el('li', c.fresh ? 'fresh' : '')
        const meta = el('span', 'comment-meta', c.name + ' · ' + ago(c.at))
        if (c.fresh) meta.appendChild(el('span', 'comment-new', 'New'))
        li.append(meta, el('span', 'comment-body', c.body))
        ul.appendChild(li)
      }
      body.appendChild(ul)
    }
  }
  draw()
}
$('comments-btn').onclick = () => openComments()
$('comments-close').onclick = () => $('commentsbox').close()

async function route() {
  if (location.hash === '#settings') return showSettings()
  $('settings').hidden = true
  const id = /^#g=(.+)$/.exec(location.hash)
  if (!id) return showStart()
  if (project && project.id === id[1]) {
    $('start').hidden = true
    $('studio').hidden = false
    document.title = project.name + ' · Mirg'
    renderPickers()
    fitDevice()
    // The preview device was changed in Settings: the game's page learns it as it loads.
    if (frame && frame.dataset.device !== JSON.stringify(deviceInfo())) runGame()
    return
  }
  const p = (await myGames()).find((x) => x.id === id[1])
  if (!p) {
    history.replaceState(null, '', '/create')
    return showStart()
  }
  openProject(p)
}

window.addEventListener('hashchange', () => {
  // Settings can be opened while the agent works; it carries on in the background.
  const toSettings = location.hash === '#settings'
  const backToGame = project && location.hash === '#g=' + project.id
  if (running && !toSettings && !backToGame) {
    history.replaceState(null, '', project ? '#g=' + project.id : '/create')
    return
  }
  if (dirty && !toSettings && !backToGame && !confirm('Discard your unsaved code changes?')) return
  route()
})

function showSettings() {
  $('start').hidden = true
  $('studio').hidden = true
  $('settings').hidden = false
  document.title = 'Settings · Mirg'
  $('settings-back').href = project ? '#g=' + project.id : '/create'
  $('settings-back').textContent = project ? 'Back to ' + project.name : 'Back'
  const fill = (el, list, value, label) => {
    el.innerHTML = ''
    let group = null
    for (const x of list) {
      if (x.group && (!group || group.label !== x.group)) {
        group = document.createElement('optgroup')
        group.label = x.group
        el.appendChild(group)
      }
      const o = document.createElement('option')
      o.value = x.id
      o.textContent = label(x)
      ;(x.group ? group : el).appendChild(o)
    }
    el.value = value
  }
  const model = currentModel()
  fill($('pref-model'), MODELS, model, (m) => m.label + ' · ' + m.hint)
  fill($('pref-effort'), EFFORTS, settings.effort, (e) => e.label + ' · ' + e.hint)
  $('pref-effort').disabled = !hasEffort(model)
  fill($('pref-testing'), TESTING, settings.playtest, (t) => t.label + ' · ' + t.hint)
  renderDevicePicker()
  $('pref-model-always').checked = Boolean(settings.modelAlways)
  myGames()
    .then((all) => {
      const shared = all.filter((p) => p.share).length
      $('settings-games').textContent = all.length
        ? all.length + (all.length === 1 ? ' game' : ' games') + ' saved in this browser' + (shared ? ', ' + shared + ' shared' : '') + '. Clearing your browser\'s data for mirg.ai deletes them; shared games stay online.'
        : 'No games saved in this browser yet.'
    })
    .catch(() => undefined)
  renderAccountSettings()
  renderSupport()
}

/** "Ask a question or report a bug": emailed to support, who reply to the account's email. Signed in only. */
function renderSupport() {
  const s = session()
  $('support-body').hidden = !s
  if (s) $('support-replyto').textContent = 'We reply to ' + s.email + '.'
}
const supportStatus = (text, error) => {
  $('support-status').textContent = text
  $('support-status').className = error ? 'fine error' : 'fine'
}
$('support-open').onclick = () => {
  $('support-open').hidden = true
  $('support-form').hidden = false
  supportStatus('')
  $('support-text').focus()
}
$('support-cancel').onclick = () => {
  $('support-form').hidden = true
  $('support-open').hidden = false
}
$('support-form').addEventListener('change', (e) => {
  if (e.target.name === 'support-kind') {
    $('support-text').placeholder = e.target.value === 'bug' ? 'What happened, and what did you expect? Which game or step was it?' : 'What would you like to know?'
  }
})
$('support-form').onsubmit = async (e) => {
  e.preventDefault()
  const text = $('support-text').value.trim()
  if (!text) return supportStatus('Write your message first.', true)
  const kind = ($('support-form').querySelector('input[name="support-kind"]:checked') || {}).value || 'question'
  $('support-send').disabled = true
  $('support-send').textContent = 'Sending…'
  try {
    const { email } = await call('POST', '/support', { kind, text, context: supportContext() })
    $('support-text').value = ''
    $('support-form').hidden = true
    $('support-open').hidden = false
    supportStatus('Sent. We emailed you a copy and will reply to ' + email + '.')
  } catch (err) {
    supportStatus(err.message, true)
  } finally {
    $('support-send').disabled = false
    $('support-send').textContent = 'Send'
  }
}

/** Where a message was sent from, so support need not ask: the open game and this page's version. Not typed by the user. */
function supportContext() {
  const version = new URL(import.meta.url).searchParams.get('v') || '?'
  return [project ? 'Game: ' + project.name : 'No game open', 'Web builder v' + version + ' (' + (client() || 'web') + ')'].join(' · ')
}

/** The "?" in the bottom right of every screen: report a bug or ask a question without opening Settings. */
const helpStatus = (text, error) => {
  $('help-status').textContent = text
  $('help-status').className = error ? 'fine error' : 'fine'
}
function setHelpOpen(open) {
  $('help-panel').hidden = !open
  $('help-fab').classList.toggle('open', open)
  $('help-fab').setAttribute('aria-expanded', String(open))
  if (!open) return
  const s = session()
  $('help-form').hidden = !s
  helpStatus(s ? '' : 'Sign in to send a message from here, or email support@mirg.ai.')
  if (s) {
    $('help-replyto').textContent = 'We reply to ' + s.email + '.'
    $('help-text').focus()
  }
}
$('help-fab').onclick = () => setHelpOpen($('help-panel').hidden)
$('help-cancel').onclick = () => setHelpOpen(false)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('help-panel').hidden) setHelpOpen(false)
})
$('help-form').addEventListener('change', (e) => {
  if (e.target.name === 'help-kind') $('help-text').placeholder = e.target.value === 'bug' ? 'What happened, and what did you expect?' : 'What would you like to know?'
})
$('help-form').onsubmit = async (e) => {
  e.preventDefault()
  const text = $('help-text').value.trim()
  if (!text) return helpStatus('Write your message first.', true)
  const kind = ($('help-form').querySelector('input[name="help-kind"]:checked') || {}).value || 'bug'
  $('help-send').disabled = true
  $('help-send').textContent = 'Sending…'
  try {
    const { email } = await call('POST', '/support', { kind, text, context: supportContext() })
    $('help-text').value = ''
    $('help-form').hidden = true
    helpStatus('Got it, thanks. We emailed you a copy and will reply to ' + email + '.')
  } catch (err) {
    helpStatus(err.message, true)
  } finally {
    $('help-send').disabled = false
    $('help-send').textContent = 'Send'
  }
}

$('pref-model').onchange = (e) => {
  settings.model = e.target.value
  keepSettings()
  showSettings()
}
$('pref-effort').onchange = (e) => {
  settings.effort = e.target.value
  keepSettings()
}
$('pref-device').onchange = (e) => setDevice(e.target.value, settings.landscape)
$('pref-landscape').onchange = (e) => setDevice(settings.device, e.target.checked)
$('pref-testing').onchange = (e) => {
  settings.playtest = e.target.value
  keepSettings()
  renderPickers()
}
$('pref-model-always').onchange = (e) => {
  settings.modelAlways = e.target.checked
  keepSettings()
}

/** Whose games these are: each account sees only its own games in this browser. */
function owner() {
  const s = session()
  return s && s.email ? s.email.toLowerCase() : null
}

/** The signed-in account's games. Games made before accounts were kept apart go to whoever is signed in first. */
async function myGames() {
  const who = owner()
  if (!who) return []
  const all = await db.all().catch(() => [])
  for (const p of all)
    if (!p.owner) {
      p.owner = who
      db.put(p).catch(() => undefined)
    }
  return all.filter((p) => p.owner === who)
}

function blankProject(name) {
  const chatId = newId()
  return { id: newId(), owner: owner(), name, files: {}, chats: [{ id: chatId, title: 'New chat', messages: [], items: [], updated: Date.now(), contextTokens: 0 }], chatId, updated: Date.now(), share: null }
}

// The paywall test (see the paywall_test migration): accounts made during it have no free tokens, so
// Send first opens a pop-up with Pro and credits. The idea they typed waits, and goes out by itself
// once the plan or credits arrive. Closing it keeps the idea in the box. The server refuses anyway.
function walled() {
  return !!(me && me.paywall && me.plan === 'free' && !(me.credits && me.credits.leftMicros > 0) && !(me.bonus && me.bonus.leftMicros > 0))
}
let paywallWait = null
// "People are playing your game": on the free plan, once their most played game passes one of these
// play counts, say so once for each (remembered in this browser) and offer Pro, when it means the most.
// Play tokens (the play_tokens migration), on any plan: when other people's plays of their games earned
// them free tokens, /me says so (reward) and the same pop-up says it once, before the play count.
const PLAY_MILESTONES = [10, 25, 50, 100, 250, 500, 1000]
function playsMilestone() {
  const game = me && me.plan === 'free' && !me.suspended && me.played
  if (!game) return null
  const hit = PLAY_MILESTONES.filter((n) => game.plays >= n).pop()
  if (!hit) return null
  const key = 'mirg-plays-prompt:' + (me.email || '')
  let shown = 0
  try {
    shown = Number(localStorage.getItem(key)) || 0
  } catch (e) {}
  return hit > shown ? { game, hit, key } : null
}
function playsDue() {
  const r = me && !me.suspended && me.reward
  if (r && r.micros > 0) return { reward: r, game: { slug: r.slug, title: r.title } }
  return playsMilestone()
}
function playsPrompt() {
  const box = $('plays')
  const due = playsDue()
  // Not in the middle of a build, and never on top of another window.
  if (!box || !due || running || document.querySelector('dialog[open]')) return
  const free = me.plan === 'free'
  // The play count would say much the same right after, so it counts as said too.
  const count = due.reward ? playsMilestone() : due
  try {
    if (count) localStorage.setItem(count.key, String(count.hit))
  } catch (e) {}
  if (due.reward) {
    me.reward = null
    call('POST', '/rewards/seen').catch(() => undefined)
  }
  if (free) call('POST', '/track', { kind: 'plays_seen' }).catch(() => undefined)
  const title = due.game.title || 'Your game'
  $('plays-title').textContent = 'People are playing ' + title + '!'
  if (due.reward) {
    const earned = fmtTokens(mirgTokens(due.reward.micros))
    $('plays-text').textContent =
      (due.reward.count > 1
        ? 'Other people keep playing your games, so here are '
        : 'Other people have played ' + title + ' ' + due.reward.plays.toLocaleString() + ' times, so here are ') +
      earned +
      ' free tokens to keep building. They last 30 days.'
  } else {
    $('plays-text').textContent = title + ' has been played ' + due.game.plays.toLocaleString() + ' times. Nice work.'
  }
  // Pro is offered on the free plan only.
  $('plays-pro').hidden = !free
  $('plays-actions').hidden = !free
  $('plays-ask').hidden = !free
  $('plays-close').textContent = free ? 'Not now' : 'Close'
  $('plays-pro').textContent = 'Keep making it better with Pro: ' + (planTokens('pro').replace(/ a month\. $/, '') || '2M tokens') + ' every month for $20, and it fills back up each month. Cancel any time.'
  $('plays-open').href = (location.origin || 'https://mirg.ai') + '/play?g=' + encodeURIComponent(due.game.slug)
  const note = $('plays-note')
  const say = (text) => {
    note.textContent = text
    note.hidden = !text
  }
  say('')
  const ask = askParentSlot()
  $('plays-ask').replaceChildren(ask)
  const parent = $('plays-parent')
  parent.setAttribute('aria-expanded', 'false')
  parent.onclick = () => ask.toggle(parent, 'pro')
  const pro = $('plays-go-pro')
  pro.disabled = false
  pro.onclick = async () => {
    call('POST', '/track', { kind: 'plays_click' }).catch(() => undefined)
    // Opened now, while the click still counts, so the browser does not block it as a pop-up.
    const tab = window.open('', '_blank')
    pro.disabled = true
    say('')
    try {
      const { url } = await call('POST', '/billing/checkout?plan=pro')
      if (!/^https:\/\//.test(url)) throw new Error('The checkout page address was not valid.')
      if (tab) tab.location.href = url
      else location.href = url
      say('Checkout opened in a new tab. After paying, come back here: your plan updates within a minute.')
    } catch (e) {
      if (tab) tab.close()
      say(e.message)
    } finally {
      pro.disabled = false
    }
  }
  $('plays-close').onclick = () => box.close()
  box.showModal()
}

function paywall() {
  if (paywallWait) return paywallWait
  const box = $('paywall')
  const note = $('paywall-note')
  const say = (text) => {
    note.textContent = text
    note.hidden = !text
  }
  say('')
  $('paywall-title').textContent = appsOn() ? 'Your idea is ready to build' : 'Your game is ready to build'
  const pro = planTokens('pro').replace(/ a month\. $/, '')
  if (pro) $('paywall-pro-text').textContent = pro + ' every month. Fills back up each month, starts on Claude Opus, cancel any time.'
  call('POST', '/track', { kind: 'limit_seen' }).catch(() => undefined)
  paywallWait = new Promise((resolve) => {
    let timer = null
    const done = (paid) => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
      box.onclose = null
      if (box.open) box.close()
      paywallWait = null
      resolve(paid)
    }
    // After a checkout opens: look for the plan or credits now and then, and as soon as they come back to this tab.
    const check = async () => {
      await refreshMe()
      if (!walled()) done(true)
    }
    const watch = () => {
      if (timer) return
      timer = setInterval(check, 4000)
      window.addEventListener('focus', check)
    }
    const opened = 'Checkout opened in a new tab. When you have paid, come back here: Mirg starts building on its own.'
    $('paywall-pro').onclick = async () => {
      call('POST', '/track', { kind: 'upgrade_click' }).catch(() => undefined)
      const tab = window.open('', '_blank')
      say('')
      try {
        const { url } = await call('POST', '/billing/checkout?plan=pro')
        if (!/^https:\/\//.test(url)) throw new Error('The checkout page address was not valid.')
        if (tab) tab.location.href = url
        else location.href = url
        say(opened)
        watch()
      } catch (e) {
        if (tab) tab.close()
        say(e.message)
      }
    }
    const picker = creditPicker('Add ', async (dollars) => {
      const tab = window.open('', '_blank')
      say('')
      try {
        await buyCredits(dollars, tab)
        say(opened)
        watch()
      } catch (e) {
        say(e.message)
      }
    }, () => $('paywall-pro').click())
    $('paywall-credits').replaceChildren(picker)
    $('paywall-close').onclick = () => done(false)
    // Escape closes it too. A close event left over from the last time it closed arrives after it is open again: not that.
    box.onclose = () => {
      if (!box.open) done(false)
    }
    box.showModal()
  })
  return paywallWait
}

async function startGame(text) {
  text = text.trim()
  if (!text) return
  if (!session()) {
    try {
      await signIn()
    } catch (e) {
      return
    }
  }
  if (!me) await refreshMe()
  if (walled() && !(await paywall())) return
  // Files attached on the start page go with the first message, as in the app.
  const files = pendingFiles
  const p = blankProject(text.split(/\s+/).slice(0, 6).join(' ').replace(/[.,!?]+$/, '') || (appsOn() ? 'My project' : 'My game'))
  await db.put(p).catch(() => undefined)
  history.pushState(null, '', '#g=' + p.id)
  openProject(p)
  agent(text, files)
}

$('start-form').onsubmit = (e) => {
  e.preventDefault()
  startGame($('start-text').value)
}
$('start-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    startGame($('start-text').value)
  }
})
// Game or app, on the start page (only for accounts with apps turned on, until they launch).
const APP_IDEAS = [
  'A voice memo recorder where I can name, play back and download my recordings',
  'A habit tracker with daily check-ins and streaks, saved to my account',
  'A sign-up sheet for our bake sale where people add their name and what they will bring',
  'A flashcard maker that quizzes me, and uses AI to turn my notes into cards',
  'A chore chart for my kids with points and a weekly prize',
  'A bill splitter for a group dinner with tip and who paid what',
  'A class poll where everyone votes and sees the results',
  'A budget tracker with categories and a monthly chart',
  'A workout interval timer with rest beeps and my saved routines',
  'A recipe box that scales the ingredients for any number of servings',
  'A meeting recorder that writes down what was said and summarises it',
  'A packing list for trips that I can reuse and tick off'
]
// Apps are on once they launch for everyone (site.js), or for this account. The account's answer is
// remembered in this browser, so the page opens with the right wording instead of changing it once
// the account has loaded.
const APPS_KEY = 'mirg-web-apps'
function appsOn() {
  if (window.MIRG_APPS_LIVE === true || window.__MIRG_APPS_LIVE === true) return true
  if (me) {
    const on = Array.isArray(me.features) && me.features.includes('apps')
    if ((store.get(APPS_KEY) === '1') !== on) store.set(APPS_KEY, on ? '1' : null)
    return on
  }
  return Boolean(session()) && store.get(APPS_KEY) === '1'
}
/** With apps on: one box for anything, with ideas for games and apps alike. */
function renderStartKind() {
  const any = appsOn()
  $('start-title').innerHTML = any ? 'Make anything.<br />Just describe it.' : 'Make a game.<br />Just describe it.'
  $('start-lead').textContent = any
    ? "A game, an app for your phone, a tool for your class or team. Mirg's AI builds it, runs it, and fixes what's broken, right here in your browser. Then share a link anyone can open."
    : "Mirg's AI writes the game, runs it, and fixes what's broken, right here in your browser. Then share a link anyone can play."
  const mine = document.querySelector('#mine h2')
  if (mine) mine.textContent = any ? 'Your projects' : 'Your games'
  const mineNote = document.querySelector('#mine .fine')
  if (mineNote) mineNote.textContent = any ? 'Saved in this browser. Share one to keep a copy online.' : 'Saved in this browser. Share a game to keep a copy online.'
  if (!project) document.title = any ? 'Make anything in your browser · Mirg' : 'Make a game in your browser · Mirg'
  if (any !== shownAny) {
    shownAny = any
    showIdeas()
  }
  if (project) renderWords()
}
let shownAny = false

/** Three ideas picked at random from the list, so the start page is different each visit. */
function showIdeas() {
  const pool = (appsOn() ? IDEAS.concat(APP_IDEAS) : IDEAS).slice()
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  $('ideas').innerHTML = ''
  for (const idea of pool.slice(0, 3)) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = idea
    b.onclick = () => {
      $('start-text').value = idea
      $('start-text').focus()
    }
    $('ideas').appendChild(b)
  }
  $('start-text').placeholder = pool[3]
}
showIdeas()
renderStartKind()
$('more-ideas').onclick = showIdeas

$('errors').onclick = () => fixErrors(false)

$('composer').onsubmit = (e) => {
  e.preventDefault()
  const text = $('input').value.trim()
  if ((!text && !pendingFiles.length) || !project) return
  return sendMessage(text)
}

/** Sends a message, or queues it while the agent works. From the box below the chat (with its files), or an answer from a question card (`sent`: what the agent reads). */
async function sendMessage(text, files, sent) {
  if (!session()) {
    try {
      await signIn()
    } catch (ex) {
      return
    }
  }
  if (walled() && !(await paywall())) return
  const c = chat()
  if (c.pendingNote && c.pendingNote.length) {
    const note = '\n\n[The user edited ' + [...new Set(c.pendingNote)].join(', ') + ' by hand since your last turn. Read it before changing it.]'
    if (sent) sent += note
    else text += note
    c.pendingNote = []
  }
  if (!files) {
    files = pendingFiles
    pendingFiles = []
    renderPending()
    $('input').value = ''
  }
  if (running) {
    queue.push({ text, files, sent })
    renderQueue()
    return
  }
  agent(text || (files.some((f) => f.kind === 'image') ? 'Here is a picture.' : 'Here is a file.'), files, sent)
}
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    $('composer').requestSubmit()
  }
})
$('stop').onclick = () => running && running.abort()
$('restart').onclick = () => runGame()
$('stop-game').onclick = () => stopGame()
$('mute').onclick = () => setGameMuted(!gameMuted)
showMuted()
$('home').onclick = (e) => {
  if (running && !confirm('Mirg is still working on this game. Leave anyway?')) e.preventDefault()
  else if (running) running.abort()
}

// ---------------------------------------------------------------------------------------------
// Sharing: the same upload as the desktop app, so the game lands on play.mirg.ai.

// Tags: up to 5 short words people find the game by. Mirg's AI suggests them when a game is shared
// for the first time; the creator adds and removes freely. The server tidies them and refuses
// offensive ones.
let shareTags = []
const TAGS_MAX = 5
function tidyTag(text) {
  return String(text).toLowerCase().replace(/^#+/, '').replace(/[^\p{L}\p{N} &'-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 24).trim()
}
function renderTags() {
  const list = $('share-tag-list')
  list.textContent = ''
  for (const tag of shareTags) {
    const chip = document.createElement('span')
    chip.className = 'tag-chip'
    chip.textContent = tag
    const x = document.createElement('button')
    x.type = 'button'
    x.setAttribute('aria-label', 'Remove ' + tag)
    x.textContent = '×'
    x.onclick = () => {
      shareTags = shareTags.filter((t) => t !== tag)
      renderTags()
    }
    chip.appendChild(x)
    list.appendChild(chip)
  }
  $('share-tag-input').hidden = shareTags.length >= TAGS_MAX
}
function addTag(text) {
  const tag = tidyTag(text)
  if (!tag || shareTags.includes(tag) || shareTags.length >= TAGS_MAX) return
  shareTags.push(tag)
  renderTags()
}
$('share-tag-input').addEventListener('keydown', (e) => {
  const input = e.target
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault()
    addTag(input.value)
    input.value = ''
  } else if (e.key === 'Backspace' && !input.value && shareTags.length) {
    shareTags.pop()
    renderTags()
  }
})
$('share-tag-input').addEventListener('blur', (e) => {
  if (e.target.value.trim()) {
    addTag(e.target.value)
    e.target.value = ''
  }
})
// The game's code for the AI to read: index.html first, then its scripts, cut short.
function codeForSuggestion(files) {
  const names = Object.keys(files).filter((n) => typeof files[n] === 'string' && /\.(html?|m?js)$/i.test(n))
  names.sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : 0))
  let out = ''
  for (const n of names) {
    if (out.length > 24000) break
    out += '\n// ' + n + '\n' + files[n]
  }
  return out.slice(0, 24000)
}
async function suggestDetails(withDescription, p = project) {
  const title = titleOf(p.files) || p.name
  return call('POST', '/share/suggest', { title, code: codeForSuggestion(p.files), description: withDescription })
}
$('share-describe').onclick = async () => {
  const b = $('share-describe')
  b.disabled = true
  b.textContent = 'Writing…'
  try {
    const out = await suggestDetails(true)
    if (out.description) $('share-description').value = out.description
    if (!shareTags.length && out.tags) {
      for (const t of out.tags) addTag(t)
    }
  } catch (e) {
    toast(e.message)
  } finally {
    b.disabled = false
    b.textContent = 'Write it with AI'
  }
}

/** A picture of the running game for its card on the games page, or null if it cannot be taken. */
async function snapshot() {
  if (!frame) {
    if (!project.files['index.html']) return null
    await runGame()
    await sleep(2500)
  }
  const reply = await ask({ type: 'snapshot' }, 4000)
  const url = reply && reply.ok ? reply.value : null
  if (!url || url.length < 3000) return null
  // An all-black or blank frame says nothing about the game.
  return (await looksBlank(url)) ? null : url
}

async function looksBlank(url) {
  try {
    const img = new Image()
    // Not img.decode(): a browser can put that off while the tab is in the background.
    const ok = await Promise.race([
      new Promise((resolve) => {
        img.onload = () => resolve(true)
        img.onerror = () => resolve(false)
        img.src = url
      }),
      sleep(2000).then(() => null)
    ])
    if (ok === null) return false
    if (!ok) return true
    const c = document.createElement('canvas')
    c.width = 32
    c.height = 18
    const x = c.getContext('2d')
    x.drawImage(img, 0, 0, 32, 18)
    const d = x.getImageData(0, 0, 32, 18).data
    let min = 255
    let max = 0
    for (let i = 0; i < d.length; i += 4) {
      const v = (d[i] + d[i + 1] + d[i + 2]) / 3
      min = Math.min(min, v)
      max = Math.max(max, v)
    }
    return max - min < 6
  } catch (e) {
    return true
  }
}

/** When the game cannot be pictured: a card with its name. */
function titleCard(title) {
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
  let size = 64
  x.font = '700 ' + size + 'px -apple-system, Segoe UI, Roboto, sans-serif'
  while (x.measureText(title).width > 700 && size > 28) x.font = '700 ' + (size -= 4) + 'px -apple-system, Segoe UI, Roboto, sans-serif'
  x.fillText(title, 400, 210)
  x.fillStyle = 'rgba(255,255,255,0.6)'
  x.font = '500 22px -apple-system, Segoe UI, Roboto, sans-serif'
  x.fillText('Made with Mirg', 400, 290)
  return c.toDataURL('image/jpeg', 0.85)
}

/** A picture the user picked, cropped to the games page's 16:9 card. */
async function readCover(file) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const w = 800
    const h = 450
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const x = c.getContext('2d')
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight)
    const dw = img.naturalWidth * scale
    const dh = img.naturalHeight * scale
    x.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
    return c.toDataURL('image/jpeg', 0.85)
  } finally {
    URL.revokeObjectURL(url)
  }
}

let sharePicture = null
function showSharePicture(url, note) {
  sharePicture = url
  $('share-picture').src = url || ''
  $('share-picture').hidden = !url
  $('share-picture-note').textContent = note || ''
}

let pictureTicket = 0
async function takeSharePicture() {
  const ticket = ++pictureTicket
  const forProject = project
  showSharePicture(null, 'Taking a picture of it…')
  const shot = await snapshot().catch(() => null)
  // A picture that arrives after the box moved on to something else is not used.
  if (ticket !== pictureTicket || forProject !== project || !$('sharebox').open) return
  if (shot) showSharePicture(shot, 'A picture of it as it is now.')
  else showSharePicture(titleCard(titleOf(project.files) || project.name), "It couldn't be pictured, so it gets a card with its name. Take a picture when it shows something, or upload your own.")
}

$('share-retake').onclick = async () => {
  if (project.cover) {
    delete project.cover
    save()
  }
  showTab('game')
  await takeSharePicture()
}
$('share-upload').onclick = () => $('share-upload-input').click()
$('share-upload-input').onchange = async (e) => {
  const f = e.target.files && e.target.files[0]
  e.target.value = ''
  if (!f) return
  try {
    project.cover = await readCover(f)
    pictureTicket++
    save()
    showSharePicture(project.cover, 'Your picture. It shows on mirg.ai.')
  } catch (err) {
    toast('Could not read that picture. Try a PNG or JPEG.')
  }
}

$('share').onclick = async () => {
  if (!project) return
  if (!project.files['index.html']) {
    alert(kindOf(project) === 'app' ? 'There is no app to share yet. Describe one in the chat first.' : 'There is no game to share yet. Describe one in the chat first.')
    return
  }
  if (!session()) {
    try {
      await signIn()
    } catch (e) {
      return
    }
  }
  $('share-error').hidden = true
  $('share-progress').textContent = ''
  const shared = project.share
  $('share-link').hidden = !shared
  // Remixing: on for a first share; once shared, as last shared until Mirg's server says (below).
  shareRemix = null
  remixKnown = !shared
  $('share-remix').checked = shared ? shared.remix === true : true
  showShareSecrets()
  renderShareMore()
  if (shared) {
    $('share-url').value = shared.url
    $('share-open').href = shared.url
    $('share-listed').checked = shared.listed !== false
  }
  // In the Mirg iPhone app once it passes Mirg's phone check, unless the maker said no.
  $('share-phone').checked = !(shared && shared.phoneOptOut)
  showPhoneStatus(null)
  // Game or app: what the maker picked, or Mirg's guess (below), or (never picked) an app when it
  // uses the toolkit. The maker can always change it.
  $('share-kind-row').hidden = !appsOn()
  setKindNote('')
  showShareKind()
  $('share-go').disabled = false
  // Tags and description as last shared; a game with no tags yet gets Mirg's suggestions.
  shareTags = shared && Array.isArray(shared.tags) ? shared.tags.slice(0, TAGS_MAX) : []
  $('share-description').value = (shared && shared.description) || ''
  descriptionTyped = false
  $('share-tags-note').textContent = ''
  renderTags()
  $('sharebox').showModal()
  // Shared already: what Mirg has for it now, the description it wrote and the phone check.
  if (shared) refreshShareDetails(project, true)
  // Mirg's AI suggests tags for something not tagged yet, and whether it is a game or an app for
  // something not shared or picked yet (like the tags, the maker can change it).
  const guessKind = appsOn() && !shared && !project.kind
  if (!shareTags.length || guessKind) {
    const asked = project
    if (!shareTags.length) $('share-tags-note').textContent = 'Suggesting tags…'
    if (guessKind) setKindNote('Mirg is checking…')
    suggestDetails(false)
      .then((out) => {
        if (project !== asked) return
        if (guessKind && !project.kind && !project.share) {
          project.kind = out.kind === 'app' ? 'app' : 'game'
          save()
          showShareKind()
          renderShareMore()
          setKindNote('Mirg\'s guess. Change it if it is wrong.')
        }
        if (shareTags.length) return
        for (const t of out.tags || []) addTag(t)
        $('share-tags-note').textContent = shareTags.length ? 'Suggested by Mirg. Remove any, or add your own.' : ''
      })
      .catch(() => {
        $('share-tags-note').textContent = ''
        if (guessKind) setKindNote('')
      })
  }
  if (project.cover) showSharePicture(project.cover, 'Your picture. It shows on mirg.ai.')
  else await takeSharePicture()
}
/** Whether the maker typed in the description box since the Share window opened. */
let descriptionTyped = false
$('share-description').addEventListener('input', () => (descriptionTyped = true))
/** The note under "Game or app": Mirg's guess, and for a project on the toolkit, where it plays. */
function setKindNote(text) {
  const toolkit = usesToolkit(project) ? "It uses Mirg's sign-in, saving or AI: it plays on mirg.ai, not in the iPhone app." : ''
  $('share-kind-note').textContent = [text, toolkit].filter(Boolean).join(' ')
}
/** What each fixable phone-check reason asks the agent to do (as in the app). */
const PHONE_FIXES = {
  touch: 'Make the whole game playable with a finger: add touch controls that suit it (tap, swipe or large on-screen buttons that show only on touch devices), and keep the keyboard and mouse controls.',
  screen: 'Make it fit a phone screen: add <meta name="viewport" content="width=device-width, initial-scale=1">, fill the screen in portrait and landscape, and keep important things clear of the notch.',
  broken: 'Find out why it might not load or start on a phone (missing files, errors in the console, something that waits for a key press) and fix it.',
  unclear: 'Make sure it plays well on a phone: touch controls for everything, a layout that fits a small screen, and sound that starts on the first touch.'
}
/** "a", "a and b", "a, b and c". */
const joinClauses = (parts) => (parts.length < 2 ? parts[0] || '' : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1])
/**
 * The ready request "Fix it for phones" puts in the chat box (never sent by itself: it spends
 * tokens, so the maker presses send): why the phone check left the game out, and what to do.
 */
function phoneFixRequest(reasons) {
  const fixes = reasons.filter((r) => r.kind === 'fix')
  const steps = fixes.map((r) => PHONE_FIXES[r.code]).filter(Boolean)
  return (
    "Mirg's phone check left this game out of the Mirg iPhone app because " + joinClauses(fixes.map((r) => r.text)) + '. Fix that:\n' +
    steps.map((t) => '- ' + t).join('\n') +
    '\nCheck it in the phone preview with touch input. When it works, remind me to press "Update shared game" in the Share window, so Mirg checks the new version for the iPhone app.'
  )
}
/** The server's iPhone standing, or one made from the older fields (an older server sends only those). */
function phoneStandingOf(details) {
  const p = details && details.phone
  if (p && ['in', 'checking', 'out', 'off'].includes(p.status)) {
    const reasons = (Array.isArray(p.reasons) ? p.reasons : []).filter((r) => r && typeof r.text === 'string' && r.text.trim() && ['fix', 'rule', 'mirg'].includes(r.kind))
    return { status: p.status, reasons }
  }
  const old = details && details.phoneStatus
  return { status: old === 'in' ? 'in' : old === 'waiting' ? 'checking' : old === 'not_passed' ? 'out' : 'off', reasons: [] }
}
/** Mirg's terms, where they ask that a maker has the rights to everything they share. */
const TERMS_SHARING = 'https://mirg.ai/terms#sharing'
/**
 * Under the iPhone tick: where it is with the Mirg iPhone app (as in the app). Out: why, in two
 * kinds. What the iPhone app does not allow names the rule (the iPhone app's and the App Store's;
 * Mirg's own terms only for other companies' characters or brands, where they ask for the rights to
 * everything shared). What the maker can fix says so, with a ready fix for the chat box. Either way a
 * new version is checked again when it is shared, and the game still plays on mirg.ai.
 */
let phoneFixable = false
function showPhoneStatus(details) {
  const box = $('share-phone-status')
  const standing = phoneStandingOf(details)
  box.replaceChildren()
  box.className = 'share-phone-note ' + standing.status
  phoneFixable = false
  const line = (text, cls) => {
    const p = document.createElement('p')
    if (cls) p.className = cls
    p.textContent = text
    box.appendChild(p)
    return p
  }
  if (standing.status === 'in') line('In the Mirg iPhone app.')
  else if (standing.status === 'checking') line('Mirg is checking it for the iPhone app. This takes a few minutes.', 'fine')
  else if (standing.status === 'out') {
    const rules = standing.reasons.filter((r) => r.kind === 'rule')
    const fixes = standing.reasons.filter((r) => r.kind === 'fix')
    const byMirg = standing.reasons.some((r) => r.kind === 'mirg')
    const head = document.createElement('strong')
    head.textContent = 'Not in the iPhone app.'
    box.appendChild(head)
    if (byMirg) line('Mirg left this version out of the iPhone app.')
    if (rules.length) {
      const p = line("It can't go in the iPhone app because " + joinClauses(rules.map((r) => r.text)) + ". The Mirg iPhone app and the App Store don't allow that")
      p.dataset.kind = 'rule'
      if (rules.some((r) => r.code === 'brands')) {
        const a = document.createElement('a')
        a.href = TERMS_SHARING
        a.target = '_blank'
        a.rel = 'noopener'
        a.textContent = "Mirg's terms"
        p.append(', and ', a, ' ask that you have the rights to everything you share')
      }
      p.append('. It still plays on mirg.ai and by its link.')
    }
    if (fixes.length) {
      const words = joinClauses(fixes.map((r) => r.text))
      const p = line(rules.length || byMirg ? 'It may also not play well on phones: ' + words + '.' : words.charAt(0).toUpperCase() + words.slice(1) + '. Fix this and share again to get it into the iPhone app.')
      p.dataset.kind = 'fix'
    }
    line('Each new version you share is checked again.', 'fine')
    if (fixes.length) {
      phoneFixable = true
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'btn small'
      b.id = 'share-phone-fix'
      b.textContent = 'Fix it for phones'
      b.onclick = () => fixForPhones(standing.reasons)
      box.appendChild(b)
    }
  }
  box.hidden = !box.childNodes.length
  // One phone button at a time: the ready fix replaces the general "Make it work on phones".
  if (project) $('share-phones-row').hidden = kindOf(project) === 'app' || phoneFixable
}
/** The phone check's fix, ready in the chat box: the maker reads it and presses send. */
function fixForPhones(reasons) {
  const text = phoneFixRequest(reasons)
  const input = $('input')
  const draft = input.value.trim()
  input.value = draft ? draft + '\n\n' + text : text
  input.dispatchEvent(new Event('input', { bubbles: true }))
  $('sharebox').close()
  input.focus()
}
/**
 * What Mirg has for a shared project (POST /share/details/get): the phone check's status and, when
 * `fillDescription` and the box is still empty and untouched, the description Mirg wrote for it.
 * Failures are ignored (an older server has no such route).
 */
function refreshShareDetails(p, fillDescription) {
  if (!p.share) return
  call('POST', '/share/details/get', { slug: p.share.slug })
    .then((d) => {
      if (project !== p || !$('sharebox').open || !d) return
      if (fillDescription && typeof d.description === 'string' && d.description.trim() && !descriptionTyped && !$('share-description').value.trim()) {
        $('share-description').value = d.description.trim().slice(0, 300)
      }
      showPhoneStatus(d)
      if (d.remix && typeof d.remix === 'object') {
        shareRemix = d.remix
        remixKnown = true
        $('share-remix').checked = Boolean(d.remix.on)
        if (p.share) {
          p.share.remix = Boolean(d.remix.on)
          save()
        }
        showShareRemix()
      }
    })
    .catch(() => undefined)
}
/** The Share window's wording for a game or an app. The iPhone tick is for games not on the toolkit: the iPhone app shows only those. */
function showShareKind() {
  const isApp = kindOf(project) === 'app'
  const shared = project.share
  $('share-kind').value = isApp ? 'app' : 'game'
  $('share-title').textContent = isApp ? 'Share your app' : 'Share your game'
  $('share-lead').textContent = isApp ? 'Anyone with the link can use it, on a computer or a phone.' : 'Anyone with the link can play it, on a computer or a phone.'
  $('share-phone-row').hidden = isApp || usesToolkit(project)
  $('share-description').placeholder = isApp ? 'What does the app do, and who is it for?' : 'What do you do in the game, and what makes it fun?'
  $('share-description-hint').textContent = isApp ? 'shown under the app; if empty, Mirg writes one' : 'shown under the game; if empty, Mirg writes one'
  $('share-go').textContent = shared ? (isApp ? 'Update shared app' : 'Update shared game') : 'Share'
  showShareRemix()
}
$('share-kind').onchange = () => {
  if (!project) return
  project.kind = $('share-kind').value === 'app' ? 'app' : 'game'
  save()
  setKindNote('')
  showShareKind()
  renderShareMore()
}
$('share-close').onclick = () => $('sharebox').close()

/** What Mirg's server said about remixing the shared project (/share/details/get or /share/remix), once it has. */
let shareRemix = null
/** Whether the remix switch shows what the server has (or what the maker just picked): only then does an update send it. */
let remixKnown = false
/** Why a share can't be remixed although the switch may be on (the server's `blocked`), in the maker's words. */
function remixBlockedWords(blocked, keyFiles) {
  const what = kindOf(project) === 'app' ? 'app' : 'game'
  if (blocked === 'built') return "This was shared from a build, so its code can't be remixed yet."
  if (blocked === 'key') return 'Mirg found what looks like a secret key in ' + (joinClauses((keyFiles || []).slice(0, 5)) || 'its code') + '. Remove it and share again before others can remix this.'
  if (blocked === 'locked') return "This remix was made with its maker's yes, so it can't be remixed again."
  if (blocked === 'chain') return 'The ' + what + " this remixes doesn't allow remixing right now, so this one can't be remixed either."
  return ''
}
/**
 * The Share window's remix part: "Let others remix this" and what it means, why remixing is blocked,
 * and for a remix the credit to the original maker (which can't be removed) and, until Mirg sees
 * enough changes, that it stays off the games page and the iPhone app.
 */
function showShareRemix() {
  const p = project
  if (!p) return
  const r = shareRemix
  const what = kindOf(p) === 'app' ? 'app' : 'game'
  $('share-remix-about').textContent = 'Anyone on Mirg can copy this ' + what + ' and make their own version, with credit to you. You can turn this off any time; remixes already made stay up.'
  // The credit: as Mirg's server has it once shared, before that from the copy's note.
  const from = r ? r.from : p.remix && !p.remix.own ? { slug: p.remix.slug, title: p.remix.title, handle: p.remix.handle } : null
  const credit = $('share-remix-credit')
  credit.replaceChildren()
  if (from && from.title) {
    const em = document.createElement('em')
    if (from.slug) {
      const a = document.createElement('a')
      a.href = '/play?g=' + encodeURIComponent(from.slug)
      a.target = '_blank'
      a.rel = 'noopener'
      a.textContent = from.title
      em.appendChild(a)
    } else em.textContent = from.title
    credit.append('Remix of ', em, (from.handle ? ' by @' + from.handle : '') + '. The credit shows on your play page.')
  }
  credit.hidden = !credit.childNodes.length
  $('share-remix-changed').hidden = !(r && r.from && r.changed !== true)
  const blocked = (r && r.blocked) || null
  $('share-remix').disabled = blocked === 'built'
  $('share-remix-blocked').textContent = remixBlockedWords(blocked, r && r.keyFiles)
  $('share-remix-blocked').classList.remove('error')
  $('share-remix-blocked').hidden = !blocked
}
/** Files that look like they have a secret key in them: a warning, never a stop (Mirg's server keeps it from being remixed). */
function showShareSecrets() {
  const keys = secretFiles(project)
  const what = kindOf(project) === 'app' ? 'app' : 'game'
  const names = keys.length > 3 ? keys.slice(0, 3).join(', ') + ' and ' + (keys.length - 3) + ' more' : joinClauses(keys)
  $('share-secret').textContent = keys.length ? names + (keys.length === 1 ? ' has' : ' have') + ' what looks like a secret key. Anyone can read a shared ' + what + "'s code: remove the key before sharing, or others can't remix it." : ''
  $('share-secret').hidden = !keys.length
}
// Switched on something shared already, it changes at once (POST /share/remix); before the first
// share, it is sent with it.
$('share-remix').onchange = async () => {
  const p = project
  const box = $('share-remix')
  remixKnown = true
  if (!p || !p.share) return
  const on = box.checked
  box.disabled = true
  try {
    const out = await call('POST', '/share/remix', { slug: p.share.slug, remix: on })
    p.share.remix = Boolean(out.remix)
    save()
    shareRemix = Object.assign({ from: null, changed: null }, shareRemix, { on: Boolean(out.remix), blocked: out.blocked || null, keyFiles: out.keyFiles || [] })
    if (project === p) {
      box.checked = Boolean(out.remix)
      showShareRemix()
    }
  } catch (e) {
    if (project === p) {
      box.checked = !on
      box.disabled = Boolean(shareRemix && shareRemix.blocked === 'built')
      $('share-remix-blocked').textContent = e.message
      $('share-remix-blocked').classList.add('error')
      $('share-remix-blocked').hidden = false
    }
  }
}

/** What the "Make it work on phones" button asks the agent to do (as in the app). */
const PHONE_REQUEST =
  'Make this game work well on phones, because people will open its share link on one. Keep the keyboard and mouse controls, and add touch controls that suit this game (tap, swipe or large on-screen buttons that show only on touch devices). Fill the screen, handle rotation, keep important things clear of the notch, and start sound on the first touch. Check it in the phone preview with touch input. When it works, remind me to press "Update shared game" in the Share window, so the link gets the new version and Mirg checks it for the Mirg iPhone app.'

/** Whether a game uses Mirg's leaderboards (the MirgScores helper). */
const usesLeaderboards = (p) => Object.keys(p.files).some((f) => /\.(html?|m?js)$/i.test(f) && p.files[f].includes('MirgScores'))

/** The Share window's extras, as in the app: make it work on phones, reset the leaderboards, stop sharing. */
function renderShareMore() {
  const p = project
  const isApp = kindOf(p) === 'app'
  $('share-phones-row').hidden = isApp || phoneFixable
  $('share-reset-row').hidden = !(p.share && usesLeaderboards(p))
  $('share-reset-note').textContent = 'This game has public leaderboards.'
  $('share-reset-cancel').hidden = true
  $('share-reset').textContent = 'Reset leaderboards'
  $('share-reset').classList.remove('danger')
  delete $('share-reset').dataset.sure
  $('share-stop').hidden = !p.share
}
$('share-phones').onclick = () => {
  $('sharebox').close()
  if (running) {
    queue.push({ text: PHONE_REQUEST, files: [] })
    renderQueue()
  } else agent(PHONE_REQUEST)
}
$('share-reset').onclick = async () => {
  const b = $('share-reset')
  const p = project
  if (!p.share) return
  // Asked once more first, since it cannot be undone.
  if (!b.dataset.sure) {
    b.dataset.sure = '1'
    b.classList.add('danger')
    $('share-reset-note').textContent = 'This removes every score for good.'
    $('share-reset-cancel').hidden = false
    return
  }
  b.disabled = true
  try {
    await call('POST', '/share/scores/reset', { slug: p.share.slug })
    renderShareMore()
    $('share-reset-note').textContent = 'The leaderboards are empty again.'
  } catch (e) {
    renderShareMore()
    $('share-reset-note').textContent = e.message
  } finally {
    b.disabled = false
  }
}
$('share-reset-cancel').onclick = () => renderShareMore()
$('share-stop').onclick = async () => {
  const p = project
  if (!p.share) return
  if (!confirm('Stop sharing "' + (titleOf(p.files) || p.name) + '"? The link stops working and it comes off mirg.ai. It stays here, and you can share it again (with a new link).')) return
  $('share-stop').disabled = true
  $('share-error').hidden = true
  try {
    await call('DELETE', '/share/' + encodeURIComponent(p.share.slug))
    p.share = null
    save()
    $('share-link').hidden = true
    $('share-progress').textContent = 'Stopped sharing. The link no longer works.'
    showShareKind()
    renderShareMore()
    showCommentsButton()
  } catch (e) {
    $('share-error').textContent = e.message
    $('share-error').hidden = false
  } finally {
    $('share-stop').disabled = false
  }
}
$('share-copy').onclick = () => {
  navigator.clipboard && navigator.clipboard.writeText($('share-url').value).catch(() => undefined)
  $('share-url').select()
  $('share-copy').textContent = 'Copied'
  setTimeout(() => ($('share-copy').textContent = 'Copy'), 1500)
}
/** What an app's code uses that Mirg must ask visitors about first: the microphone, camera, location or screen. Kept in step with appPermissions in src/main/appPermissions.ts. */
function appPermissions(files) {
  const code = Object.keys(files)
    .filter((f) => /\.(html?|m?js)$/i.test(f))
    .map((f) => files[f])
    .join('\n')
  const out = []
  const screen = /getDisplayMedia/.test(code)
  // Recording the screen (and its sound) needs no microphone; only getUserMedia or speech reaches it.
  const media = screen ? /getUserMedia|webkitSpeechRecognition|SpeechRecognition/.test(code) : /getUserMedia|MediaRecorder|webkitSpeechRecognition|SpeechRecognition/.test(code)
  if (media && /audio\s*:|MediaRecorder|SpeechRecognition/.test(code)) out.push('microphone')
  // The screen's own { video: true } is not the camera: only video asked of getUserMedia is.
  const userMedia = screen ? code.replace(/getDisplayMedia\s*\(\s*\{[^)]*\}\s*\)/g, '') : code
  if (/getUserMedia/.test(code) && /video\s*:/.test(userMedia)) out.push('camera')
  if (/navigator\.geolocation/.test(code)) out.push('geolocation')
  if (screen) out.push('screen')
  return out
}
$('share-form').onsubmit = async (e) => {
  e.preventDefault()
  const p = project
  $('share-go').disabled = true
  $('share-error').hidden = true
  try {
    const title = titleOf(p.files) || p.name
    const kind = kindOf(p)
    // On the toolkit, a game is hosted like an app (and kept out of the iPhone app), so it asks
    // visitors about the same devices; it is still listed and worded as a game (shown).
    const toolkit = usesToolkit(p)
    const permissions = kind === 'app' || toolkit ? appPermissions(p.files) : []
    const info = JSON.stringify(
      kind === 'app' ? { title, madeWith: 'Mirg', kind, permissions } : toolkit ? { title, madeWith: 'Mirg', kind: 'game', shown: 'game', toolkit: true, permissions } : { title, madeWith: 'Mirg' }
    )
    // LICENSES.txt, when there is one, goes with it up to date (the code libraries the page loads now).
    const bodies = Object.assign({}, p.files[LICENSES_FILE] !== undefined ? withLicenses(p.files) : p.files, assetFiles(p), { 'mirg-share.json': info })
    // The game's card on the games page.
    const picture = sharePicture || p.cover || titleCard(title)
    bodies['mirg-thumb.jpg'] = Uint8Array.from(atob(picture.split(',')[1]), (ch) => ch.charCodeAt(0))
    const bytes = (v) => (typeof v === 'string' ? utf8(v) : v)
    const files = Object.keys(bodies).map((path) => ({ path, size: bytes(bodies[path]).length }))
    const pending = $('share-tag-input').value.trim()
    if (pending) {
      addTag(pending)
      $('share-tag-input').value = ''
    }
    // Every shared game or app has a description: with the box empty, Mirg's AI writes one first (it
    // shows in the box, to edit and Update). Taking over 10 seconds or failing, it is shared without
    // one, and Mirg's server writes one within a few minutes.
    if (!$('share-description').value.trim()) {
      $('share-progress').textContent = 'Writing a description…'
      const out = await Promise.race([suggestDetails(true, p).catch(() => null), sleep(10_000).then(() => null)])
      const written = out && typeof out.description === 'string' ? out.description.trim().slice(0, 300) : ''
      if (written && project === p && !$('share-description').value.trim()) $('share-description').value = written
    }
    // The iPhone tick is for games not on the toolkit; unticked, the maker said no to the iPhone app.
    const phoneGame = kind === 'game' && !toolkit
    const opts = { listed: $('share-listed').checked, phone: phoneGame && $('share-phone').checked, tags: shareTags.slice(), description: $('share-description').value.trim(), kind, permissions, toolkit }
    if (phoneGame) opts.phoneOptOut = !$('share-phone').checked
    // Remixing: the switch, sent on a first share and, on an update, once Mirg's server has said what
    // it is (left out, the server keeps it). The web shares code, never a build. A copy says which
    // remix it came from, every time, so the credit to the original maker stays.
    // via: where it was shared from, kept with a first share (docs/publish-api.md).
    const remixOpts = { source: 'code', via: 'builder' }
    if (!p.share || remixKnown) remixOpts.remix = $('share-remix').checked
    if (p.remix && p.remix.copy) remixOpts.remixCopy = p.remix.copy
    const remixWas = p.share ? p.share.remix : undefined
    $('share-progress').textContent = 'Uploading ' + files.length + ' files…'
    const start = await call('POST', '/share/start', Object.assign({ slug: p.share ? p.share.slug : undefined, title, files }, opts, remixOpts))
    let done = 0
    const queue = start.uploads.slice()
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        let response = null
        for (let attempt = 0; attempt < 3 && !(response && response.ok); attempt++) {
          response = await fetch(next.url, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-upsert': 'true' }, body: bytes(bodies[next.path] || '') }).catch(() => null)
        }
        if (!response || !response.ok) throw new Error('Could not upload ' + next.path + '. Check your connection and try again.')
        done++
        $('share-progress').textContent = 'Uploaded ' + done + ' of ' + start.uploads.length + ' files'
      }
    }
    try {
      await Promise.all([worker(), worker(), worker(), worker()])
    } catch (err) {
      if (!p.share) await call('DELETE', '/share/' + encodeURIComponent(start.slug)).catch(() => undefined)
      throw err
    }
    // Mirg's checks of the new version (description, the phone check), started now rather than on
    // the server's next round. The answer does not matter.
    fetch(SUPABASE + '/functions/v1/share-review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: start.slug }) }).catch(() => {})
    p.share = Object.assign({ slug: start.slug, url: start.url }, opts)
    if ('remix' in remixOpts) p.share.remix = remixOpts.remix
    else if (remixWas !== undefined) p.share.remix = remixWas
    if (project === p) {
      remixKnown = remixKnown || 'remix' in remixOpts
      checkComments()
    }
    save()
    renderShareMore()
    $('share-progress').textContent = kind === 'app' ? 'Shared. Anyone with this link can use it:' : 'Shared. Anyone with this link can play it:'
    $('share-url').value = start.url
    $('share-open').href = start.url
    $('share-link').hidden = false
    if (project === p) {
      showShareKind()
      showPhoneStatus(null)
      refreshShareDetails(p, false)
    }
  } catch (err) {
    $('share-error').textContent = err.message
    $('share-error').hidden = false
    $('share-progress').textContent = ''
  } finally {
    $('share-go').disabled = false
  }
}
// ---------------------------------------------------------------------------------------------
// Remix (docs/remix-phase1-api.md): copy someone's shared game or app into a project of your own,
// with credit to its maker. The Remix button on mirg.ai/play opens /create?remix=<link name>.
// Copying is free: the files come straight from storage, and nothing here calls the AI.

/**
 * Text that looks like a secret key, as regex sources. Kept in step with
 * supabase/functions/_shared/remix.ts (SECRET_PATTERNS): the Share window warns about these, and
 * Mirg's server keeps a share that has one from being remixed.
 */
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
const SECRETS = new RegExp(SECRET_PATTERNS.map((p) => '(?:' + p.source + ')').join('|'))
/** The project's code files with something that looks like a secret key, as the server reads them (Mirg Library files under lib/ are Mirg's own). */
function secretFiles(p) {
  return Object.keys(p.files)
    .filter((f) => /\.(html?|m?js|css|json|txt|svg)$/i.test(f) && !/^lib\//.test(f) && typeof p.files[f] === 'string' && SECRETS.test(p.files[f]))
    .sort()
}

/** Files a copy keeps as text, to read and change like any code here; everything else is kept like a picture or a sound. */
const REMIX_TEXT = /\.(html?|m?js|css|json|txt|csv|svg|glsl|frag|vert|md)$/i
const REMIX_TYPES = Object.assign(
  { gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', flac: 'audio/flac', aac: 'audio/aac', mp4: 'video/mp4', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm', xml: 'application/xml' },
  LIB_TYPES
)
const REMIX_GAME_IDEAS = ['Give it a new look', 'Add a new level', 'Make it two players', 'Give it a new name']
const REMIX_APP_IDEAS = ['Change the colors', 'Add a feature', 'Give it a new name']

/**
 * The remix note in the agent's instructions while the project is a copy: what it came from, that it
 * is the user's own to change, that it need not read every file first (which saves their tokens),
 * a new name, and the original maker's credit. The same every turn, so the instructions stay cached.
 */
function remixPrompt(p) {
  const r = p && p.remix
  if (!r || !r.title) return ''
  const what = r.kind === 'app' ? 'app' : 'game'
  const aWhat = r.kind === 'app' ? 'an app' : 'a game'
  const title = String(r.title).slice(0, 80)
  const lines = [
    '# A remix',
    r.own
      ? `This project is a copy of "${title}", ${aWhat} the user made and shared on Mirg: a new project of theirs to change as they like.`
      : `This project is the user's own copy of "${title}", ${aWhat} by @${r.handle} shared on Mirg. It is theirs to change: help them make it their own.`
  ]
  if (r.description) lines.push('The original\'s description: ' + String(r.description).replace(/\s+/g, ' ').slice(0, 300))
  if (Array.isArray(r.files) && r.files.length) lines.push('The original\'s files' + (r.files.length >= 60 ? ' (the first 60)' : '') + ': ' + r.files.slice(0, 60).join(', ') + '.')
  lines.push(
    "- You don't need to read every file before the first change: read only the files the change needs.",
    `- If they haven't given it a new name yet, suggest one that fits what they are making (the <title> and any name shown in the ${what}).`
  )
  if (!r.own) lines.push(`- Never remove the credit to the original maker, @${r.handle}: Mirg shows "Remixed from ${title} by @${r.handle}" on its play page, and any credit in the ${what} itself stays too.`)
  return '\n\n' + lines.join('\n')
}

/** The welcome in the chat of a new copy: plain words and one-tap ideas that fill the message box (sending is up to the maker). No AI, no tokens. */
function remixWelcome(item) {
  const el = document.createElement('div')
  el.className = 'msg notice remix-welcome'
  const words = document.createElement('p')
  const em = document.createElement('em')
  em.textContent = item.title
  words.append('This is your copy of ', em, item.own || !item.handle ? '' : ' by @' + item.handle, '. What do you want to change?')
  const ideas = document.createElement('div')
  ideas.className = 'remix-ideas'
  for (const idea of item.app ? REMIX_APP_IDEAS : REMIX_GAME_IDEAS) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = idea
    b.onclick = () => {
      $('input').value = idea
      $('input').focus()
    }
    ideas.appendChild(b)
  }
  el.append(words, ideas)
  return el
}

/** Why something can't be remixed (POST /remix/state's reason), in one plain line. */
function remixReason(s) {
  const by = s.handle ? '@' + s.handle : 'its maker'
  const what = s.kind === 'app' ? 'app' : 'game'
  if (s.reason === 'built') return "This was shared from a build, so its code can't be remixed."
  if (s.reason === 'key') return "This can't be remixed until " + by + ' removes a secret key from its code.'
  if (s.reason === 'locked') return "This remix was made with its maker's yes, so it can't be remixed again."
  if (s.reason === 'chain') return 'The ' + what + " this remixes doesn't allow remixing right now, so this one can't be remixed either."
  if (s.reason === 'denied') return by + ' said no to remixing this.' + (s.askAgainAt ? ' You can ask again after ' + new Date(s.askAgainAt).toLocaleDateString() + '.' : '')
  if (s.reason === 'missing') return "This isn't shared any more."
  return "This can't be remixed."
}

/** The remix box: a heading with the title in italics, a line, and which buttons show. */
function remixShow(o) {
  const head = $('remix-title')
  head.replaceChildren(o.before || '')
  if (o.title) {
    const em = document.createElement('em')
    em.textContent = o.title
    head.append(em)
  }
  if (o.after) head.append(o.after)
  if (!head.textContent) head.textContent = 'Remix'
  $('remix-text').textContent = o.text || ''
  $('remix-text').hidden = !o.text
  $('remix-note').textContent = o.note || ''
  $('remix-note').hidden = !o.note
  $('remix-error').textContent = o.error || ''
  $('remix-error').hidden = !o.error
  $('remix-desktop').hidden = !o.desktop
  if (o.desktop) $('remix-desktop-go').href = 'mirg://remix/' + o.desktop
  $('remix-go').hidden = !o.go
  $('remix-go').textContent = o.go || ''
  $('remix-go').disabled = Boolean(o.busy || o.goDisabled)
  $('remix-cancel').textContent = o.go && !o.goDisabled ? 'Cancel' : 'Close'
  $('remix-cancel').disabled = Boolean(o.busy)
}

/** Resolves true when the box's main button is pressed, false when it is closed. */
function remixChoice() {
  const box = $('remixbox')
  return new Promise((resolve) => {
    const done = (yes) => {
      $('remix-go').onclick = null
      box.onclose = null
      resolve(yes)
    }
    $('remix-go').onclick = () => done(true)
    box.onclose = () => done(false)
  })
}
$('remix-cancel').onclick = () => $('remixbox').close()
// No closing it with Escape while files are being copied.
$('remixbox').addEventListener('cancel', (e) => {
  if ($('remix-cancel').disabled) e.preventDefault()
})

/**
 * Downloads a share's files into a project's text files and assets, four at a time, within the web
 * builder's limits (60 code files of up to 400 KB, 120 pictures, sounds and models, 100 MB). Returns
 * { files, assets }, or { tooBig: why } when it would not fit.
 */
async function remixDownload(start, progress) {
  const list = (start.files || [])
    .map((f) => String((f && f.path) || ''))
    .filter((path) => path && !/^\//.test(path) && !path.split('/').some((s) => s === '' || s === '.' || s === '..') && !path.startsWith('.mirg/') && path !== 'mirg-share.json' && path !== 'mirg-thumb.jpg')
  const code = list.filter((path) => REMIX_TEXT.test(path)).length
  if (code > MAX_FILES) return { tooBig: 'it has more than ' + MAX_FILES + ' code files' }
  if (list.length - code > MAX_ASSETS) return { tooBig: 'it has more than ' + MAX_ASSETS + ' pictures, sounds and models' }
  if (Number(start.bytes) > MAX_ASSET_TOTAL) return { tooBig: 'it is bigger than ' + MAX_ASSET_TOTAL / 1024 / 1024 + ' MB' }
  const files = {}
  const assets = {}
  let assetBytes = 0
  let tooBig = null
  let done = 0
  const queue = list.slice()
  const worker = async () => {
    for (let path = queue.shift(); path && !tooBig; path = queue.shift()) {
      const url = start.base + path.split('/').map(encodeURIComponent).join('/')
      let response = null
      for (let attempt = 0; attempt < 3 && !(response && response.ok); attempt++) response = await fetch(url).catch(() => null)
      if (!response || !response.ok) throw new Error('Could not copy ' + path + '. Check your connection and try again.')
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (REMIX_TEXT.test(path)) {
        if (bytes.length > MAX_FILE_BYTES) tooBig = path + ' is over ' + Math.round(MAX_FILE_BYTES / 1000) + ' KB'
        else files[path] = new TextDecoder().decode(bytes)
      } else {
        assetBytes += bytes.length
        if (assetBytes > MAX_ASSET_TOTAL) tooBig = 'its pictures, sounds and models come to more than ' + MAX_ASSET_TOTAL / 1024 / 1024 + ' MB'
        else assets[path] = { type: REMIX_TYPES[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream', data: base64Of(bytes) }
      }
      done++
      progress(done, list.length)
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  return tooBig ? { tooBig } : { files, assets, paths: list }
}

/**
 * /create?remix=<link name>: sign in first if needed, ask (Remix, Make a copy, or Ask the maker),
 * copy the files into a new project with a note of where it came from, and open it with the game
 * running and a welcome in the chat. Too big for the web, it offers the desktop app and makes nothing.
 */
async function remixFromLink(slug) {
  // "Make it harder", tapped on the play page: waits in the copy's message box, for the maker to send.
  const wish = (new URLSearchParams(location.search).get('idea') || '').slice(0, 300)
  const leave = () => {
    if (new URLSearchParams(location.search).has('remix')) history.replaceState(null, '', '/create' + location.hash)
  }
  if (!session()) {
    try {
      await signIn()
    } catch (e) {
      return leave()
    }
  }
  const box = $('remixbox')
  remixShow({ text: 'Checking…', busy: true })
  if (!box.open) box.showModal()
  let state
  try {
    state = await call('POST', '/remix/state', { slug })
  } catch (e) {
    remixShow({ error: e.message })
    await remixChoice()
    return leave()
  }
  const title = state.title || slug
  const by = state.handle ? ' by @' + state.handle : ''
  const maker = state.handle ? '@' + state.handle : 'The maker'
  const what = state.kind === 'app' ? 'app' : 'game'
  // Remixing is off: asking the maker, who sees only the asker's username.
  const askFlow = async () => {
    const head = { before: 'Remix ', title, after: by + '?' }
    remixShow(Object.assign({ text: maker + ' has remixing turned off for this ' + what + '. You can ask them to let you: they see only your username.', go: 'Ask the maker' }, head))
    while (await remixChoice()) {
      remixShow(Object.assign({ text: 'Asking…', go: 'Ask the maker', busy: true }, head))
      try {
        await call('POST', '/remix/ask', { slug })
        remixShow(Object.assign({ text: 'Asked. Once ' + maker + ' says yes, you can remix it from its page.', go: 'Asked', goDisabled: true }, head))
      } catch (e) {
        // It can be remixed after all (the maker just turned it on): start again.
        if (e.info && e.info.type === 'mirg_remix_open') return remixFromLink(slug)
        remixShow(Object.assign({ error: e.message, go: 'Ask the maker' }, head))
        continue
      }
      await remixChoice()
      break
    }
    leave()
  }
  if (state.can === 'ask') return askFlow()
  if (state.can === 'asked') {
    remixShow({ before: 'Remix ', title, after: by + '?', text: 'You asked ' + (state.handle ? '@' + state.handle : 'its maker') + ' to let you remix this. Waiting for their answer.', go: 'Asked', goDisabled: true })
    await remixChoice()
    return leave()
  }
  if (state.can !== 'remix') {
    remixShow({ before: '', title, after: by, text: remixReason(state) })
    await remixChoice()
    return leave()
  }
  const own = Boolean(state.own)
  const confirmWords = own
    ? { before: 'Make a copy of ', title, after: '?', text: 'Copying is free. Changes use your Mirg tokens as usual.', go: 'Make a copy' }
    : { before: 'Remix ', title, after: by + '?', text: 'You get your own copy to change. Copying is free. Changes use your Mirg tokens as usual.', go: 'Remix' }
  remixShow(confirmWords)
  if (!(await remixChoice())) return leave()
  const progress = (n, of) => remixShow(Object.assign({}, confirmWords, { text: 'Copying ' + n + ' of ' + of + ' files…', busy: true }))
  let start
  let got
  try {
    remixShow(Object.assign({}, confirmWords, { text: 'Copying…', busy: true }))
    start = await call('POST', '/remix/start', { slug, target: 'web' })
    got = await remixDownload(start, progress)
    // The maker shared an update while it was copying: copy again (once), so it is never half of each.
    if (!got.tooBig) {
      const after = await call('POST', '/remix/state', { slug }).catch(() => null)
      if (after && after.version && start.version && after.version !== start.version) {
        start = await call('POST', '/remix/start', { slug, target: 'web' })
        got = await remixDownload(start, progress)
      }
    }
  } catch (e) {
    if (e.info && e.info.type === 'mirg_remix_off' && e.info.ask) return askFlow()
    remixShow({ before: confirmWords.before, title, after: confirmWords.after, error: e.message })
    await remixChoice()
    return leave()
  }
  if (got.tooBig) {
    remixShow({ before: '', title, after: ' is too big for Mirg on the web', text: "Mirg on the web can't hold it: " + got.tooBig + '. Remix it in the desktop app instead.', desktop: start.slug || slug })
    await remixChoice()
    return leave()
  }
  const name = (start.title || title) + (start.own ? ' copy' : ' remix')
  const p = blankProject(name)
  p.files = got.files
  p.assets = got.assets
  p.kind = start.kind === 'app' ? 'app' : 'game'
  // Where it came from, sent with every share of it (remixCopy) so the credit stays.
  p.remix = {
    copy: start.copy,
    slug: start.slug || slug,
    version: start.version,
    title: start.title || title,
    handle: start.handle || state.handle || null,
    description: start.description || null,
    kind: p.kind,
    own: Boolean(start.own),
    at: new Date().toISOString(),
    files: got.paths.slice(0, 60)
  }
  p.chats[0].items.push({ kind: 'remix', title: p.remix.title, handle: p.remix.handle, own: p.remix.own, app: p.kind === 'app' })
  await db.put(p).catch(() => undefined)
  box.onclose = null
  box.close()
  history.replaceState(null, '', '/create#g=' + p.id)
  openProject(p)
  if (wish && !$('input').value) $('input').value = wish
}

/** On the start page: "2 remix requests", when people asked to remix this account's games (answered on mirg.ai/stats). */
async function showRemixRequests() {
  const a = $('remix-requests')
  a.hidden = true
  if (!session()) return
  try {
    const n = Number((await call('POST', '/remix/requests', {})).waiting) || 0
    if (n > 0 && !project) {
      a.textContent = (n > 99 ? '99+' : n) + (n === 1 ? ' remix request' : ' remix requests')
      a.hidden = false
    }
  } catch (e) {}
}

// ---------------------------------------------------------------------------------------------

if (!(await finishGoogleSignIn())) {
  renderAccount()
  refreshMe().then(renderPickers)
  renderPickers()
  route()
  // The small window an app on mirg.ai/play opens to sign in with Mirg (/create?signin=window):
  // sign in, then close; the app's page sees the session and carries on.
  if (new URLSearchParams(location.search).get('signin') === 'window') {
    const close = () => {
      document.body.innerHTML = '<p style="font:16px system-ui;padding:24px">Signed in. You can close this window.</p>'
      window.close()
    }
    if (session()) close()
    else signIn().then(close, () => window.close())
  }
  // Signed in from an app without a pop-up window (/create?return=/play?g=...): back to the app. The
  // heart on mirg.ai (favs.js) sends people here too, from the games page (/ with its filters) or a
  // creator's page (/u/<name>), and saves the game they tapped once they are back.
  const back = new URLSearchParams(location.search).get('return')
  if (back && (/^\/play\?g=[a-z0-9-]{3,64}$/.test(back) || /^\/(\?[A-Za-z0-9=&%._+-]{0,300})?$/.test(back) || /^\/u\/[a-z0-9_]{2,20}$/.test(back))) {
    if (session()) location.replace(back)
    else signIn().then(() => location.replace(back), () => undefined)
  }
  // Sent here from the stats page to sign in (/create?then=stats): back there once signed in.
  if (new URLSearchParams(location.search).get('then') === 'stats') {
    if (session()) location.replace('/stats')
    else signIn().then(() => location.replace('/stats'), () => undefined)
  }
}
// Arriving from the stats page's Fix it: /create?fix=<idea id>&slug=<link name>
{
  const q = new URLSearchParams(location.search)
  const fix = q.get('fix')
  const slug = q.get('slug')
  if (fix && /^\d{1,12}$/.test(fix) && slug && /^[a-z0-9-]{3,64}$/.test(slug)) fixFromStats(fix, slug)
}
// Arriving from Remix on mirg.ai/play: /create?remix=<link name>
{
  const slug = new URLSearchParams(location.search).get('remix')
  if (slug && /^[a-z0-9-]{3,64}$/.test(slug) && !location.hash) remixFromLink(slug)
}
// Arriving from "Make a game" with an idea already typed: /create?idea=...
const idea = new URLSearchParams(location.search).get('idea')
// (With ?remix= it is a change to that copy, which remixFromLink puts in its message box.)
if (idea && !location.hash && !new URLSearchParams(location.search).get('remix')) $('start-text').value = idea.slice(0, 200000)

// Testing hooks, for checking the game frame and chat without a model.
window.__mirgCreate = {
  bundle,
  runGame,
  runTool,
  zip,
  askConfirm,
  shrinkPicture,
  refreshMe,
  get logs() {
    return logs
  },
  get project() {
    return project
  },
  open(files) {
    const p = blankProject('Test')
    p.files = files
    openProject(p)
    return p
  },
  addItem,
  lineDiff,
  agent,
  attach,
  keepAttachments,
  attachmentNote,
  setDevice,
  deviceInfo,
  describeDevice,
  testingNote,
  compactAt,
  currentModel,
  systemFor,
  secretFiles,
  remixFromLink,
  putAsset,
  renderPickers,
  downloadFiles,
  licensesText,
  librarySearch,
  loadLibrary,
  resetLibrary() {
    libraryCatalog = null
    libraryThisMessage = 0
  },
  TOOLS,
  ADAPTERS,
  DEVICES,
  TESTING,
  MAX_ROUNDS,
  MAX_FILES_PER_MESSAGE,
  MAX_ATTACH_BYTES,
  get settings() {
    return settings
  },
  get pendingFiles() {
    return pendingFiles
  },
  get running() {
    return Boolean(running)
  }
}
