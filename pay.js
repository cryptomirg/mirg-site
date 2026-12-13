// mirg.ai/pay?t=<token>: the page a parent opens from the "ask a parent to pay" email. No sign-in:
// the token in the link is the key. It shows who is asking and for what, and "Pay with Stripe" opens
// a Stripe Checkout for the asker's account. ?done=1 is the way back from Stripe; ?stop=1 is the
// email's "Don't send me these", which needs a button press, so a mail program checking links cannot
// stop them by itself.
;(function () {
  var API = 'https://dlnmbeqdtpyjkprkxfvt.supabase.co/functions/v1/api'
  var params = new URLSearchParams(location.search)
  var token = (params.get('t') || '').toLowerCase()
  var $ = function (id) {
    return document.getElementById(id)
  }

  function show(state) {
    ;['loading', 'ask', 'done', 'paid', 'expired', 'stop', 'stopped', 'missing'].forEach(function (s) {
      $('state-' + s).hidden = s !== state
    })
    $('faq').hidden = !(state === 'ask' || state === 'done')
  }

  function setName(name) {
    document.querySelectorAll('[data-name]').forEach(function (el) {
      el.textContent = name
    })
    document.title = name + ' is asking you to pay for Mirg · Mirg'
  }

  function li(text) {
    var el = document.createElement('li')
    el.textContent = text
    return el
  }

  function priceHtml(el, r) {
    el.textContent = ''
    var m = /^(\$\d+) for the first month, then (\$\d+) a month$/.exec(r.price || '')
    var big = r.price
    var small = ''
    if (r.what === 'pro' && r.price === '$20 a month') (big = '$20'), (small = ' / month')
    else if (m) (big = m[1]), (small = ' first month, then ' + m[2] + ' / month')
    else if (r.what === 'credits') small = ' once'
    el.appendChild(document.createTextNode(big))
    if (small) {
      var s = document.createElement('small')
      s.textContent = small
      el.appendChild(s)
    }
  }

  function fill(r) {
    setName(r.name)
    var pro = r.what === 'pro'
    $('ask-title').textContent = pro ? 'Mirg Pro' : r.tokens + ' Mirg tokens'
    $('ask-kind').textContent = pro ? 'Monthly' : 'One time'
    priceHtml($('ask-price'), r)
    var list = $('ask-list')
    list.textContent = ''
    var items = pro
      ? [r.tokens + ' Mirg tokens every month for building', 'No waiting for more building time', 'Claude Opus, the best AI model for making games', 'Cancel any time']
      : [r.tokens + ' Mirg tokens to build with', 'A one-time payment, not a subscription', 'The tokens never expire']
    items.forEach(function (t) {
      list.appendChild(li(t))
    })
    if (r.note) {
      $('note').textContent = '“' + r.note + '”'
      $('note').hidden = $('note-label').hidden = false
    }
    var games = $('games')
    games.textContent = ''
    ;(r.games || []).forEach(function (g) {
      if (!/^https:\/\/mirg\.ai\/play\?g=[a-z0-9-]+$/.test(g.url)) return
      var item = document.createElement('li')
      var a = document.createElement('a')
      a.href = g.url
      a.target = '_blank'
      a.rel = 'noopener'
      a.textContent = g.title
      item.appendChild(a)
      games.appendChild(item)
    })
    games.hidden = $('games-label').hidden = !games.children.length
    $('done-pro').hidden = !pro
  }

  if (!/^[0-9a-f]{48}$/.test(token)) return show('missing')

  if (params.get('stop') === '1') {
    show('stop')
    $('stop-button').addEventListener('click', function () {
      var b = $('stop-button')
      b.disabled = true
      $('stop-error').textContent = ''
      fetch(API + '/parent/stop?t=' + token, { method: 'POST' })
        .then(function (r) {
          if (r.status === 404) return show('missing')
          if (!r.ok) throw new Error('status ' + r.status)
          show('stopped')
        })
        .catch(function () {
          b.disabled = false
          $('stop-error').textContent = 'That did not go through. Check your connection and try again.'
        })
    })
    return
  }

  fetch(API + '/parent/request?t=' + token)
    .then(function (r) {
      if (r.status === 404) return null
      if (!r.ok) throw new Error('status ' + r.status)
      return r.json()
    })
    .then(function (r) {
      if (!r) return show('missing')
      fill(r)
      // Back from Stripe: thank them, even if the payment is still being confirmed.
      if (params.get('done') === '1') return show('done')
      if (r.paid) return show('paid')
      if (r.expired) return show('expired')
      show('ask')
    })
    .catch(function () {
      show('missing')
      $('state-missing').querySelector('h1').textContent = 'This page did not load'
      $('state-missing').querySelector('.lead').innerHTML = 'Check your connection and reload the page. Still stuck? Write to <a href="mailto:support@mirg.ai">support@mirg.ai</a>.'
    })

  $('pay-button').addEventListener('click', function () {
    var b = $('pay-button')
    b.disabled = true
    b.textContent = 'Opening Stripe…'
    $('pay-error').textContent = ''
    fetch(API + '/parent/checkout?t=' + token, { method: 'POST' })
      .then(function (r) {
        return r.json().then(function (body) {
          if (r.ok && body.url) return (location.href = body.url)
          if (r.status === 409) return show('paid')
          if (r.status === 410) return show('expired')
          throw new Error((body && body.error && body.error.message) || 'That did not go through. Try again.')
        })
      })
      .catch(function (err) {
        b.disabled = false
        b.textContent = 'Pay with Stripe'
        $('pay-error').textContent = err && err.message && !/fetch|network|JSON/i.test(err.message) ? err.message : 'That did not go through. Check your connection and try again.'
      })
  })
})()
