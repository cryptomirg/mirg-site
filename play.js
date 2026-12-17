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
  // The title and description in this visitor's language (words.js), when Mirg has them: asked for
  // at once, used when the title and description arrive.
  var words = window.mirgWords
  var translated = !words || !words.lang || !/^[a-z0-9-]{3,64}$/.test(name)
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
    frame.hidden = true
    missing.hidden = false
  }
  // Mirg is looking at this version before anyone can play it (see play-check on the server).
  function held() {
    title.textContent = 'Waiting for a quick check'
    document.getElementById('play-missing-title').textContent = 'This game is waiting for a quick check.'
    document.getElementById('play-missing-why').textContent = 'Mirg looks at some games before anyone can play them. Try again a little later.'
    frame.hidden = true
    missing.hidden = false
  }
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
  // page, so only the opening is noted. Below the game, "Play next".
  function suggest(embedded) {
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
    recs.show({ box: document.getElementById('play-next'), list: document.getElementById('play-next-list'), current: name, count: 4 })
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
      translated.then(function (tr) {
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
  if (!/^[a-z0-9-]{3,64}$/.test(name)) return gone()
  var base = PLAY_HOST + '/' + name + '/'
  fetch(base + 'mirg-share.json')
    .then(function (r) {
      if (r.status === 423) throw new Error('held')
      if (!r.ok) throw new Error('missing')
      return r.json()
    })
    .then(function (info) {
      var t = String(info.title || 'A game made with Mirg').slice(0, 80)
      title.textContent = t
      // A game listed on mirg.ai keeps the title its worker gave it for search engines (site-worker).
      if (!document.querySelector('link[rel="canonical"]')) document.title = t + ' · Made with Mirg'
      translated.then(function (tr) {
        if (!tr || !tr.title) return
        words.put(title, t, tr.title)
        wordsToggle()
        var tab = function () {
          document.title = title.textContent + ' · Made with Mirg'
        }
        tab()
        document.addEventListener('mirg-words', tab)
      })
      if (info.kind === 'app' && window.MirgAppHost) return startApp(info, t)
      // Phones and tablets: iPhone Safari does not pass taps to a game embedded from play.mirg.ai
      // (tested Nov 2026: every way of embedding it), so the game opens on its own page instead,
      // where it fills the screen and taps work. Computers keep it embedded here.
      var embedded = !matchMedia('(pointer: coarse)').matches
      if (embedded) frame.src = base + joinQuery
      else launcher(base + joinQuery, t)
      shareButton(t)
      inviteButton(t)
      favButton(t, info.kind)
      countPlay()
      suggest(embedded)
      credit()
      comments()
      reporting()
    })
    .catch(function (err) {
      if (err && err.message === 'held') held()
      else gone()
    })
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
    // Each app runs at its own address (see MirgAppHost.originFor), apart from every other app.
    Promise.all([MirgAppHost.askPermissions(name, t, Array.isArray(info.permissions) ? info.permissions : []), MirgAppHost.originFor(name)]).then(function (got) {
      var allowed = got[0]
      var origin = got[1]
      frame.setAttribute('allow', MirgAppHost.allowFor(allowed))
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-modals allow-downloads')
      MirgAppHost.attach({ frame: frame, slug: name, title: t, origin: origin })
      // On a phone the app fills the screen, with the × to come back to the page.
      if (phone) fill(true)
      frame.src = origin + '/' + name + '/' + joinQuery
    })
    shareButton(t)
    inviteButton(t)
    favButton(t, info.shown === 'game' ? 'game' : 'app')
    countPlay()
    credit()
    comments()
    reporting()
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

  // Full screen: real full screen on computers; on phones the game fills the window instead.
  var box = document.getElementById('play-frame')
  var exit = document.getElementById('play-exit')
  function fill(on) {
    box.classList.toggle('filled', on)
    document.documentElement.classList.toggle('play-filled', on)
    exit.hidden = !on
  }
  // The game's picture with a big Play button, which opens the game on its own page.
  function launcher(base, t) {
    frame.hidden = true
    document.getElementById('play-full').hidden = true
    var a = document.createElement('a')
    a.className = 'play-launch'
    a.href = base
    a.setAttribute('aria-label', 'Play ' + t)
    var bare = base.split('?')[0]
    var pic = new Image()
    pic.alt = ''
    pic.onerror = function () { pic.remove() }
    pic.src = bare + 'mirg-thumb.jpg'
    var button = document.createElement('span')
    button.className = 'play-launch-button'
    button.textContent = '▶ Play'
    a.appendChild(pic)
    a.appendChild(button)
    document.getElementById('play-frame').appendChild(a)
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
    favs.load()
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
    window.addEventListener('message', function (e) {
      var d = e.data
      if (e.source !== frame.contentWindow || !d || (d.mirgOnline !== 'lobby' && d.mirgOnline !== 'show') || typeof d.link !== 'string') return
      var m = own.exec(d.link)
      if (!m || m[1] !== name) return
      link = d.link
      button.hidden = false
      if (d.mirgOnline === 'show') show(link, true)
      else if (!linkBox.hidden) show(link, false)
    })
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
})()
