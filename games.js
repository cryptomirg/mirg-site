// The games page (every shared game whose maker chose to show it, to search, filter and sort, with
// suggestions for returning visitors on top) and a creator's page at /u/<name> (that creator's shown games, most
// played first). The lists come from Mirg's database as public, read-only lists; each game plays
// on its own page.
;(function () {
  var REST = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co/rest/v1/'
  var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
  var PLAY_HOST = 'https://play.mirg.ai'
  var grid = document.getElementById('games-grid')
  var empty = document.getElementById('games-empty')
  var creatorHead = document.getElementById('creator-name')
  // Titles and descriptions in this visitor's language (words.js), when Mirg has them.
  var words = window.mirgWords || { select: '', put: function (el, text) { el.textContent = text; return el }, has: function () { return false }, of: function (g) { return g } }
  function get(path) {
    return fetch(REST + path, { headers: { apikey: KEY, authorization: 'Bearer ' + KEY } }).then(function (r) {
      // A server from before descriptions or apps has no "description" or "kind" for each share: ask
      // again without it (no descriptions; all games).
      // A server from before translations: the originals (asked about first, being the newest).
      if (!r.ok && /,tr:translations->/.test(path)) return get(path.replace(/,tr:translations->[a-z]+/, ''))
      if (!r.ok && /,description\b/.test(path)) return get(path.replace(/,description\b/, ''))
      if (!r.ok && /[,=]kind\b/.test(path)) return get(path.replace(/,kind\b/, ''))
      if (!r.ok) throw new Error('list failed')
      return r.json()
    })
  }
  function plural(n, one, many) {
    return n === 1 ? '1 ' + one : n.toLocaleString() + ' ' + many
  }
  function playPath(game) {
    return '/play?g=' + encodeURIComponent(game.slug)
  }
  function picture(game) {
    var pic = document.createElement('div')
    pic.className = 'game-thumb'
    var img = document.createElement('img')
    img.alt = ''
    img.loading = 'lazy'
    img.src = PLAY_HOST + '/' + game.slug + '/mirg-thumb.jpg'
    // Games shared while they were not running have no picture: show the title instead.
    img.onerror = function () {
      img.remove()
      pic.classList.add('none')
      pic.insertBefore(words.put(document.createElement('span'), game.title, game.tr && game.tr.title), pic.firstChild)
    }
    pic.appendChild(img)
    return pic
  }
  function byline(game) {
    var by = document.createElement('a')
    by.className = 'game-by'
    by.href = '/u/' + game.handle
    by.textContent = 'by @' + game.handle
    return by
  }
  function badge(className, text) {
    var tag = document.createElement('span')
    tag.className = className
    tag.textContent = text
    return tag
  }
  function card(game, showBy, rank) {
    var box = document.createElement('div')
    box.className = 'game-card'
    var a = document.createElement('a')
    a.className = 'game-open'
    a.href = playPath(game)
    var name = document.createElement('div')
    name.className = 'game-name'
    var title = document.createElement('span')
    title.className = 'game-title'
    words.put(title, game.title, game.tr && game.tr.title)
    // A play icon and the count: "▶ 120", or "▶ 12 today" in the top three.
    var plays = document.createElement('span')
    plays.className = 'game-plays'
    var today = rank && game.plays_today
    var n = today ? game.plays_today : Number(game.plays) || 0
    plays.setAttribute('aria-label', plural(n, 'play', 'plays') + (today ? ' today' : ''))
    plays.innerHTML = '<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M3 1.8v8.4a.6.6 0 0 0 .9.5l6.6-4.2a.6.6 0 0 0 0-1L3.9 1.3a.6.6 0 0 0-.9.5Z" fill="currentColor"/></svg>'
    plays.appendChild(document.createTextNode(n.toLocaleString() + (today ? ' today' : '')))
    name.appendChild(title)
    name.appendChild(plays)
    var pic = picture(game)
    if (rank) pic.appendChild(badge('game-rank', '#' + rank))
    // Its first tag on the picture ("music"), or the old type for a game shared before tags.
    var label = game.tags && game.tags.length ? game.tags[0] : game.category && game.category !== 'Other' ? game.category : ''
    if (label) pic.appendChild(badge('game-type', label))
    a.appendChild(pic)
    a.appendChild(name)
    describe(box, a, game.description, game.tr && game.tr.description)
    box.appendChild(a)
    if (showBy && game.handle) box.appendChild(byline(game))
    // The heart (favs.js): on the picture's corner, shown on hover where a pointer can hover, always on touch screens.
    if (window.mirgFavs) box.appendChild(window.mirgFavs.heart(game))
    return box
  }
  /**
   * What it is, in the maker's words (or Mirg's): over the bottom of the picture when the card is
   * hovered or focused, under the title on touch screens (styles.css). Cards without one stay as they were.
   */
  function describe(box, a, text, translated) {
    text = typeof text === 'string' ? text.trim() : ''
    if (!text) return
    var desc = document.createElement('div')
    desc.className = 'game-desc'
    // The lines are cut short inside, so the padding around them stays clear.
    var lines = document.createElement('span')
    lines.className = 'game-desc-text'
    words.put(lines, text, translated)
    desc.appendChild(lines)
    a.appendChild(desc)
    box.classList.add('with-desc')
  }
  function show(games, showBy) {
    grid.textContent = ''
    if (!games.length) return (empty.hidden = false)
    games.forEach(function (g) {
      grid.appendChild(card(g, showBy))
    })
  }
  function placeholders() {
    for (var i = 0; i < 8; i++) {
      var box = document.createElement('div')
      box.className = 'game-card loading'
      grid.appendChild(box)
    }
  }
  /** Lower case with accents and punctuation gone, so "dont" finds "Don't Fall Off". */
  function plain(text) {
    return String(text || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .toLowerCase()
  }

  var FIELDS = 'slug,title,created_at,updated_at,plays,plays_today,handle,category,tags,description,kind' + words.select
  function date(text) {
    return Date.parse(text) || 0
  }
  var SORTS = {
    new: function (a, b) {
      return date(b.created_at) - date(a.created_at)
    },
    updated: function (a, b) {
      return date(b.updated_at) - date(a.updated_at)
    },
    old: function (a, b) {
      return date(a.created_at) - date(b.created_at)
    },
    plays: function (a, b) {
      return b.plays - a.plays
    },
    today: function (a, b) {
      return b.plays_today - a.plays_today || b.plays - a.plays
    },
    // By the titles as shown (translated or not).
    az: function (a, b) {
      return words.of(a).title.localeCompare(words.of(b).title, undefined, { sensitivity: 'base' })
    },
    za: function (a, b) {
      return words.of(b).title.localeCompare(words.of(a).title, undefined, { sensitivity: 'base' })
    }
  }

  // The microphone next to search: the browser's own speech recognition (Chrome, Edge, Safari)
  // types what was said into the search box. Hidden where the browser has none.
  function voiceSearch(search) {
    var mic = document.getElementById('games-mic')
    var Speech = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!mic || !Speech) return
    var listening = null
    mic.hidden = false
    function stop() {
      listening = null
      mic.classList.remove('listening')
      mic.setAttribute('aria-label', 'Search by voice')
    }
    mic.addEventListener('click', function () {
      if (listening) return listening.stop()
      var rec = new Speech()
      rec.lang = navigator.language || 'en-US'
      rec.interimResults = true
      rec.maxAlternatives = 1
      rec.onresult = function (e) {
        var said = ''
        for (var i = 0; i < e.results.length; i++) said += e.results[i][0].transcript
        search.value = said.replace(/[.?!]+$/, '').trim()
        search.dispatchEvent(new Event('input'))
      }
      rec.onend = stop
      rec.onerror = stop
      try {
        rec.start()
        listening = rec
        mic.classList.add('listening')
        mic.setAttribute('aria-label', 'Stop listening')
      } catch (err) {
        stop()
      }
    })
  }

  // mirg.ai's worker (site-worker) may have put the list in already, for crawlers: it stays until drawn again.
  if (!grid.children.length) placeholders()

  if (!creatorHead) {
    var search = document.getElementById('games-search')
    var count = document.getElementById('games-count')
    var none = document.getElementById('games-none')
    var noneText = document.getElementById('games-none-text')
    var sortBox = document.getElementById('games-sort')
    var typeBox = document.getElementById('games-types')
    // The worker's links to each tag's page, for crawlers: this page has its own buttons.
    typeBox.textContent = ''
    // "For you": suggestions for every visitor, from what Mirg knows about them (recs.js).
    var forYou = document.getElementById('games-foryou')
    // "Favorites": what this person saved with the heart (favs.js), while signed in.
    var favBox = document.getElementById('games-favs')
    var favList = document.getElementById('games-favs-list')
    var favMore = document.getElementById('games-favs-more')
    var favAll = false
    var favCards = {}
    var FAV_ROW = 4
    // On a phone the shelf is one row to swipe through (styles.css), so it shows them all.
    var favRow = window.matchMedia ? matchMedia('(max-width: 640px)') : { matches: false }
    // The All games heading carries its own sort and count, so they apply to that list only.
    var allHead = document.getElementById('games-all-head')
    var allTitle = document.getElementById('games-all-title')
    voiceSearch(search)
    var params = new URLSearchParams(location.search)
    var games = []
    // The tag picked in the bar (?tag=music); old links with ?type=Arcade still work.
    // A tag's own page (mirg.ai/games/<tag>, mirg.ai/apps/<tag>, from site-worker) starts on that tag.
    var pageTag = (grid.getAttribute('data-tag') || '').toLowerCase()
    var pageKind = grid.getAttribute('data-kind') || ''
    var type = (params.get('tag') || params.get('type') || pageTag).toLowerCase()
    // One page for everything. Once apps launch, the top filters are All, Games and Apps (?kind=games
    // or ?kind=apps), and picking Games or Apps opens its own row of tags under it. Before apps, the
    // page is games only, with the tag row as before.
    var appsLive = window.MIRG_APPS_LIVE === true || window.__MIRG_APPS_LIVE === true
    var kind = params.get('kind') === 'apps' ? 'app' : params.get('kind') === 'games' ? 'game' : pageKind
    var kindBox = null
    var gameTags = []
    if (SORTS[params.get('sort')]) sortBox.value = params.get('sort')
    search.value = params.get('q') || ''

    // The search and sort stay in the address, so a filtered list can be shared or reloaded.
    function remember() {
      var next = new URLSearchParams()
      if (search.value.trim()) next.set('q', search.value.trim())
      if (sortBox.value !== 'new') next.set('sort', sortBox.value)
      if (type) next.set('tag', type)
      if (appsLive && kind) next.set('kind', kind === 'app' ? 'apps' : 'games')
      var query = next.toString()
      // A tag's own page keeps its address while it shows just that; anything else is the home page's.
      var own = !search.value.trim() && sortBox.value === 'new' && type === pageTag && kind === pageKind
      try {
        history.replaceState(null, '', own ? location.pathname : '/' + (query ? '?' + query : ''))
      } catch (e) {}
    }
    function render() {
      var words = plain(search.value).split(/\s+/).filter(Boolean)
      var found = games.filter(function (g) {
        // The original title and its translation both find it.
        var text = plain(g.title + ' ' + ((g.tr && g.tr.title) || '') + ' ' + (g.handle || '') + ' ' + (g.tags || []).join(' '))
        return (
          (!kind || (g.kind || 'game') === kind) &&
          (!type || (g.tags || []).indexOf(type) !== -1 || (g.category || '').toLowerCase() === type) &&
          words.every(function (w) {
            return text.indexOf(w) !== -1
          })
        )
      })
      found.sort(SORTS[sortBox.value])
      var filtered = words.length > 0 || Boolean(type)
      if (forYou) forYou.hidden = filtered || !forYou.dataset.shown
      renderFavs(filtered)
      grid.textContent = ''
      found.forEach(function (g) {
        g.card = g.card || card(g, true)
        grid.appendChild(g.card)
      })
      var one = kind === 'app' ? 'app' : kind === 'game' || !appsLive ? 'game' : 'creation'
      var many = kind === 'app' ? 'apps' : kind === 'game' || !appsLive ? 'games' : 'creations'
      var ofKind = games.filter(function (g) { return !kind || (g.kind || 'game') === kind }).length
      var label = kind === 'app' ? 'apps' : kind === 'game' || !appsLive ? 'games' : ''
      allTitle.textContent = words.length ? 'Results' : type ? type.charAt(0).toUpperCase() + type.slice(1) + (label ? ' ' + label : '') : label ? 'All ' + label : 'Everything'
      count.textContent = filtered ? found.length + ' of ' + plural(ofKind, one, many) : plural(ofKind, one, many)
      none.hidden = found.length > 0
      document.getElementById('games-clear').hidden = !filtered && !(appsLive && kind)
      noneText.textContent = 'No ' + (type ? type + ' ' : '') + (label || 'games or apps') + (words.length ? ' match "' + search.value.trim() + '".' : ' yet.')
      // Suggestions are games: they show on Everything and Games.
      if (forYou && kind === 'app') forYou.hidden = true
      // The row of tags: before apps, always; with apps, under Games or Apps once one is picked.
      typeBox.hidden = (appsLive && !kind) || !typeBox.children.length
      if (kindBox)
        [].forEach.call(kindBox.children, function (b) {
          b.setAttribute('aria-pressed', String(b.dataset.kind === kind))
        })
      ;[].forEach.call(typeBox.children, function (b) {
        b.setAttribute('aria-pressed', String(b.dataset.type === type))
      })
    }
    /**
     * The Favorites shelf, above everything else: the saved games and apps of the kind picked (All,
     * Games or Apps), newest first, one row until "Show all". Hidden while searching or on a tag, and
     * when there are none (or no one is signed in).
     */
    function renderFavs(filtered) {
      if (!favBox || !window.mirgFavs) return
      var list = window.mirgFavs.list().filter(function (g) {
        return !kind || (g.kind || 'game') === kind
      })
      favBox.hidden = filtered || !list.length
      if (favBox.hidden) return
      // A game already in the public list is shown with its numbers from there.
      var bySlug = {}
      games.forEach(function (g) {
        bySlug[g.slug] = g
      })
      favList.textContent = ''
      list.slice(0, favAll || favRow.matches ? list.length : FAV_ROW).forEach(function (f) {
        favCards[f.slug] = favCards[f.slug] || card(bySlug[f.slug] || f, true)
        favList.appendChild(favCards[f.slug])
      })
      favMore.hidden = favRow.matches || list.length <= FAV_ROW
      favMore.textContent = favAll ? 'Show fewer' : 'Show all ' + list.length
    }
    if (favMore)
      favMore.addEventListener('click', function () {
        favAll = !favAll
        render()
      })
    if (favRow.addEventListener) favRow.addEventListener('change', function () { render() })
    if (window.mirgFavs) {
      // A heart tapped anywhere on the page (or the list read once signed in) updates the shelf.
      window.mirgFavs.onChange(function () {
        render()
      })
    }

    /** The row of tags for what is shown: games' most played tags, or the apps' most used ones. */
    function renderTags() {
      var tags
      if (kind === 'app') {
        var counts = {}
        games.forEach(function (g) {
          if (g.kind === 'app') (g.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1 })
        })
        tags = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b) }).slice(0, 12)
      } else tags = gameTags.slice()
      // A tag picked from a link stays in the row even when it is not among the most used.
      if (type && tags.indexOf(type) === -1) tags.push(type)
      typeBox.textContent = ''
      if (!tags.length) return
      ;[''].concat(tags).forEach(function (t) {
        var chip = document.createElement('button')
        chip.type = 'button'
        chip.textContent = t || (appsLive ? (kind === 'app' ? 'All apps' : 'All games') : 'All')
        chip.dataset.type = t
        chip.addEventListener('click', function () {
          type = t
          changed()
        })
        typeBox.appendChild(chip)
      })
    }
    function changed() {
      render()
      remember()
    }
    search.addEventListener('input', changed)
    sortBox.addEventListener('change', changed)
    document.getElementById('games-clear').addEventListener('click', function () {
      search.value = ''
      type = ''
      if (appsLive && kind) {
        kind = ''
        renderTags()
      }
      changed()
      search.focus()
    })

    get('public_games?select=' + FIELDS + '&limit=1000')
      .then(function (list) {
        games = list
        games.forEach(function (g) {
          g.plays = Number(g.plays) || 0
          g.plays_today = Number(g.plays_today) || 0
        })
        if (!games.length) {
          grid.textContent = ''
          empty.hidden = false
          return
        }
        document.getElementById('games-tools').hidden = false
        allHead.hidden = false
        // "Translated · Show original", once, beside the count, when any title or description is translated.
        if (games.some(words.has) && words.toggle) {
          allHead.insertBefore(words.toggle(), count)
          document.addEventListener('mirg-words', render)
        }
        // Apps may already be listed (an account testing them): the page then shows everything.
        if (games.some(function (g) { return g.kind === 'app' })) appsLive = true
        if (!appsLive) kind = 'game'
        // With apps: All, Games and Apps at the top.
        if (appsLive) {
          kindBox = document.createElement('div')
          kindBox.className = 'games-kinds'
          kindBox.setAttribute('role', 'group')
          kindBox.setAttribute('aria-label', 'Show')
          ;[['', 'All'], ['game', 'Games'], ['app', 'Apps']].forEach(function (k) {
            var b = document.createElement('button')
            b.type = 'button'
            b.dataset.kind = k[0]
            b.textContent = k[1]
            b.addEventListener('click', function () {
              if (kind === k[0]) return
              kind = k[0]
              type = ''
              renderTags()
              changed()
            })
            kindBox.appendChild(b)
          })
          typeBox.parentNode.insertBefore(kindBox, typeBox)
        }
        // The tags of the most played games, from the server; apps' tags come from the apps listed.
        fetch(REST + 'rpc/popular_tags', { method: 'POST', headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json' }, body: JSON.stringify({ max_count: 12 }) })
          .then(function (r) {
            return r.ok ? r.json() : []
          })
          .catch(function () {
            return []
          })
          .then(function (rows) {
            gameTags = rows.map(function (r) {
              return r.tag
            })
            renderTags()
            render()
          })
        render()
        if (window.mirgFavs && window.mirgFavs.signedIn()) window.mirgFavs.load().then(render)
        if (forYou && window.mirgRecs) {
          // The suggestions' descriptions and translations, from the list already here.
          var known = {}
          games.forEach(function (g) {
            known[g.slug] = { description: g.description, tr: g.tr }
          })
          window.mirgRecs.show({ box: forYou, list: document.getElementById('games-foryou-list'), count: 8, known: known }).then(function (shown) {
            if (shown) forYou.dataset.shown = '1'
            render()
          })
        }
      })
      .catch(function () {
        // The list the worker put in is still good to look at.
        if (grid.getAttribute('data-listed')) return
        grid.textContent = ''
        empty.textContent = 'The games could not load. Refresh the page to try again.'
        empty.hidden = false
      })
    return
  }

  // A creator's page.
  var handle = (new URLSearchParams(location.search).get('u') || '').toLowerCase()
  var sub = document.getElementById('creator-sub')
  var link = document.getElementById('creator-link')
  function missing() {
    creatorHead.textContent = 'Creator not found'
    sub.textContent = 'There is no creator by that name, or they have no games on mirg.ai yet.'
    document.getElementById('creator-grid-wrap').hidden = true
  }
  if (!/^[a-z0-9_]{2,20}$/.test(handle)) return missing()
  // Show the short address, mirg.ai/u/<name>, in the address bar.
  try {
    history.replaceState(null, '', '/u/' + handle)
  } catch (e) {}
  Promise.all([get('public_creators?select=handle,link&handle=eq.' + handle), get('public_games?select=' + FIELDS + '&handle=eq.' + handle + '&order=plays.desc&limit=120')])
    .then(function (both) {
      var creator = both[0][0]
      var games = both[1]
      if (!creator) return missing()
      creatorHead.textContent = '@' + creator.handle
      document.title = '@' + creator.handle + ' · Games made with Mirg'
      var total = games.reduce(function (n, g) {
        return n + (Number(g.plays) || 0)
      }, 0)
      sub.textContent = plural(games.length, 'game', 'games') + ' · ' + plural(total, 'play', 'plays')
      if (games.some(words.has) && words.toggle) {
        sub.appendChild(document.createTextNode(' · '))
        sub.appendChild(words.toggle())
      }
      if (creator.link) {
        link.href = creator.link
        link.textContent = creator.link.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '') + ' ↗'
        link.hidden = false
      }
      show(games, false)
    })
    .catch(missing)
})()
