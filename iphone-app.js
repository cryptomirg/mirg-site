// The page around an app in the Mirg iPhone app (Apps tab): https://mirg.ai/iphone-app?g=<app>.
// Only the iPhone app opens it, in its own web view. Like mirg.ai/play, it runs the app at the app's
// own address and answers the Mirg toolkit for it (apphost.js), but for the phone:
// - it opens only an app Mirg approved for the iPhone app in its current version (the phone_apps list,
//   migration 20270110000100_phone_apps.sql), even if the app's list on the phone is out of date;
// - nothing around the app: no site links, prices, comments or suggestions (App Review 3.1.1);
// - the person's Mirg sign-in comes from the iPhone app as cookies on this page's own path, which the
//   app sets in its web views before opening this page: mirg_iphone_token (an access token, which the
//   app renews while the app is open and removes when it closes), mirg_iphone_expires (when it runs
//   out, ms) and mirg_iphone_device (the install id the app sends Mirg). The refresh token never leaves
//   the iPhone app. Apps cannot read them: an app runs at its own address, and the cookies are only for
//   this path on mirg.ai. Nothing native is exposed to this page or to the app (no bridge);
// - the microphone, camera and location: never (the list leaves out apps that ask, the frame is not
//   given them, and the iPhone app refuses them); lists shared with everyone using an app: off.
;(function () {
  var SUPABASE = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co'
  var KEY = 'sb_publishable_RTQ8CSTfuHByAw1-_bbqag_NX0-kQhp'
  var PLAY_HOST = 'https://play.mirg.ai'
  var name = new URLSearchParams(location.search).get('g') || ''
  var frame = document.getElementById('app')

  function say(title, text) {
    frame.hidden = true
    document.getElementById('note-title').textContent = title
    document.getElementById('note-text').textContent = text
    document.getElementById('note').hidden = false
  }
  function cookie(key) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + key + '=([^;]*)'))
    if (!m) return null
    try {
      return decodeURIComponent(m[1])
    } catch (e) {
      return null
    }
  }

  if (!/^[a-z0-9-]{3,64}$/.test(name) || !window.MirgAppHost) return say('App not found', 'Close it and pick another app.')

  MirgAppHost.phone({
    session: function () {
      var t = cookie('mirg_iphone_token')
      var e = Number(cookie('mirg_iphone_expires'))
      return t && e > 0 ? { accessToken: t, expiresAt: e, email: '' } : null
    },
    device: function () {
      var d = cookie('mirg_iphone_device')
      return d && /^[A-Za-z0-9-]{8,64}$/.test(d) ? d : null
    }
  })

  var approved = fetch(SUPABASE + '/rest/v1/phone_apps?select=slug,title&slug=eq.' + name, { headers: { apikey: KEY, authorization: 'Bearer ' + KEY } }).then(function (r) {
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
