// The "Creator plan" card (docs/publish-api.md, section 3): a plain test of whether people who publish
// on Mirg would want a paid plan for it. The plan does not exist. The card says so, charges nothing and
// opens nothing to pay; a tap on "I want this" is counted, and that is all.
//
//   window.mirgCreatorPlan(container, where)   where: 'publish' (after a success) or 'stats'
//
// It fills `container` and shows it (true), or hides it (false) while the card is off (LIVE) or no one
// is signed in. It sends creator_plan_seen once half of the card has been on screen for a second, and
// creator_plan_click on the tap, through POST /track with the sign-in the web builder keeps in this
// browser. Someone who has tapped sees the thanks from then on. Looks: creatorplan.css, which the page
// loads itself.
;(function () {
  // Off until the owner approves the card: nothing is drawn and nothing is sent, on any page.
  var LIVE = false

  // The planned price, the only place it is written. '' leaves the price out of the card.
  var PRICE = '$6 a month'

  var SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
  var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
  var SESSION_KEY = 'mirg-web-session'
  var TAPPED_KEY = 'mirg-creator-plan'
  var INCLUDES = [
    'More games and apps live at once',
    'Numbers on who plays and where they come from',
    'A link name you pick',
    'A featured spot on mirg.ai'
  ]

  function read(key) {
    try {
      return JSON.parse(localStorage.getItem(key) || 'null')
    } catch (e) {
      return null
    }
  }
  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch (e) {}
  }

  // A valid sign-in, refreshed if it is about to run out; null when there is none (as in stats.js).
  function token() {
    var s = read(SESSION_KEY)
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
        write(SESSION_KEY, { accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: Date.now() + (d.expires_in || 3600) * 1000, email: (d.user && d.user.email) || s.email })
        return d.access_token
      })
  }
  function track(kind) {
    return token().then(function (t) {
      if (!t) return 401
      return fetch(SUPABASE + '/functions/v1/api/track', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: kind })
      }).then(function (r) {
        return r.ok ? 200 : r.status
      })
    })
  }

  // Whose tap it was: the account's id, read from the sign-in, so someone else who signs in on this
  // computer gets their own answer. null when no one is signed in.
  function person() {
    var s = read(SESSION_KEY)
    if (!s || !s.accessToken) return null
    try {
      var part = String(s.accessToken).split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
      return JSON.parse(atob(part)).sub || 'someone'
    } catch (e) {
      return 'someone'
    }
  }
  function tapped(who) {
    var all = read(TAPPED_KEY)
    return Boolean(all && typeof all === 'object' && all[who])
  }

  var seen = false
  function sendSeen() {
    if (seen) return Promise.resolve()
    seen = true
    return track('creator_plan_seen').catch(function () {})
  }
  // Half of the card on screen for a second counts as seen.
  function watch(card) {
    if (!('IntersectionObserver' in window)) return
    var timer = null
    var io = new IntersectionObserver(
      function (entries) {
        clearTimeout(timer)
        if (entries[entries.length - 1].intersectionRatio < 0.5) return
        timer = setTimeout(function () {
          io.disconnect()
          if (card.isConnected) sendSeen()
        }, 1000)
      },
      { threshold: 0.5 }
    )
    io.observe(card)
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text != null) e.textContent = text
    return e
  }
  function thanks() {
    var p = el('p', 'cplan-thanks', "Thanks. It isn't ready yet. We'll email you if we launch it.")
    p.tabIndex = -1
    return p
  }

  window.mirgCreatorPlan = function (container, where) {
    if (!container) return false
    var who = LIVE ? person() : null
    container.textContent = ''
    container.hidden = !who
    if (!who) return false

    var card = el('section', 'cplan')
    card.setAttribute('data-where', where || '')
    card.setAttribute('aria-labelledby', 'cplan-title')
    var head = el('div', 'cplan-head')
    var title = el('h2', '', 'Creator plan')
    title.id = 'cplan-title'
    head.appendChild(title)
    head.appendChild(el('span', 'cplan-soon', 'Coming soon'))
    card.appendChild(head)
    card.appendChild(el('p', 'cplan-lead', "We're thinking of a plan for people who publish on Mirg. It doesn't exist yet. It would include:"))
    var list = el('ul', 'cplan-list')
    INCLUDES.forEach(function (text) {
      list.appendChild(el('li', '', text))
    })
    card.appendChild(list)
    if (PRICE) card.appendChild(el('p', 'cplan-price', 'Planned price: ' + PRICE))

    if (tapped(who)) {
      card.appendChild(thanks())
      container.appendChild(card)
      return true
    }

    var act = el('div', 'cplan-act')
    var want = el('button', 'btn primary', 'I want this')
    want.type = 'button'
    act.appendChild(want)
    act.appendChild(el('span', 'cplan-free', 'Nothing is charged.'))
    card.appendChild(act)
    var error = el('p', 'cplan-error')
    error.setAttribute('role', 'alert')
    card.appendChild(error)

    want.addEventListener('click', function () {
      want.disabled = true
      error.textContent = ''
      // A tap within the first second: they saw it, too.
      sendSeen()
        .then(function () {
          return track('creator_plan_click')
        })
        .catch(function () {
          return 0
        })
        .then(function (status) {
          // Thanked only once it is saved: "we'll email you" is true only then.
          if (status !== 200) {
            want.disabled = false
            error.textContent = status === 401 ? 'Your sign-in ran out. Sign in again, then tap this once more.' : 'That did not save. Check your connection and try again.'
            want.focus()
            return
          }
          var all = read(TAPPED_KEY)
          all = all && typeof all === 'object' ? all : {}
          all[who] = Date.now()
          write(TAPPED_KEY, all)
          var done = thanks()
          act.replaceWith(done)
          error.remove()
          // The button is gone: whoever used the keyboard or a screen reader is taken to the answer.
          done.focus({ preventScroll: true })
        })
    })
    container.appendChild(card)
    watch(card)
    return true
  }
})()
