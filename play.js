// The play page: shows a game someone shared from Mirg, by the name in ?g=<name>.
// The game itself is served from a separate domain, so it never runs on mirg.ai.
;(function () {
  var PLAY_HOST = 'https://play.mirg.ai'
  var name = new URLSearchParams(location.search).get('g') || ''
  // An invite link (https://mirg.ai/play?g=<game>&join=<code>) carries a friend's lobby code: the game
  // gets it as ?join=<code> and joins that lobby (MirgOnline.joinCode, in play-worker/worker.js).
  var join = new URLSearchParams(location.search).get('join') || ''
  var joinQuery = /^[A-Za-z0-9_-]{1,64}$/.test(join) ? '?join=' + encodeURIComponent(join) : ''
  var frame = document.getElementById('play-game')
  var title = document.getElementById('play-title')
  var missing = document.getElementById('play-missing')
  var retry = document.getElementById('play-retry')
  // The frame, its loading picture and the Play button, set up by play.html before this file loaded
  // (it may have started the game already), and what waits until the game has loaded.
  var play = window.mirgPlay
  // Everything the game doesn't need (suggestions and their pictures, comments, the maker's name, the
  // remix button, the heart's state, translations) waits until the game has loaded, so it doesn't
  // compete with the game for the connection. The play count and the suggestions' note of this play
  // only wait until the page is idle, so a short visit still counts.
  var afterGame = play.afterGame
  function idle(fn) {
    if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: 2000 })
    else setTimeout(fn, 500)
  }
  // The title and description in this visitor's language (words.js), when Mirg has them: asked for
  // once the game has loaded, used when the title and description arrive.
  var words = window.mirgWords
  var translating = null
  function translated() {
    if (translating) return translating
    translating = !words || !words.lang || !/^[a-z0-9-]{3,64}$/.test(name)
      ? Promise.resolve(null)
      : fetch('https://dlnmbeqdtpyjkprkxfvt.supabase.co/rest/v1/public_games?select=tr:translations->' + words.lang + '&slug=eq.' + name, {
          headers: { apikey: 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp', authorization: 'Bearer sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp' }
        })
          .then(function (r) {
            return r.ok ? r.json() : []
          })
          .then(function (rows) {
            var tr = rows && rows[0] && rows[0].tr
            return tr && typeof tr === 'object' && (tr.title || tr.description) ? tr : null
          })
          .catch(function () {
            return null
          })
    return translating
  }
  // "Translated · Show original" under the title, once, if anything here is translated.
  function wordsToggle() {
    if (document.getElementById('play-words') || !words.toggle) return
    var line = document.createElement('p')
    line.className = 'play-words'
    line.id = 'play-words'
    line.appendChild(words.toggle())
    var sub = document.getElementById('play-sub')
    sub.parentNode.insertBefore(line, sub.nextSibling)
  }
  function gone() {
    title.textContent = 'Game not found'
    document.getElementById('play-missing-title').textContent = "This game isn't shared any more."
    document.getElementById('play-missing-why').textContent = 'The link may be mistyped, or its maker stopped sharing it.'
    frame.hidden = true
    missing.hidden = false
    play.stop()
  }
  // Mirg is looking at this version before anyone can play it (see play-check on the server).
  function held() {
    title.textContent = 'Waiting for a quick check'
    document.getElementById('play-missing-title').textContent = 'This game is waiting for a quick check.'
    document.getElementById('play-missing-why').textContent = 'Mirg looks at some games before anyone can play them. Try again a little later.'
    frame.hidden = true
    missing.hidden = false
    play.stop()
  }
  // Mirg could not be reached to say what the game is (no connection, or no answer in time): not the
  // same as the game being gone, so the page says so and offers to try again.
  function failed() {
    if (title.textContent === 'Loading the game…') title.textContent = "Couldn't load the game"
    document.getElementById('play-missing-title').textContent = "Couldn't load this game."
    document.getElementById('play-missing-why').textContent = 'Check your connection, then try again.'
    retry.hidden = false
    frame.hidden = true
    missing.hidden = false
    play.stop()
  }
  retry.addEventListener('click', function () {
    retry.hidden = true
    missing.hidden = true
    frame.hidden = false
    if (title.textContent === "Couldn't load the game") title.textContent = 'Loading the game…'
    play.cover()
    load()
  })
  // One play per visitor per game per day, so reloading the page does not add to the count.
  function countPlay() {
    var key = 'mirg-played-' + name
    var today = new Date().toISOString().slice(0, 10)
    try {
      if (localStorage.getItem(key) === today) return
      localStorage.setItem(key, today)
    } catch (e) {}
    var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
    fetch('https://dlnmbeqdtpyjkprkxfvt.supabase.co/rest/v1/rpc/count_play', {
      method: 'POST',
      headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ game: name })
    }).catch(function () {})
  }
  // Suggestions (recs.js): note this play, then every 30 seconds the page stays in view note the time
  // played, so the suggestions learn what this visitor likes. On phones the game opens on its own
  // page, so only the opening is noted.
  function notePlay(embedded) {
    var recs = window.mirgRecs
    if (!recs) return
    recs.note(name, 0, new URLSearchParams(location.search).get('from'))
    if (embedded) {
      var noted = 0
      var timer = setInterval(function () {
        if (document.visibilityState !== 'visible') return
        recs.note(name, 30)
        // The server keeps at most 4 hours a game.
        if (++noted >= 480) clearInterval(timer)
      }, 30000)
    }
  }
  // Below the game, "Play next", with each game's picture.
  function suggest() {
    if (window.mirgRecs) window.mirgRecs.show({ box: document.getElementById('play-next'), list: document.getElementById('play-next-list'), current: name, count: 4 })
  }
  // Under the game: what the creator wrote about it, and its tags, each a link to more games like it.
  function about(info) {
    if (!info) return
    var desc = String(info.description || '').trim()
    var tags = Array.isArray(info.tags) ? info.tags : []
    if (desc) {
      var p = document.getElementById('play-desc')
      p.textContent = desc
      p.hidden = false
      translated().then(function (tr) {
        if (!tr || !tr.description) return
        words.put(p, desc, tr.description)
        wordsToggle()
      })
    }
    var box = document.getElementById('play-tags')
    // mirg.ai's worker (site-worker) has already linked each tag to its own page (mirg.ai/games/<tag>).
    if (tags.length && !box.children.length) {
      tags.forEach(function (t) {
        var a = document.createElement('a')
        a.className = 'play-tag'
        a.href = '/?tag=' + encodeURIComponent(t)
        a.textContent = t
        box.appendChild(a)
      })
      box.hidden = false
    }
    document.getElementById('play-about').hidden = !desc && !tags.length
  }
  // Who made it, if they picked a creator name: "Made with Mirg by @name", linking to their page.
  function credit() {
    var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
    fetch('https://dlnmbeqdtpyjkprkxfvt.supabase.co/rest/v1/rpc/game_credit', {
      method: 'POST',
      headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ game: name })
    })
      .then(function (r) {
        return r.ok ? r.json() : []
      })
      .then(function (rows) {
        var who = rows && rows[0]
        about(who)
        if (!who || !/^[a-z0-9_]{2,20}$/.test(who.handle)) return
        var sub = document.getElementById('play-sub')
        sub.textContent = 'Made with Mirg by '
        var a = document.createElement('a')
        a.href = '/u/' + who.handle
        a.textContent = '@' + who.handle
        sub.appendChild(a)
      })
      .catch(function () {})
  }
  var base = PLAY_HOST + '/' + name + '/'

  // What the game is (mirg-share.json, which play.mirg.ai answers from Mirg's records): asked with a
  // time limit, and twice more when no answer comes, so a moment's bad connection is not taken for a
  // game that's gone. Rejects with 'held', 'gone' or 'failed' (no answer after three tries).
  var SHARE_WAIT = 8000
  var SHARE_AGAIN = [1000, 3000]
  function shareInfo() {
    function once() {
      var stop = typeof AbortController === 'function' ? new AbortController() : null
      var timer = 0
      var late = new Promise(function (resolve, reject) {
        timer = setTimeout(function () {
          if (stop) stop.abort()
          reject(new Error('failed'))
        }, SHARE_WAIT)
      })
      var asked = fetch(base + 'mirg-share.json', stop ? { signal: stop.signal } : undefined).then(
        function (r) {
          if (r.status === 423) throw new Error('held')
          if (r.status === 404 || r.status === 410) throw new Error('gone')
          if (!r.ok) throw new Error('failed')
          return r.json().then(
            function (info) {
              if (!info || typeof info !== 'object') throw new Error('failed')
              return info
            },
            function () {
              throw new Error('failed')
            }
          )
        },
        function () {
          if (stop && stop.signal.aborted) throw new Error('failed')
          // No answer this page may read: a broken connection, or play.mirg.ai saying the game is not
          // there (its "not found" answers are not marked readable by other sites). Asking once more
          // without reading the answer tells them apart: only a broken connection fails again.
          return fetch(base + 'mirg-share.json', { mode: 'no-cors', cache: 'no-store' }).then(
            function () {
              throw new Error('gone')
            },
            function () {
              throw new Error('failed')
            }
          )
        }
      )
      return Promise.race([asked, late]).then(
        function (info) {
          clearTimeout(timer)
          return info
        },
        function (err) {
          clearTimeout(timer)
          throw err
        }
      )
    }
    function attempt(n) {
      return once().catch(function (err) {
        if (err.message !== 'failed' || n >= SHARE_AGAIN.length) throw err
        return new Promise(function (resolve) {
          setTimeout(resolve, SHARE_AGAIN[n])
        }).then(function () {
          return attempt(n + 1)
        })
      })
    }
    return attempt(0)
  }
  function load() {
    shareInfo().then(show, function (err) {
      if (err.message === 'held') held()
      else if (err.message === 'gone') gone()
      else failed()
    })
  }

  // What the page shows once it knows what the game is: the game (or app), and its buttons.
  function show(info) {
    var t = String(info.title || 'A game made with Mirg').slice(0, 80)
    title.textContent = t
    // A game listed on mirg.ai keeps the title its worker gave it for search engines (site-worker).
    if (!document.querySelector('link[rel="canonical"]')) document.title = t + ' · Made with Mirg'
    afterGame(function () {
      translated().then(function (tr) {
        if (!tr || !tr.title) return
        words.put(title, t, tr.title)
        wordsToggle()
        var tab = function () {
          document.title = title.textContent + ' · Made with Mirg'
        }
        tab()
        document.addEventListener('mirg-words', tab)
      })
    })
    appNudge.game = info.kind !== 'app' || info.shown === 'game'
    if (info.kind === 'app' && window.MirgAppHost) return startApp(info, t)
    // Phones and tablets: iPhone Safari does not pass taps to a game embedded from play.mirg.ai
    // (tested Nov 2026: every way of embedding it), so the game opens on its own page instead,
    // where it fills the screen and taps work. Computers keep it embedded here.
    var embedded = !matchMedia('(pointer: coarse)').matches
    if (!play.started) {
      if (embedded && window.MirgAppHost) MirgAppHost.onlyFrames([PLAY_HOST])
      if (embedded) play.open(base + joinQuery, picture())
      else play.launcher(base + joinQuery, t, picture())
    }
    if (!embedded) launched()
    shareButton(t)
    inviteButton(t)
    favButton(t, info.kind)
    reporting()
    idle(function () {
      countPlay()
      notePlay(embedded)
    })
    afterGame(function () {
      remix(t, info.kind === 'app' ? 'app' : 'game')
      suggest()
      credit()
      comments()
    })
  }
  // An app: it stays inside this page on every device, because this page keeps its data and its
  // visitors' sign-in for it (apphost.js). Before it loads, Mirg asks the visitor about any device it
  // wants (microphone, camera, location): the frame can only be given them before it opens.
  // A game on Mirg's app toolkit (sign-in, saving, AI) is hosted the same way, and keeps the game's words.
  function startApp(info, t) {
    if (info.shown !== 'game') {
      document.querySelectorAll('[data-kind-word]').forEach(function (el) { el.textContent = el.getAttribute('data-kind-word') })
      var commentBox = document.getElementById('comment-body')
      if (commentBox) commentBox.placeholder = 'Say something about this app…'
      document.getElementById('play-made').textContent = 'This app was made by describing it to Mirg.'
      frame.title = 'The app'
    }
    var phone = matchMedia('(pointer: coarse)').matches
    play.cover(picture())
    // Each app runs at its own address (see MirgAppHost.originFor), apart from every other app.
    Promise.all([MirgAppHost.askPermissions(name, t, Array.isArray(info.permissions) ? info.permissions : []), MirgAppHost.originFor(name)]).then(function (got) {
      var allowed = got[0]
      var origin = got[1]
      frame.setAttribute('allow', MirgAppHost.allowFor(allowed))
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-modals allow-downloads')
      MirgAppHost.attach({ frame: frame, slug: name, title: t, origin: origin })
      // On a phone the app fills the screen, with the × to come back to the page.
      if (phone) fill(true)
      // A link to an app can carry its own data after # (a whole wheel, a whole bill): hand it on.
      var appHash = /^#[A-Za-z0-9_=-]{1,30000}$/.test(location.hash) ? location.hash : ''
      // The frame may show this app's own address and nothing else (not even another share on Mirg).
      // (mirg.ai's worker has narrowed it to the same address already, when it knew the app.)
      MirgAppHost.onlyFrames([origin])
      play.open(origin + '/' + name + '/' + joinQuery + appHash)
    })
    shareButton(t)
    inviteButton(t)
    favButton(t, info.shown === 'game' ? 'game' : 'app')
    reporting()
    idle(countPlay)
    afterGame(function () {
      remix(t, info.shown === 'game' ? 'game' : 'app')
      credit()
      comments()
    })
  }
  // The game's picture: as mirg.ai's worker found it, or from play.mirg.ai (dropped if there is none).
  function picture() {
    return play.start ? play.start.picture : base + 'mirg-thumb.jpg'
  }

  // ---------- comments ----------
  var API = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
  var CAPTCHA_KEY = '0x4AAAAAAFOZ0Roo6D6Ag9sT'
  var captchaWidget = null
  function ago(when) {
    var s = Math.max(1, Math.round((Date.now() - new Date(when).getTime()) / 1000))
    if (s < 60) return 'just now'
    var m = Math.round(s / 60)
    if (m < 60) return m + ' min ago'
    var h = Math.round(m / 60)
    if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago')
    var d = Math.round(h / 24)
    if (d < 30) return d + (d === 1 ? ' day ago' : ' days ago')
    return new Date(when).toLocaleDateString()
  }
  function commentItem(c) {
    var li = document.createElement('li')
    li.className = 'comment'
    var head = document.createElement('div')
    head.className = 'comment-head'
    var who = document.createElement('strong')
    who.textContent = c.name
    var when = document.createElement('span')
    when.className = 'comment-when'
    when.textContent = ago(c.created_at)
    var report = document.createElement('button')
    report.type = 'button'
    report.className = 'linklike comment-report'
    report.textContent = 'Report'
    report.addEventListener('click', function () {
      report.disabled = true
      report.textContent = 'Reported'
      fetch(API + '/functions/v1/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'report', id: c.id }) }).catch(function () {})
    })
    head.appendChild(who)
    head.appendChild(when)
    head.appendChild(report)
    var text = document.createElement('p')
    text.textContent = c.body
    li.appendChild(head)
    li.appendChild(text)
    return li
  }
  function captcha() {
    var box = document.getElementById('comment-captcha')
    function render() {
      if (captchaWidget !== null) return window.turnstile.reset(captchaWidget)
      captchaWidget = window.turnstile.render(box, { sitekey: CAPTCHA_KEY, theme: 'dark', size: 'flexible' })
    }
    if (window.turnstile) return render()
    var script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.onload = render
    document.head.appendChild(script)
  }
  function comments() {
    var section = document.getElementById('comments')
    var list = document.getElementById('comment-list')
    var empty = document.getElementById('comment-empty')
    var form = document.getElementById('comment-form')
    var status = document.getElementById('comment-status')
    var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
    section.hidden = false
    fetch(API + '/rest/v1/rpc/game_comments', {
      method: 'POST',
      headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ game: name })
    })
      .then(function (r) {
        return r.ok ? r.json() : []
      })
      .then(function (rows) {
        list.textContent = ''
        rows.forEach(function (c) {
          list.appendChild(commentItem(c))
        })
        empty.hidden = rows.length > 0
      })
      .catch(function () {
        empty.hidden = false
      })
    // The "I am human" check loads once someone starts writing.
    form.addEventListener('focusin', captcha, { once: true })
    try {
      document.getElementById('comment-name').value = localStorage.getItem('mirg-comment-name') || ''
    } catch (e) {}
    form.addEventListener('submit', function (e) {
      e.preventDefault()
      var who = form.name.value.trim()
      var data = {
        slug: name,
        name: who,
        body: form.body.value,
        website: form.website.value,
        captcha: window.turnstile && captchaWidget !== null ? window.turnstile.getResponse(captchaWidget) : ''
      }
      status.className = 'comment-status'
      status.textContent = 'Posting…'
      fetch(API + '/functions/v1/comments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
        .then(function (r) {
          return r.json().then(function (body) {
            return { ok: r.ok, body: body }
          })
        })
        .then(function (res) {
          if (window.turnstile && captchaWidget !== null) window.turnstile.reset(captchaWidget)
          if (!res.ok) {
            status.className = 'comment-status error'
            status.textContent = (res.body && res.body.error) || 'That did not post. Please try again.'
            return
          }
          try {
            localStorage.setItem('mirg-comment-name', who)
          } catch (e) {}
          form.body.value = ''
          status.textContent = 'Posted.'
          if (res.body.comment) {
            list.insertBefore(commentItem(res.body.comment), list.firstChild)
            empty.hidden = true
          }
        })
        .catch(function () {
          status.className = 'comment-status error'
          status.textContent = 'That did not post. Check your connection and try again.'
        })
    })
  }

  // ---------- reporting the game ----------
  // Goes to Mirg by email; five reports from different people hide the game until Mirg looks.
  function reporting() {
    var open = document.getElementById('play-report')
    var dialog = document.getElementById('report-dialog')
    var form = document.getElementById('report-form')
    var status = document.getElementById('report-status')
    var send = document.getElementById('report-send')
    open.parentNode.hidden = false
    open.addEventListener('click', function () {
      status.textContent = ''
      status.className = 'comment-status'
      if (dialog.showModal) dialog.showModal()
      else dialog.setAttribute('open', '')
    })
    document.getElementById('report-cancel').addEventListener('click', function () {
      dialog.close ? dialog.close() : dialog.removeAttribute('open')
    })
    form.addEventListener('submit', function (e) {
      e.preventDefault()
      var reason = form.querySelector('input[name="reason"]:checked')
      if (!reason) return
      send.disabled = true
      status.className = 'comment-status'
      status.textContent = 'Sending…'
      fetch(API + '/functions/v1/comments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'report-game', slug: name, reason: reason.value, detail: form.detail.value })
      })
        .then(function (r) {
          if (!r.ok) throw new Error('failed')
          dialog.close ? dialog.close() : dialog.removeAttribute('open')
          open.disabled = true
          open.textContent = 'Reported. Thank you, Mirg will take a look.'
        })
        .catch(function () {
          status.className = 'comment-status error'
          status.textContent = 'That did not send. Check your connection and try again.'
        })
        .then(function () {
          send.disabled = false
        })
    })
  }

  // ---------- the Mirg iPhone app ----------
  // On an iPhone, once someone has played a while, a small card at the bottom of this page offers the
  // Mirg iPhone app, where the games checked for phones play full screen, free and with no ads. Safari's
  // own banner at the top (the apple-itunes-app tag in play.html) offers it too.
  // Only in an iPhone's browser: never on a computer, an iPad (its Safari says it is a Mac), Android, or
  // inside the Mirg iPhone app (it plays games at play.mirg.ai and apps at /iphone-app, never this page,
  // and its own requests say MirgGames in the user agent).
  // "Played a while": back on this page a minute or more after opening a game on its own page (how
  // phones play), or closing a game that filled the screen (the ×) after a minute or more. Shown at
  // most once a day; "Not now" or "Get the app" keeps it away for 30 days.
  var appNudge = (function () {
    var APP_STORE = 'https://apps.apple.com/us/app/mirg/id6830929948'
    var PLAYED = 60 * 1000
    var DAY = 24 * 60 * 60 * 1000
    var ua = navigator.userAgent || ''
    var iphone = /\b(iPhone|iPod)\b/.test(ua) && !/MirgGames|MirgApp/.test(ua)
    function read(store, key) {
      try {
        return window[store].getItem(key)
      } catch (e) {
        return null
      }
    }
    function write(store, key, value) {
      try {
        if (value === null) window[store].removeItem(key)
        else window[store].setItem(key, value)
      } catch (e) {}
    }
    function state() {
      try {
        return JSON.parse(read('localStorage', 'mirg-app-nudge') || '{}') || {}
      } catch (e) {
        return {}
      }
    }
    function remember(change) {
      var s = state()
      for (var k in change) s[k] = change[k]
      write('localStorage', 'mirg-app-nudge', JSON.stringify(s))
    }
    // How many games the iPhone app lists (the same list it reads): a true number, or none.
    function gameCount() {
      var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
      var asked = fetch('https://dlnmbeqdtpyjkprkxfvt.supabase.co/rest/v1/public_games?select=slug&phone=eq.true&phone_ok=eq.true&kind=eq.game&limit=1000', {
        headers: { apikey: KEY, authorization: 'Bearer ' + KEY }
      })
        .then(function (r) {
          return r.ok ? r.json() : null
        })
        .then(function (rows) {
          return Array.isArray(rows) ? rows.length : 0
        })
        .catch(function () {
          return 0
        })
      var late = new Promise(function (resolve) {
        setTimeout(function () { resolve(0) }, 2500)
      })
      return Promise.race([asked, late])
    }
    function styles() {
      if (document.getElementById('app-nudge-style')) return
      var css = document.createElement('style')
      css.id = 'app-nudge-style'
      css.textContent =
        '.app-nudge{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:50;max-width:480px;margin:0 auto;' +
        'display:grid;grid-template-columns:auto 1fr;gap:10px 12px;align-items:center;padding:14px;border:1px solid var(--border);border-radius:16px;' +
        'background:var(--panel);color:var(--text);box-shadow:0 10px 40px rgba(0,0,0,.55);animation:app-nudge-in .25s ease-out}' +
        '.app-nudge img{width:48px;height:48px;border-radius:11px}' +
        '.app-nudge strong{display:block;font-size:16px;line-height:1.3}' +
        '.app-nudge-text span{display:block;color:var(--muted);font-size:14px;line-height:1.4;margin-top:2px}' +
        '.app-nudge-actions{grid-column:1/-1;display:flex;gap:10px}' +
        '.app-nudge-actions .btn{flex:1;padding:10px 14px;font-size:15px}' +
        '@keyframes app-nudge-in{from{transform:translateY(16px);opacity:0}to{transform:none;opacity:1}}' +
        '@media (prefers-reduced-motion:reduce){.app-nudge{animation:none}}'
      document.head.appendChild(css)
    }
    function close(quiet) {
      var card = document.getElementById('app-nudge')
      if (card) card.remove()
      if (quiet) remember({ quietUntil: Date.now() + 30 * DAY })
    }
    function show() {
      if (!iphone || document.getElementById('app-nudge') || document.documentElement.classList.contains('play-filled')) return
      var s = state()
      if ((s.quietUntil && Date.now() < s.quietUntil) || (s.shownAt && Date.now() - s.shownAt < DAY)) return
      remember({ shownAt: Date.now() })
      gameCount().then(function (n) {
        if (document.getElementById('app-nudge') || document.documentElement.classList.contains('play-filled')) return
        styles()
        var card = document.createElement('aside')
        card.className = 'app-nudge'
        card.id = 'app-nudge'
        card.setAttribute('aria-labelledby', 'app-nudge-title')
        var icon = new Image()
        icon.src = 'assets/icon.png?v=2'
        icon.alt = ''
        var text = document.createElement('div')
        text.className = 'app-nudge-text'
        var title = document.createElement('strong')
        title.id = 'app-nudge-title'
        title.textContent = 'Play more like this in the Mirg app'
        var line = document.createElement('span')
        // Only a number big enough to mean something, and always the real one.
        line.textContent = (n >= 10 ? n + ' games checked for iPhone. ' : '') + 'Free, no ads.'
        text.appendChild(title)
        text.appendChild(line)
        var actions = document.createElement('div')
        actions.className = 'app-nudge-actions'
        var later = document.createElement('button')
        later.type = 'button'
        later.className = 'btn'
        later.textContent = 'Not now'
        later.addEventListener('click', function () { close(true) })
        var get = document.createElement('a')
        get.className = 'btn primary'
        get.href = APP_STORE
        get.textContent = 'Get the app'
        get.addEventListener('click', function () { close(true) })
        actions.appendChild(later)
        actions.appendChild(get)
        card.appendChild(icon)
        card.appendChild(text)
        card.appendChild(actions)
        document.body.appendChild(card)
      })
    }
    // Back from a game opened on its own page: the browser's back button brings this page back
    // (from its memory, or loaded again), with the time the game was opened kept for this tab.
    window.addEventListener('pageshow', function () {
      var at = Number(read('sessionStorage', 'mirg-app-nudge-left'))
      write('sessionStorage', 'mirg-app-nudge-left', null)
      if (at && Date.now() - at >= PLAYED && Date.now() - at < 3 * 60 * 60 * 1000) show()
    })
    var filledAt = 0
    return {
      /** The game is opening on its own page (the big Play button). */
      leaving: function () {
        if (iphone) write('sessionStorage', 'mirg-app-nudge-left', String(Date.now()))
      },
      /** The game filled the screen (on) or was closed with the × (off). */
      filled: function (on) {
        if (on) return void (filledAt = Date.now())
        var played = filledAt && Date.now() - filledAt >= PLAYED
        filledAt = 0
        if (played && appNudge.game) show()
      },
      /** Whether this page is a game (the card says "play"): set once the page knows. */
      game: false
    }
  })()

  // Full screen: real full screen on computers; on phones the game fills the window instead.
  var box = document.getElementById('play-frame')
  var exit = document.getElementById('play-exit')
  function fill(on) {
    box.classList.toggle('filled', on)
    document.documentElement.classList.toggle('play-filled', on)
    exit.hidden = !on
    appNudge.filled(on)
  }
  // The game's picture with a big Play button (play.html's mirgPlay.launcher), which opens the game on
  // its own page: no Full screen button, and the app card (above) knows when the game was opened.
  function launched() {
    document.getElementById('play-full').hidden = true
    var a = box.querySelector('.play-launch')
    if (a) a.addEventListener('click', appNudge.leaving)
  }

  // Share: on a phone, the phone's own share panel (Messages, WhatsApp…); elsewhere, copy the link.
  // ref=share tells Mirg's visit count that the player came from a shared link.
  function shareButton(t) {
    var button = document.getElementById('play-share')
    var url = location.origin + '/play?g=' + encodeURIComponent(name) + '&ref=share'
    var label = button.textContent
    var say = function (text) {
      button.textContent = text
      setTimeout(function () { button.textContent = label }, 2000)
    }
    button.hidden = false
    button.addEventListener('click', function () {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        navigator.share({ title: t, text: 'Play ' + t + ', a game made with Mirg', url: url }).catch(function () {})
        return
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { say('Link copied') }, function () { window.prompt('Copy this link:', url) })
      } else {
        window.prompt('Copy this link:', url)
      }
    })
  }

  // The heart (favs.js): "Favorite" / "Favorited", saved on the person's Mirg account so it shows on
  // mirg.ai, in the desktop app and in the iPhone app. Signed out, it asks them to sign in first.
  function favButton(t, kind) {
    var favs = window.mirgFavs
    var share = document.getElementById('play-share')
    if (!favs || !share) return
    var button = favs.heart({ slug: name, title: t, kind: kind === 'app' ? 'app' : 'game' }, { label: true })
    button.id = 'play-fav'
    share.parentNode.insertBefore(button, share.nextSibling)
    // Whether it is already a favorite: asked once the game has loaded.
    afterGame(favs.load)
  }

  // ---------- remix ----------
  // Remix: copy someone's shared game into your own project and make it yours, with credit to its
  // maker (docs/remix-phase1-api.md). game_remix_info answers anyone: whether this is a remix (the
  // credit line under the title), how many remixes it has, and whether a visitor may remix it or ask
  // its maker. Signed in, the account API's /remix/state decides the button beside the heart: Remix
  // (Make a copy, on their own game), Ask the maker, or a greyed-out Asked. Signed out, the button
  // signs them in first (the web builder's sign-in, as the heart does) and they come back here.
  // game_remix_info answers nothing while the game is held or taken down, so then there's no button.
  var SESSION_KEY = 'mirg-web-session'
  /** Where they remixed last time: 'web' or 'desktop', offered first next time. */
  var WHERE_KEY = 'mirg-remix-where'
  /** The button pressed before signing in, carried on once they are back (for half an hour). */
  var REMIX_PENDING_KEY = 'mirg-remix-pending'
  var SLUG = /^[a-z0-9-]{3,64}$/
  var HANDLE = /^[a-z0-9_]{2,20}$/
  function keep(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key)
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch (e) {}
    return null
  }
  function remixSession() {
    try {
      var s = JSON.parse(keep(SESSION_KEY) || 'null')
      return s && s.accessToken && s.refreshToken ? s : null
    } catch (e) {
      return null
    }
  }
  // A valid sign-in, refreshed if it is about to run out; null when there is none (as favs.js).
  function remixToken() {
    var s = remixSession()
    if (!s) return Promise.resolve(null)
    if (s.expiresAt - Date.now() > 60000) return Promise.resolve(s.accessToken)
    var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
    return fetch(API + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { apikey: KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: s.refreshToken })
    })
      .then(function (r) {
        if (r.status === 400 || r.status === 401) keep(SESSION_KEY, null)
        return r.ok ? r.json() : null
      })
      .then(function (d) {
        if (!d || !d.access_token) return null
        keep(SESSION_KEY, JSON.stringify({ accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: Date.now() + (d.expires_in || 3600) * 1000, email: (d.user && d.user.email) || s.email }))
        return d.access_token
      })
      .catch(function () {
        return null
      })
  }
  /** The account API, signed in. Its errors carry the HTTP status and Mirg's error type. */
  function account(path, body) {
    return remixToken().then(function (tk) {
      if (!tk) {
        var e = new Error('signed out')
        e.status = 401
        throw e
      }
      return fetch(API + '/functions/v1/api' + path, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + tk, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      }).then(function (r) {
        return r.json().catch(function () { return {} }).then(function (out) {
          if (!r.ok) {
            // A sign-in the server no longer takes: forget it, so signing in again doesn't send them straight back.
            if (r.status === 401) keep(SESSION_KEY, null)
            var e = new Error((out.error && out.error.message) || 'That did not work. Try again.')
            e.status = r.status
            e.type = out.error && out.error.type
            throw e
          }
          return out
        })
      })
    })
  }
  // A short note at the bottom of the page, in the same place as the heart's (favs.js).
  var noteTimer = null
  function say(text) {
    var note = document.getElementById('fav-toast')
    if (!note) {
      note = document.createElement('div')
      note.id = 'fav-toast'
      note.className = 'fav-toast'
      note.setAttribute('role', 'status')
      document.body.appendChild(note)
    }
    note.textContent = text
    note.classList.add('show')
    clearTimeout(noteTimer)
    noteTimer = setTimeout(function () {
      note.classList.remove('show')
    }, 3200)
  }

  // Under the title: "Remixed from Fox Run by @skye" (linked, or plain text once the original is gone),
  // and "3 remixes" when others shared remixes of it.
  function remixCredit(info, kind) {
    var line = document.getElementById('play-remix')
    if (!line) return
    line.textContent = ''
    var link = function (href, text) {
      var a = document.createElement('a')
      a.href = href
      a.textContent = text
      return a
    }
    if (info.is_remix) {
      var from = SLUG.test(info.from_slug || '') ? info.from_slug : null
      var title = String(info.from_title || 'another ' + kind).slice(0, 80)
      line.appendChild(document.createTextNode('Remixed from '))
      line.appendChild(from ? link('/play?g=' + from, title) : document.createTextNode(title))
      if (HANDLE.test(info.from_handle || '')) {
        line.appendChild(document.createTextNode(' by '))
        line.appendChild(from ? link('/u/' + info.from_handle, '@' + info.from_handle) : document.createTextNode('@' + info.from_handle))
      }
    }
    var count = Math.max(0, Math.floor(Number(info.remixes) || 0))
    if (count) {
      if (line.childNodes.length) line.appendChild(document.createTextNode(' · '))
      line.appendChild(document.createTextNode(count.toLocaleString() + (count === 1 ? ' remix' : ' remixes')))
    }
    line.hidden = !line.childNodes.length
  }

  // The box Remix opens: on the web (the web builder, /create?remix=<name>) or in the desktop app
  // (mirg://remix/<name>), the last choice first. Phones and tablets can't run the desktop app, so
  // they only get the web.
  function remixWhere(t, kind, own) {
    var dialog = document.getElementById('remix-dialog')
    var box = document.getElementById('remix-where')
    var web = document.getElementById('remix-web')
    var desktop = document.getElementById('remix-desktop')
    var note = document.getElementById('remix-note')
    var phone = matchMedia('(pointer: coarse), (max-width: 640px)').matches
    document.getElementById('remix-title').textContent = (own ? 'Make a copy of ' : 'Remix ') + t
    note.textContent = (own ? 'You get a copy of your ' + kind + ' to change.' : 'You get your own copy to change, with credit to its maker.') + ' Copying is free. Changes use your Mirg tokens as usual.'
    web.href = '/create?remix=' + encodeURIComponent(name)
    desktop.href = 'mirg://remix/' + name
    desktop.hidden = phone
    document.getElementById('remix-get').hidden = phone
    var last = !phone && keep(WHERE_KEY) === 'desktop' ? desktop : web
    box.insertBefore(last, box.firstChild)
    web.className = 'btn' + (last === web ? ' primary' : '')
    desktop.className = 'btn' + (last === desktop ? ' primary' : '')
    if (!dialog.hasAttribute('data-ready')) {
      dialog.setAttribute('data-ready', '')
      web.addEventListener('click', function () {
        keep(WHERE_KEY, 'web')
      })
      // The desktop app opens from the link; the box stays, with the way to get the app if nothing opened.
      desktop.addEventListener('click', function () {
        keep(WHERE_KEY, 'desktop')
        note.textContent = 'Opening the Mirg desktop app…'
      })
    }
    if (dialog.showModal) {
      if (!dialog.open) dialog.showModal()
    } else dialog.setAttribute('open', '')
  }

  function remix(t, kind) {
    var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
    var button = null
    var mode = ''
    var signedIn = Boolean(remixSession())
    // mode: 'remix', 'own' (Make a copy), 'ask', 'asked', or '' for no button.
    function show(next) {
      mode = next
      if (!next) {
        if (button) button.hidden = true
        return
      }
      if (!button) {
        button = document.createElement('button')
        button.type = 'button'
        button.className = 'btn remix-btn'
        button.id = 'play-remix-btn'
        button.addEventListener('click', press)
        var after = document.getElementById('play-fav') || document.getElementById('play-share')
        after.parentNode.insertBefore(button, after.nextSibling)
      }
      button.hidden = false
      button.disabled = next === 'asked'
      button.textContent = next === 'own' ? 'Make a copy' : next === 'ask' ? 'Ask the maker' : next === 'asked' ? 'Asked' : 'Remix'
      button.title =
        next === 'asked' ? 'You asked its maker. They can say yes or no.' :
        next === 'ask' ? 'Remixing is off for this ' + kind + '. Ask its maker if you can remix it.' :
        next === 'own' ? 'Copy your ' + kind + ' into a new project' :
        'Copy this ' + kind + ' and make your own version'
    }
    // Signed out: to the web builder's sign-in, which sends them back here (create.js checks the address).
    function signIn() {
      keep(REMIX_PENDING_KEY, JSON.stringify({ slug: name, ask: mode === 'ask', at: Date.now() }))
      location.href = '/create?return=' + encodeURIComponent('/play?g=' + name)
    }
    function press() {
      if (!signedIn) return signIn()
      if (mode === 'remix' || mode === 'own') return remixWhere(t, kind, mode === 'own')
      if (mode === 'ask') ask()
    }
    function ask() {
      button.disabled = true
      account('/remix/ask', { slug: name })
        .then(function () {
          show('asked')
          say('Asked. Its maker can say yes or no.')
        })
        .catch(function (err) {
          button.disabled = false
          if (err.status === 401) {
            signedIn = false
            return signIn()
          }
          // Remixing was turned on meanwhile: the button becomes Remix.
          if (err.type === 'mirg_remix_open') return state().catch(function () {})
          say(err.message)
        })
    }
    function state() {
      return account('/remix/state', { slug: name }).then(function (s) {
        show(s.can === 'remix' ? (s.own ? 'own' : 'remix') : s.can === 'ask' || s.can === 'asked' ? s.can : '')
      })
    }
    // Back from signing in: carry on with what they pressed (the box, or the request).
    function carryOn() {
      var p = null
      try {
        p = JSON.parse(keep(REMIX_PENDING_KEY) || 'null')
      } catch (e) {}
      if (!p) return
      keep(REMIX_PENDING_KEY, null)
      if (p.slug !== name || !(Date.now() - p.at < 30 * 60000)) return
      if (mode === 'remix' || mode === 'own') remixWhere(t, kind, mode === 'own')
      else if (mode === 'ask' && p.ask) ask()
    }
    fetch(API + '/rest/v1/rpc/game_remix_info', {
      method: 'POST',
      headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ game: name })
    })
      .then(function (r) {
        return r.ok ? r.json() : []
      })
      .then(function (rows) {
        var info = Array.isArray(rows) && rows[0]
        if (!info) return
        remixCredit(info, kind)
        // What anyone may do: the button signed out, or when the account can't answer.
        var anyone = info.remixable ? 'remix' : info.askable ? 'ask' : ''
        if (!signedIn) return show(anyone)
        return state().then(carryOn, function (err) {
          if (err.status === 401) signedIn = false
          // Not shared, hidden or held: no button.
          show(err.status === 404 ? '' : anyone)
        })
      })
      .catch(function () {})
  }

  // Invite a friend: once the game opens an online lobby it tells this page its invite link
  // (MirgOnline.inviteLink), and this button sends it the same way as Share. A friend who opens it
  // lands in the game, which joins the lobby straight away.
  function inviteButton(t) {
    var button = document.getElementById('play-invite')
    var link = ''
    var label = button.textContent
    var say = function (text) {
      button.textContent = text
      setTimeout(function () { button.textContent = label }, 2000)
    }
    var own = /^https:\/\/mirg\.ai\/play\?g=([a-z0-9-]{3,64})&join=[A-Za-z0-9_%-]{1,200}$/
    // Where the link cannot be copied for them: shown beside the button, selected, to copy by hand.
    // (Never a pop-up: the game asks for this, and it must not be able to cover the page.)
    var linkBox = document.getElementById('play-invite-link')
    function show(l, focus) {
      linkBox.value = l
      linkBox.hidden = false
      if (!focus) return
      linkBox.focus()
      linkBox.select()
    }
    function heard(e) {
      var d = e.data
      if (e.source !== frame.contentWindow || !d || (d.mirgOnline !== 'lobby' && d.mirgOnline !== 'show') || typeof d.link !== 'string') return
      var m = own.exec(d.link)
      if (!m || m[1] !== name) return
      link = d.link
      button.hidden = false
      if (d.mirgOnline === 'show') show(link, true)
      else if (!linkBox.hidden) show(link, false)
    }
    window.addEventListener('message', heard)
    // What the game said before this file loaded (play.html kept it).
    play.messages().forEach(heard)
    button.addEventListener('click', function () {
      if (!link) return
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        navigator.share({ title: t, text: 'Join my game of ' + t, url: link }).catch(function () {})
        return
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(function () { say('Invite link copied') }, function () { show(link, true) })
      } else {
        show(link, true)
      }
    })
  }

  document.getElementById('play-full').addEventListener('click', function () {
    // Phones and tablets: fill the screen with the page itself. iPhones report a full screen
    // command but it only works for videos, so it would silently do nothing.
    if (matchMedia('(pointer: coarse)').matches || !(box.requestFullscreen || box.webkitRequestFullscreen)) return fill(true)
    try {
      var started = box.requestFullscreen ? box.requestFullscreen() : box.webkitRequestFullscreen()
      if (started && started.catch) started.catch(function () { fill(true) })
    } catch (e) {
      return fill(true)
    }
    // If the browser accepted the command but did not go full screen, fill the window instead.
    setTimeout(function () {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) fill(true)
    }, 600)
  })
  exit.addEventListener('click', function () { fill(false) })

  // ---------- off it goes ----------
  // When mirg.ai's worker said what the game is (play.html has started it already), there is nothing
  // to ask; otherwise play.mirg.ai is asked (mirg-share.json).
  var known = play.start
  if (!/^[a-z0-9-]{3,64}$/.test(name)) gone()
  else if (known && known.status === 'held') held()
  else if (known && known.status === 'gone') gone()
  else if (known) show(known)
  else load()
})()
