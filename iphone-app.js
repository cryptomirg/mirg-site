// The page around an app in the Mirg iPhone app (Apps tab): https://mirg.ai/iphone-app?g=<app>.
// The Mirg app for Android opens the same page as https://mirg.ai/iphone-app?g=<app>&client=android-phone and
// sets the same cookies, so what is said of the iPhone app here is true of both. `client` is what the page calls
// itself to Mirg (x-mirg-client); it opens nothing up: both apps get the same rules.
// Only the phone apps open it, in their own web view. Like mirg.ai/play, it runs the app at the app's
// own address and answers the Mirg toolkit for it (apphost.js), but for the phone:
// - it opens only an app Mirg approved for the iPhone app in its current version (the phone_apps list,
//   migration 20270110000100_phone_apps.sql), even if the app's list on the phone is out of date;
// - nothing around the app: no site links, prices, comments or suggestions (App Review 3.1.1);
// - the person's Mirg sign-in comes from the phone app as three cookies, which it sets in its web views
//   before opening this page: an access token (which the app renews while the mini app is open and
//   removes when it closes), when that runs out (ms), and the install id the app sends Mirg. The refresh
//   token never leaves the phone app. Mini apps cannot read them: they run at their own address, and the
//   cookies are only for mirg.ai. Nothing native is exposed to this page or to the app (no bridge).
//   Which names is up to the address (`client`), see NAMES below;
// - Google's Gemini answers only people of 18 and older: the phone app says so with &adult=1. Without it,
//   as from every iPhone app up to 1.7, apphost.js refuses Gemini before anything is sent;
// - the microphone, camera and location: never (the list leaves out apps that ask, the frame is not
//   given them, and the iPhone app refuses them); lists shared with everyone using an app: off.
;(function () {
  var SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
  var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
  var PLAY_HOST = 'https://play.mirg.ai'
  var asked = new URLSearchParams(location.search)
  var name = asked.get('g') || ''
  var frame = document.getElementById('app')

  function say(title, text) {
    frame.hidden = true
    document.getElementById('note-title').textContent = title
    document.getElementById('note-text').textContent = text
    document.getElementById('note').hidden = false
  }

  // Games on play.mirg.ai and apps at their own addresses can set cookies for all of mirg.ai (Domain=mirg.ai). With a
  // sign-in of their own planted here, what the person saves would go to somebody else's account. So a phone app that says
  // who it is in the address uses __Host- names, which browsers take from mirg.ai itself only, and nothing else is read
  // then, also when they are missing. The iPhone apps up to 1.7 say nothing and use the old names; the next one can
  // change over by adding &client=ios-iphone and setting the new ones.
  var NAMES = asked.has('client') ? ['__Host-mirg-token', '__Host-mirg-expires', '__Host-mirg-device'] : ['mirg_iphone_token', 'mirg_iphone_expires', 'mirg_iphone_device']
  /** The different values this page is given under a name: more than one when somebody else set it too. */
  function values(name) {
    var found = []
    document.cookie.split(';').forEach(function (part) {
      var at = part.indexOf('=')
      // Only the space the browser itself puts between two: trim() also takes others away, and with one of those in front
      // anybody may set the name for all of mirg.ai.
      if (at < 0 || part.slice(0, at).replace(/^ /, '') !== name) return
      var value = part.slice(at + 1).trim()
      if (found.indexOf(value) < 0) found.push(value)
    })
    return found
  }
  function planted() {
    return NAMES.some(function (name) {
      return values(name).length > 1
    })
  }
  /** Removes what another address on mirg.ai set. The phone app's own cookies have no Domain, so these lines never touch them. */
  function removePlanted() {
    // Every path that can reach this page, and more: "/", "/i", "/ip" and so on.
    for (var end = 1; end <= location.pathname.length; end++) {
      NAMES.forEach(function (name) {
        ;['mirg.ai', '.mirg.ai'].forEach(function (domain) {
          ;['SameSite=Lax', 'SameSite=None; Partitioned'].forEach(function (kind) {
            document.cookie = name + '=; Domain=' + domain + '; Path=' + location.pathname.slice(0, end) + '; Max-Age=0; Secure; ' + kind
          })
        })
      })
    }
  }
  /** One of the three, or null. When it cannot be told whose they are, none of them counts and the page asks to open the app again. */
  function cookie(which) {
    if (planted()) {
      removePlanted()
      if (planted()) return null
    }
    var value = values(NAMES[which])[0]
    try {
      return value ? decodeURIComponent(value) : null
    } catch (e) {
      return null
    }
  }
  // Once now, while the phone app's own are surely here: a planted one alone, after they ran out, could not be told from them.
  cookie(0)

  if (!/^[a-z0-9-]{3,64}$/.test(name) || !window.MirgAppHost) return say('App not found', 'Close it and pick another app.')

  MirgAppHost.phone({
    // apphost.js takes only the two names it knows; without one this is the iPhone app.
    client: asked.get('client'),
    adult: asked.get('adult') === '1',
    session: function () {
      var t = cookie(0)
      var e = Number(cookie(1))
      return t && e > 0 ? { accessToken: t, expiresAt: e, email: '' } : null
    },
    device: function () {
      var d = cookie(2)
      return d && /^[A-Za-z0-9-]{8,64}$/.test(d) ? d : null
    }
  })

  // The Android app has a shorter list (shares.android_off, migration 20270202000000_android_client.sql).
  var list = '/rest/v1/phone_apps?select=slug,title' + (asked.get('client') === 'android-phone' ? '&android_off=is.false' : '') + '&slug=eq.'
  var approved = fetch(SUPABASE + list + name, { headers: { apikey: KEY, authorization: 'Bearer ' + KEY } }).then(function (r) {
    if (!r.ok) throw new Error('offline')
    return r.json()
  })
  var info = fetch(PLAY_HOST + '/' + name + '/mirg-share.json').then(function (r) {
    if (r.status === 423) throw new Error('held')
    if (!r.ok) throw new Error('missing')
    return r.json()
  })
  Promise.all([approved, info, MirgAppHost.originFor(name)])
    .then(function (got) {
      var row = Array.isArray(got[0]) ? got[0][0] : null
      var share = got[1] || {}
      if (!row || share.kind !== 'app') return say('Not available right now', 'This version of the app is waiting for Mirg to check it. Try again later.')
      var title = String(row.title || share.title || 'This app').slice(0, 80)
      document.title = title
      frame.setAttribute('allow', MirgAppHost.allowFor([]))
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-modals allow-downloads')
      MirgAppHost.attach({ frame: frame, slug: name, title: title, origin: got[2] })
      frame.hidden = false
      // The frame may show this app's own address and nothing else (not even another share on Mirg).
      MirgAppHost.onlyFrames([got[2]])
      frame.src = got[2] + '/' + name + '/'
    })
    .catch(function (err) {
      var why = err && err.message
      if (why === 'held') say('Waiting for a quick check', 'Mirg is looking at this app. Try again a little later.')
      else if (why === 'missing') say('App not found', 'Its maker may have stopped sharing it.')
      else say('The app could not load', 'Check your connection, then close it and try again.')
    })
})()
