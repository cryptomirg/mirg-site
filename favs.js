// Favorites: the heart on game and app cards (games.js, recs.js) and on the play page (play.js). They
// are kept on the person's Mirg account (the api function's /favorites), so the same ones show on
// mirg.ai, in the desktop app and in the iPhone app. Signed out, the heart asks them to sign in: the
// sign-in is the web builder's (/create), which comes back here and saves the game they tapped.
;(function () {
  var SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
  var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
  var SESSION_KEY = 'mirg-web-session'
  /** The game tapped before signing in, saved once they are back (for half an hour). */
  var PENDING_KEY = 'mirg-fav-pending'
  var SLUG = /^[a-z0-9-]{3,64}$/
  var HEART =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 20.3s-7.6-4.6-9.4-9.2C1.4 8 3.3 4.6 6.7 4.6c2.1 0 3.5 1.1 4.3 2.4l1 1.5 1-1.5c.8-1.3 2.2-2.4 4.3-2.4 3.4 0 5.3 3.4 4.1 6.5-1.8 4.6-9.4 9.2-9.4 9.2Z" fill="var(--fav-fill, none)" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>'

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key)
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch (e) {}
    return null
  }
  function session() {
    try {
      var s = JSON.parse(store(SESSION_KEY) || 'null')
      return s && s.accessToken && s.refreshToken ? s : null
    } catch (e) {
      return null
    }
  }
  // A valid sign-in, refreshed if it is about to run out; null when there is none (as stats.js).
  var refreshing = null
  function token() {
    var s = session()
    if (!s) return Promise.resolve(null)
    if (s.expiresAt - Date.now() > 60000) return Promise.resolve(s.accessToken)
    refreshing =
      refreshing ||
      fetch(SUPABASE + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { apikey: KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refreshToken })
      })
        .then(function (r) {
          if (r.status === 400 || r.status === 401) store(SESSION_KEY, null)
          return r.ok ? r.json() : null
        })
        .then(function (d) {
          if (!d || !d.access_token) return null
          store(SESSION_KEY, JSON.stringify({ accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: Date.now() + (d.expires_in || 3600) * 1000, email: (d.user && d.user.email) || s.email }))
          return d.access_token
        })
        .catch(function () {
          return null
        })
        .then(function (t) {
          refreshing = null
          return t
        })
    return refreshing
  }
  function api(method, path, body) {
    return token().then(function (t) {
      if (!t) {
        var e = new Error('signed out')
        e.status = 401
        throw e
      }
      return fetch(SUPABASE + '/functions/v1/api' + path, {
        method: method,
        headers: Object.assign({ authorization: 'Bearer ' + t }, body ? { 'content-type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined
      }).then(function (r) {
        return r.json().catch(function () { return {} }).then(function (out) {
          if (!r.ok) {
            var e = new Error((out.error && out.error.message) || 'That did not work. Try again.')
            e.status = r.status
            throw e
          }
          return out
        })
      })
    })
  }

  // ---------- what is saved ----------
  var saved = {}
  var games = []
  var loaded = null
  var listeners = []
  function changed(slug) {
    // Every heart for this game on the page shows the new state.
    document.querySelectorAll('[data-fav-slug="' + slug + '"]').forEach(paint)
    listeners.forEach(function (fn) {
      try {
        fn(slug, Boolean(saved[slug]))
      } catch (e) {}
    })
  }
  /** The saved games and apps (newest first), or [] signed out. Read once a page. */
  function load() {
    if (loaded) return loaded
    loaded = !session()
      ? Promise.resolve([])
      : api('GET', '/favorites')
          .then(function (out) {
            games = Array.isArray(out.favorites) ? out.favorites : []
            saved = {}
            games.forEach(function (g) {
              saved[g.slug] = true
            })
            document.querySelectorAll('[data-fav-slug]').forEach(paint)
            return games
          })
          .catch(function () {
            return []
          })
    return loaded
  }

  function set(slug, on, info) {
    if (!SLUG.test(slug)) return Promise.resolve(false)
    var was = Boolean(saved[slug])
    if (was === on) return Promise.resolve(on)
    var before = games.slice()
    saved[slug] = on
    if (on) {
      if (info && !games.some(function (g) { return g.slug === slug })) games.unshift(Object.assign({ favorited_at: new Date().toISOString() }, info, { slug: slug }))
    } else {
      games = games.filter(function (g) { return g.slug !== slug })
    }
    changed(slug)
    return api('POST', on ? '/favorites/add' : '/favorites/remove', { slug: slug })
      .then(function () {
        toast(on ? 'Saved to your favorites' : 'Removed from your favorites')
        return on
      })
      .catch(function (err) {
        // Put it back as it was, and say why.
        saved[slug] = was
        games = before
        changed(slug)
        if (err.status === 401) {
          store(SESSION_KEY, null)
          askSignIn(slug)
        } else toast(err.message || 'That did not save. Check your connection and try again.')
        return was
      })
  }

  // ---------- the heart ----------
  function paint(button) {
    var on = Boolean(saved[button.getAttribute('data-fav-slug')])
    button.setAttribute('aria-pressed', String(on))
    var title = button.getAttribute('data-fav-title') || 'this game'
    button.setAttribute('aria-label', on ? 'Remove ' + title + ' from favorites' : 'Add ' + title + ' to favorites')
    button.title = on ? 'Remove from favorites' : 'Favorite'
    var label = button.querySelector('.fav-label')
    if (label) label.textContent = on ? 'Favorited' : 'Favorite'
  }
  /**
   * A heart for one game: `game` has slug and title (and what a card shows, for the Favorites shelf).
   * opts.label: the play page's button with words ("Favorite" / "Favorited"); otherwise the round
   * heart on a card's picture.
   */
  function heart(game, opts) {
    opts = opts || {}
    var b = document.createElement('button')
    b.type = 'button'
    b.className = opts.label ? 'btn fav-btn' : 'fav-heart'
    b.setAttribute('data-fav-slug', game.slug)
    b.setAttribute('data-fav-title', game.title || 'this game')
    b.innerHTML = HEART + (opts.label ? '<span class="fav-label"></span>' : '')
    paint(b)
    b.addEventListener('click', function (e) {
      e.preventDefault()
      e.stopPropagation()
      if (!session()) return askSignIn(game.slug)
      if (!saved[game.slug]) {
        b.classList.remove('pop')
        void b.offsetWidth
        b.classList.add('pop')
      }
      var info = { slug: game.slug, title: game.title, kind: game.kind || 'game', handle: game.handle || null, category: game.category || null, tags: game.tags || [], description: game.description || null, plays: Number(game.plays) || 0, plays_today: Number(game.plays_today) || 0, created_at: game.created_at || '', updated_at: game.updated_at || '' }
      set(game.slug, !saved[game.slug], info)
    })
    return b
  }

  // ---------- signing in ----------
  var dialog = null
  function askSignIn(slug) {
    if (!dialog) {
      dialog = document.createElement('dialog')
      dialog.className = 'report-dialog fav-dialog'
      dialog.setAttribute('aria-labelledby', 'fav-dialog-title')
      dialog.innerHTML =
        '<form method="dialog">' +
        '<div class="fav-dialog-heart">' + HEART + '</div>' +
        '<h2 id="fav-dialog-title">Save your favorites</h2>' +
        '<p class="report-note">Sign in to keep the games and apps you like. They show up here, in the Mirg desktop app and in the Mirg iPhone app.</p>' +
        '<div class="report-actions"><button class="btn" value="no">Not now</button><button class="btn primary" value="yes" data-fav-go>Sign in</button></div>' +
        '</form>'
      document.body.appendChild(dialog)
      dialog.querySelector('[data-fav-go]').addEventListener('click', function (e) {
        e.preventDefault()
        var pending = dialog.getAttribute('data-slug')
        if (pending) store(PENDING_KEY, JSON.stringify({ slug: pending, at: Date.now() }))
        location.href = '/create?return=' + encodeURIComponent(back())
      })
    }
    dialog.setAttribute('data-slug', slug || '')
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
  }
  /** Where /create sends them back to once signed in: this page (create.js checks the address). */
  function back() {
    var play = /^\/play$/.test(location.pathname) && new URLSearchParams(location.search).get('g')
    if (play && SLUG.test(play)) return '/play?g=' + play
    var creator = /^\/u\/([a-z0-9_]{2,20})$/.exec(location.pathname)
    if (creator) return creator[0]
    var q = location.search.replace(/[^A-Za-z0-9=&%._+-]/g, '').slice(0, 300)
    return '/' + (q && q !== '?' ? '?' + q.replace(/^\?/, '') : '')
  }
  /** Back from signing in: save the game they tapped. */
  function savePending() {
    var p = null
    try {
      p = JSON.parse(store(PENDING_KEY) || 'null')
    } catch (e) {}
    if (!p) return
    store(PENDING_KEY, null)
    if (!session() || !SLUG.test(p.slug || '') || Date.now() - p.at > 30 * 60000) return
    load().then(function () {
      if (saved[p.slug]) return
      api('POST', '/favorites/add', { slug: p.slug })
        .then(function () {
          // Read the list again, so the shelf has the game's title and picture.
          loaded = null
          return load()
        })
        .then(function () {
          changed(p.slug)
          toast('Saved to your favorites')
        })
        .catch(function (err) {
          toast(err.message || 'That did not save. Try the heart again.')
        })
    })
  }

  // ---------- a short note at the bottom ----------
  var toastTimer = null
  function toast(text) {
    var el = document.getElementById('fav-toast')
    if (!el) {
      el = document.createElement('div')
      el.id = 'fav-toast'
      el.className = 'fav-toast'
      el.setAttribute('role', 'status')
      document.body.appendChild(el)
    }
    el.textContent = text
    el.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () {
      el.classList.remove('show')
    }, 2600)
  }

  window.mirgFavs = {
    signedIn: function () {
      return Boolean(session())
    },
    load: load,
    has: function (slug) {
      return Boolean(saved[slug])
    },
    /** The saved games and apps, newest first, as loaded and changed on this page. */
    list: function () {
      return games.slice()
    },
    heart: heart,
    set: set,
    /** fn(slug, on) after any heart changes. */
    onChange: function (fn) {
      listeners.push(fn)
    },
    askSignIn: askSignIn
  }
  savePending()
})()
