// The creator stats page (mirg.ai/stats): how each game and app this account shares is doing. Uses the
// sign-in the web builder keeps in this browser, and reads GET /stats and POST /suggestions from the
// Mirg account API.
//
//   - an overview at the top, like YouTube Studio's: a tab for each important number over the last
//     28 days, with the change from the 28 days before; the chosen tab's numbers are drawn below it
//   - ideas from players: suggestions drawn from comments, each to fix in the builder or dismiss
//   - a card per game or app, with its numbers and plays over the last 30 days
//   - play tokens, while they are on: what other people's plays earn, what this creator has earned,
//     and on each card how far its game is from the next tokens
;(function () {
  var SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
  var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
  var SESSION_KEY = 'mirg-web-session'
  var PLAY_HOST = 'https://play.mirg.ai'
  var NS = 'http://www.w3.org/2000/svg'
  var $ = function (id) {
    return document.getElementById(id)
  }

  function session() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')
    } catch (e) {
      return null
    }
  }
  // A valid sign-in, refreshed if it is about to run out; null when there is none.
  function token() {
    var s = session()
    if (!s || !s.accessToken) return Promise.resolve(null)
    if (s.expiresAt - Date.now() > 60000) return Promise.resolve(s.accessToken)
    return fetch(SUPABASE + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { apikey: KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: s.refreshToken })
    })
      .then(function (r) {
        return r.ok ? r.json() : null
      })
      .then(function (d) {
        if (!d || !d.access_token) return null
        var next = { accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: Date.now() + (d.expires_in || 3600) * 1000, email: (d.user && d.user.email) || s.email }
        try {
          localStorage.setItem(SESSION_KEY, JSON.stringify(next))
        } catch (e) {}
        return next.accessToken
      })
      .catch(function () {
        return null
      })
  }
  function api(t, method, path, body) {
    return fetch(SUPABASE + '/functions/v1/api' + path, {
      method: method,
      headers: Object.assign({ authorization: 'Bearer ' + t }, body ? { 'content-type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().then(function (out) {
        if (!r.ok) {
          var e = new Error((out.error && out.error.message) || 'The stats could not load.')
          e.status = r.status
          throw e
        }
        return out
      })
    })
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text != null) e.textContent = text
    return e
  }
  function svgEl(tag, attrs) {
    var e = document.createElementNS(NS, tag)
    for (var k in attrs) e.setAttribute(k, attrs[k])
    return e
  }
  function n(v) {
    return (Number(v) || 0).toLocaleString()
  }
  function playTime(seconds) {
    var s = Math.round(Number(seconds) || 0)
    if (!s) return '–'
    if (s < 60) return s + 's'
    var m = Math.floor(s / 60)
    if (m < 60) return m + 'm ' + (s % 60) + 's'
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
  }
  function day(text) {
    return new Date(text + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }
  function sum(list, key) {
    return list.reduce(function (a, d) {
      return a + (Number(d[key]) || 0)
    }, 0)
  }
  /** A round top for the chart's scale (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10 times a power of ten), at least the highest value. */
  function niceMax(v) {
    if (v <= 4) return Math.max(1, Math.ceil(v))
    var p = Math.pow(10, Math.floor(Math.log10(v)))
    var steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]
    for (var i = 0; i < steps.length; i++) if (steps[i] * p >= v) return steps[i] * p
    return 10 * p
  }

  /**
   * A line chart of one number a day. points: [{ day, value }], oldest first. A 2px line over a light
   * fill, a gridline at the top of the scale and one at zero; hovering (or tapping) anywhere shows the
   * nearest day with a dot on the line and the day's value.
   */
  function lineChart(points, opts) {
    var W = 600
    var H = opts.height
    var max = niceMax(Math.max.apply(null, points.map(function (p) { return p.value })))
    var box = el('div', 'stats-line' + (opts.big ? ' big' : ''))
    box.style.height = H + 'px'
    var x = function (i) {
      return points.length === 1 ? W / 2 : (i / (points.length - 1)) * W
    }
    var y = function (v) {
      return H - 2 - (v / max) * (H - 8)
    }
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', role: 'img', 'aria-label': opts.label + ': ' + n(sum(points, 'value')) + ' in all' })
    svg.appendChild(svgEl('line', { x1: 0, x2: W, y1: y(max), y2: y(max), class: 'stats-line-grid' }))
    svg.appendChild(svgEl('line', { x1: 0, x2: W, y1: H - 1.5, y2: H - 1.5, class: 'stats-line-base' }))
    var d = points
      .map(function (p, i) {
        return (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p.value).toFixed(1)
      })
      .join('')
    svg.appendChild(svgEl('path', { d: d + 'L' + W + ',' + (H - 1.5) + 'L0,' + (H - 1.5) + 'Z', class: 'stats-line-area' }))
    svg.appendChild(svgEl('path', { d: d, class: 'stats-line-path' }))
    var cross = svgEl('line', { x1: 0, x2: 0, y1: 0, y2: H, class: 'stats-line-cross' })
    cross.style.display = 'none'
    svg.appendChild(cross)
    box.appendChild(svg)
    // The top of the scale, written at the gridline.
    var top = el('span', 'stats-line-max', n(max))
    top.style.top = y(max) + 'px'
    box.appendChild(top)
    // The dot is drawn in HTML so it stays round when the chart stretches.
    var dot = el('span', 'stats-line-dot')
    dot.hidden = true
    box.appendChild(dot)
    var tip = el('div', 'stats-line-tip')
    tip.hidden = true
    box.appendChild(tip)
    var pick = function (clientX) {
      var r = svg.getBoundingClientRect()
      var i = Math.round(((clientX - r.left) / r.width) * (points.length - 1))
      i = Math.max(0, Math.min(points.length - 1, i))
      var p = points[i]
      var left = (x(i) / W) * 100
      cross.setAttribute('x1', x(i))
      cross.setAttribute('x2', x(i))
      cross.style.display = ''
      dot.style.left = left + '%'
      dot.style.top = y(p.value) + 'px'
      dot.hidden = false
      tip.textContent = ''
      tip.appendChild(el('strong', '', n(p.value) + ' ' + (p.value === 1 ? opts.one : opts.many)))
      tip.appendChild(el('span', '', day(p.day)))
      tip.style.left = Math.max(8, Math.min(92, left)) + '%'
      tip.hidden = false
    }
    var hide = function () {
      cross.style.display = 'none'
      dot.hidden = true
      tip.hidden = true
    }
    box.addEventListener('pointermove', function (e) {
      pick(e.clientX)
    })
    box.addEventListener('pointerdown', function (e) {
      pick(e.clientX)
    })
    box.addEventListener('pointerleave', hide)
    var wrap = el('div', 'stats-line-wrap')
    wrap.appendChild(box)
    var axis = el('div', 'stats-chart-axis')
    axis.appendChild(el('span', '', day(points[0].day)))
    axis.appendChild(el('span', '', 'Today'))
    wrap.appendChild(axis)
    return wrap
  }

  // ---------- the overview at the top ----------

  var METRICS = [
    { key: 'plays', label: 'Plays', one: 'play', many: 'plays', hint: 'Every time someone opened one of them, once a day per connection (people on the same home or school network count once)' },
    { key: 'players', label: 'New players', one: 'new player', many: 'new players', hint: 'People who opened one of them on mirg.ai for the first time' },
    { key: 'comments', label: 'Comments', one: 'comment', many: 'comments', hint: 'Comments people left under them' }
  ]
  var chosen = 'plays'

  function change(now, before, comparable) {
    if (!comparable) return { text: 'Last 28 days', more: '', dir: 'same' }
    if (!before) return now ? { text: 'New', more: ' in the last 28 days', dir: 'up' } : { text: 'None', more: ' in the 28 days before either', dir: 'same' }
    var pct = Math.round(((now - before) / before) * 100)
    if (pct === 0) return { text: 'Same', more: ' as the 28 days before', dir: 'same' }
    return { text: (pct > 0 ? '▲ ' : '▼ ') + Math.abs(pct) + '%', more: ' from the 28 days before', dir: pct > 0 ? 'up' : 'down' }
  }

  function overview(daily, since) {
    var box = $('stats-overview')
    box.textContent = ''
    if (!daily || daily.length < 2) {
      box.hidden = true
      return
    }
    var recent = daily.slice(-28)
    var before = daily.slice(0, Math.max(0, daily.length - 28))
    // Compare only when the 28 days before are all after whole days of numbers began (days_since).
    var comparable = before.length > 0 && !!since && before[0].day >= since
    var tabs = el('div', 'stats-tabs')
    tabs.setAttribute('role', 'tablist')
    var panel = el('div', 'stats-tab-panel')
    panel.setAttribute('role', 'tabpanel')
    var draw = function () {
      tabs.textContent = ''
      METRICS.forEach(function (m) {
        var now = sum(recent, m.key)
        var c = change(now, sum(before, m.key), comparable)
        var tab = el('button', 'stats-tab' + (m.key === chosen ? ' on' : ''))
        tab.type = 'button'
        tab.setAttribute('role', 'tab')
        tab.setAttribute('aria-selected', String(m.key === chosen))
        tab.title = m.hint
        tab.appendChild(el('span', 'stats-tab-label', m.label))
        tab.appendChild(el('span', 'stats-tab-value', n(now)))
        var ch = el('span', 'stats-tab-change ' + c.dir, c.text)
        ch.appendChild(el('span', 'stats-tab-more', c.more))
        tab.appendChild(ch)
        tab.onclick = function () {
          chosen = m.key
          draw()
        }
        tabs.appendChild(tab)
      })
      var m = METRICS.filter(function (x) {
        return x.key === chosen
      })[0]
      panel.textContent = ''
      panel.appendChild(
        lineChart(
          recent.map(function (d) {
            return { day: String(d.day).slice(0, 10), value: Number(d[m.key]) || 0 }
          }),
          { height: 200, big: true, label: m.label + ' per day, last 28 days', one: m.one, many: m.many }
        )
      )
    }
    draw()
    var head = el('div', 'stats-overview-head')
    head.appendChild(el('h2', '', 'Last 28 days'))
    head.appendChild(el('span', 'fine', 'All your games and apps'))
    box.appendChild(head)
    box.appendChild(tabs)
    box.appendChild(panel)
    box.hidden = false
  }

  // ---------- ideas from players ----------

  function ideas(t, list) {
    var box = $('stats-ideas')
    box.textContent = ''
    if (!list.length) {
      box.hidden = true
      return
    }
    var head = el('div', 'stats-ideas-head')
    head.appendChild(el('h2', '', 'Ideas from players'))
    head.appendChild(el('span', 'fine', 'Drawn from comments. Fix it opens the builder and asks Mirg to make the change, which uses your plan.'))
    box.appendChild(head)
    var ul = el('ul', 'stats-ideas-list')
    list.forEach(function (s) {
      var li = el('li', 'stats-idea')
      var text = el('div', 'stats-idea-text')
      text.appendChild(el('span', 'stats-idea-body', s.body))
      text.appendChild(el('span', 'stats-idea-from', (s.title || s.slug) + ' · ' + s.comments + (s.comments === 1 ? ' player' : ' players')))
      var dismiss = el('button', 'linklike', 'Dismiss')
      dismiss.type = 'button'
      dismiss.setAttribute('aria-label', 'Dismiss: ' + s.body)
      dismiss.onclick = function () {
        li.remove()
        if (!ul.children.length) box.hidden = true
        api(t, 'POST', '/suggestions/resolve', { id: s.id, status: 'dismissed' }).catch(function () {})
      }
      var fix = el('a', 'btn small primary', 'Fix it')
      fix.href = '/create?fix=' + encodeURIComponent(s.id) + '&slug=' + encodeURIComponent(s.slug)
      fix.setAttribute('aria-label', 'Fix it in the builder: ' + s.body)
      li.appendChild(text)
      li.appendChild(dismiss)
      li.appendChild(fix)
      ul.appendChild(li)
    })
    box.appendChild(ul)
    box.hidden = false
  }

  // ---------- play tokens ----------
  // When other people play a game, its creator gets free tokens (the play tokens migrations). GET /stats
  // says whether they are on, the amounts and what was earned, in Mirg tokens.

  // "12.5K", "125K", "1.25M": a Mirg token amount, short (as in the builder).
  function fmtTokens(v) {
    var trim = function (x) {
      return x.indexOf('.') >= 0 ? x.replace(/0+$/, '').replace(/\.$/, '') : x
    }
    v = Number(v) || 0
    if (v >= 1e6) return trim((v / 1e6).toFixed(v >= 1e7 ? 1 : 2)) + 'M'
    if (v >= 1e3) return trim((v / 1e3).toFixed(1)) + 'K'
    return String(Math.round(v))
  }
  function playTokens(pt) {
    var box = $('stats-tokens')
    box.textContent = ''
    if (!pt || !pt.live || !pt.milestones || !pt.milestones.length) {
      box.hidden = true
      return
    }
    var head = el('div', 'stats-ideas-head')
    head.appendChild(el('h2', '', 'Play tokens'))
    box.appendChild(head)
    var steps = pt.milestones.map(function (m, i) {
      return fmtTokens(m.tokens) + ' at ' + n(m.plays) + (i ? '' : ' plays')
    })
    var last = steps.pop()
    box.appendChild(
      el(
        'p',
        'stats-tokens-how',
        'When other people play one of your games, you get free tokens to keep building: ' +
          steps.join(', ') + ' and ' + last + ', for each game. Your own plays don\'t count, nor plays from before play tokens started. Up to ' +
          fmtTokens(pt.cap_tokens) + ' every 30 days, and each lasts 30 days.'
      )
    )
    var earned = el('p', 'stats-tokens-earned')
    earned.appendChild(el('strong', '', fmtTokens(pt.earned_tokens)))
    earned.appendChild(document.createTextNode(' tokens earned' + (pt.earned_30d_tokens < pt.earned_tokens ? ', ' + fmtTokens(pt.earned_30d_tokens) + ' in the last 30 days' : '')))
    box.appendChild(earned)
    box.hidden = false
  }
  // On a card: other people's plays of this game, and how far it is from the next tokens.
  function tokenLine(g, pt) {
    var info = pt && pt.live && !g.hidden && (pt.games || []).filter(function (x) {
      return x.slug === g.slug
    })[0]
    if (!info) return null
    var app = g.kind === 'app'
    var others = Number(info.others_plays) || 0
    var ms = pt.milestones
    var next = ms.filter(function (m) {
      return m.plays > others
    })[0]
    var prev = ms.filter(function (m) {
      return m.plays <= others
    }).pop()
    var all = ms.reduce(function (a, m) {
      return a + (Number(m.tokens) || 0)
    }, 0)
    var line = el('div', 'stats-game-tokens')
    line.title = 'Plays from people who are not you, since play tokens started. Your own plays are in Plays but not here.'
    var text =
      n(others) + ' ' + (app ? (others === 1 ? 'open' : 'opens') : others === 1 ? 'play' : 'plays') + ' by other people. ' +
      (next ? n(next.plays - others) + ' more for ' + fmtTokens(next.tokens) + ' tokens.' : 'All ' + fmtTokens(all) + ' play tokens reached.') +
      (Number(info.earned_tokens) > 0 ? ' Earned: ' + fmtTokens(info.earned_tokens) + '.' : '')
    line.appendChild(el('span', 'stats-game-tokens-text', text))
    var bar = el('span', 'stats-game-tokens-bar')
    var fill = el('span', '')
    var from = prev ? prev.plays : 0
    fill.style.width = (next ? Math.round(((others - from) / (next.plays - from)) * 100) : 100) + '%'
    bar.appendChild(fill)
    bar.setAttribute('aria-hidden', 'true')
    line.appendChild(bar)
    return line
  }

  // ---------- a card per game or app ----------

  /** "a", "a and b", "a, b and c". */
  function joinClauses(parts) {
    return parts.length < 2 ? parts[0] || '' : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1]
  }
  function ofKind(reasons, kind) {
    return reasons.filter(function (r) {
      return r && r.kind === kind && typeof r.text === 'string'
    })
  }
  /**
   * Where a game is with the Mirg iPhone app (the server's share review), as in the Share window:
   * out says why, what the iPhone app does not allow naming the rule (Mirg's terms only for other
   * companies' characters or brands), and what the maker can fix pointing to the ready fix in the
   * Share window. A new version is checked again when it is shared.
   */
  function phoneLine(g) {
    var p = g.iphone
    if (!p || g.kind === 'app' || p.status === 'off') return null
    var box = el('div', 'stats-game-phone ' + p.status)
    if (p.status === 'in') {
      box.textContent = 'In the iPhone app'
      return box
    }
    if (p.status === 'checking') {
      box.textContent = 'Being checked for the iPhone app'
      return box
    }
    var reasons = Array.isArray(p.reasons) ? p.reasons : []
    var rules = ofKind(reasons, 'rule')
    var fixes = ofKind(reasons, 'fix')
    var byMirg = ofKind(reasons, 'mirg').length > 0
    box.appendChild(el('strong', '', 'Not in the iPhone app.'))
    if (byMirg) box.appendChild(document.createTextNode(' Mirg left this version out of the iPhone app.'))
    if (rules.length) {
      box.appendChild(
        document.createTextNode(
          " It can't go in because " +
            joinClauses(rules.map(function (r) {
              return r.text
            })) +
            ". The Mirg iPhone app and the App Store don't allow that"
        )
      )
      var brands = rules.some(function (r) {
        return r.code === 'brands'
      })
      if (brands) {
        var a = el('a', '', "Mirg's terms")
        a.href = '/terms#sharing'
        box.appendChild(document.createTextNode(', and '))
        box.appendChild(a)
        box.appendChild(document.createTextNode(' ask that you have the rights to everything you share'))
      }
      box.appendChild(document.createTextNode('.'))
    }
    if (fixes.length) {
      var words = joinClauses(
        fixes.map(function (r) {
          return r.text
        })
      )
      box.appendChild(
        document.createTextNode(
          rules.length || byMirg
            ? ' It may also not play well on phones: ' + words + '.'
            : ' ' + words.charAt(0).toUpperCase() + words.slice(1) + ". Fix this and share again to get it into the iPhone app (Fix it for phones, in the Share window, writes the request for you)."
        )
      )
    }
    box.appendChild(document.createTextNode(' Each new version you share is checked again.'))
    return box
  }

  function gameCard(g, pt) {
    var app = g.kind === 'app'
    var card = el('article', 'stats-game')
    var head = el('div', 'stats-game-head')
    var pic = el('a', 'stats-game-pic')
    pic.href = '/play?g=' + encodeURIComponent(g.slug)
    var img = new Image()
    img.alt = ''
    img.loading = 'lazy'
    img.src = PLAY_HOST + '/' + g.slug + '/mirg-thumb.jpg'
    img.onerror = function () {
      img.remove()
    }
    pic.appendChild(img)
    head.appendChild(pic)
    var names = el('div', 'stats-game-names')
    var title = el('a', 'stats-game-title', g.title || g.slug)
    title.href = '/play?g=' + encodeURIComponent(g.slug)
    names.appendChild(title)
    var where = g.hidden ? 'Hidden after reports' : g.listed ? 'On mirg.ai' : 'Shared by link only'
    names.appendChild(el('div', 'stats-game-where' + (g.hidden ? ' bad' : ''), (app ? 'App · ' : 'Game · ') + where + (g.category && g.category !== 'Other' ? ' · ' + g.category : '') + (g.phone && !g.iphone ? ' · Phones' : '')))
    head.appendChild(names)
    card.appendChild(head)
    var phone = phoneLine(g)
    if (phone) card.appendChild(phone)

    var nums = el('dl', 'stats-game-nums')
    function add(label, value, hint) {
      var row = el('div')
      if (hint) row.title = hint
      row.appendChild(el('dt', '', label))
      row.appendChild(el('dd', '', value))
      nums.appendChild(row)
    }
    add(app ? 'Opens' : 'Plays', n(g.plays), 'Every time someone opened it, once a day per connection (people on the same home or school network count once)')
    add('Last 7 days', n(g.plays_7d))
    add('Last 24 hours', n(g.plays_24h))
    add(app ? 'People' : 'Players', n(g.players), app ? 'Different people who used it on mirg.ai' : 'Different people who played it on mirg.ai')
    add('Came back', n(g.returning_players), app ? 'People who used it again on another day' : 'Players who played it again on another day')
    add(app ? 'Avg. time' : 'Avg. play time', playTime(g.avg_seconds), 'On computers. Phones open games on their own page, so their time is not known')
    add('From suggestions', n(g.from_suggestions), 'People who found it in For you or Play next')
    add('Comments', n(g.comments))
    if (g.leaderboard_players) add('On the leaderboard', n(g.leaderboard_players))
    card.appendChild(nums)
    var tokens = tokenLine(g, pt)
    if (tokens) card.appendChild(tokens)
    if (g.by_day && g.by_day.length > 1) {
      card.appendChild(el('div', 'stats-chart-title', (app ? 'Opens' : 'Plays') + ', last 30 days'))
      card.appendChild(
        lineChart(
          g.by_day.map(function (d) {
            return { day: String(d.day).slice(0, 10), value: Number(d.plays) || 0 }
          }),
          { height: 72, label: (app ? 'Opens' : 'Plays') + ' per day for the last 30 days', one: app ? 'open' : 'play', many: app ? 'opens' : 'plays' }
        )
      )
    }
    return card
  }

  function show(data) {
    var t = data.totals || {}
    var tiles = $('stats-tiles')
    tiles.textContent = ''
    var tile = function (label, value, hint) {
      var x = el('div', 'stats-tile')
      x.appendChild(el('div', 'stats-tile-value', value))
      x.appendChild(el('div', 'stats-tile-label', label))
      if (hint) x.title = hint
      return x
    }
    tiles.appendChild(tile('Plays, all time', n(t.plays)))
    tiles.appendChild(tile('Last 7 days', n(t.plays_7d)))
    tiles.appendChild(tile('Last 24 hours', n(t.plays_24h)))
    tiles.appendChild(tile('Players', n(t.players), 'Different people who opened your games and apps on mirg.ai'))
    tiles.appendChild(tile('Comments', n(t.comments)))
    tiles.hidden = false
    playTokens(data.play_tokens)
    var games = data.games || []
    overview(games.length ? data.daily : null, data.days_since)
    $('stats-sub').textContent = games.length === 1 ? 'The 1 thing you shared.' : 'The ' + games.length + ' things you shared, most opened first.'
    $('stats-note').textContent =
      'Players, play time and suggestions are counted from November 13, 2026' +
      (data.days_since ? '; plays and players per day from ' + new Date(data.days_since + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : '') +
      '. Total plays go back to when each one was shared.'
    $('stats-note').hidden = false
    var list = $('stats-games')
    list.textContent = ''
    games.forEach(function (g) {
      list.appendChild(gameCard(g, data.play_tokens))
    })
    $('stats-empty').hidden = games.length > 0
  }

  token().then(function (t) {
    if (!t) {
      $('stats-signin').hidden = false
      return
    }
    return api(t, 'GET', '/stats')
      .then(function (body) {
        show(body)
        // Ideas from players come after the numbers; the page works without them.
        if ((body.games || []).length) {
          api(t, 'POST', '/suggestions', {})
            .then(function (out) {
              ideas(t, out.suggestions || [])
            })
            .catch(function () {})
        }
      })
      .catch(function (e) {
        if (e && e.status === 401) {
          $('stats-signin').hidden = false
          return
        }
        $('stats-error').textContent = (e && e.message) || 'The stats could not load. Refresh the page to try again.'
        $('stats-error').hidden = false
      })
  })
})()
