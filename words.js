// Game titles and descriptions in each visitor's language (the translations migration). Mirg
// translates every listed game's title and description into a dozen languages; these pages show the
// one for this browser's language, with "Translated · Show original" to see what the maker wrote.
// The choice is kept for the next visit. The games themselves are not translated.
;(function () {
  var LANGS = { en: 'English', es: 'Spanish', pt: 'Portuguese', ru: 'Russian', fr: 'French', de: 'German', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', id: 'Indonesian', ja: 'Japanese', ko: 'Korean', zh: 'Chinese' }
  var KEY = 'mirg-original'

  // The first of the browser's languages that Mirg translates into (as the share-review's visitorLang).
  function pick(list) {
    for (var i = 0; i < list.length; i++) {
      var base = String(list[i] || '').toLowerCase().split(/[-_]/)[0]
      if (Object.prototype.hasOwnProperty.call(LANGS, base)) return base
    }
    return null
  }
  var lang = pick(navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language])

  function original() {
    try {
      return localStorage.getItem(KEY) === '1'
    } catch (e) {
      return false
    }
  }
  // Every title and description shown with a translation, so one switch changes them all.
  var shown = []
  function apply(el) {
    var w = el.mirgWords
    el.textContent = !original() && w.translated ? w.translated : w.original
    if (w.translated && !original()) el.setAttribute('lang', lang)
    else el.removeAttribute('lang')
  }
  function sayToggles() {
    var showing = !original()
    ;[].forEach.call(document.querySelectorAll('.words-toggle'), function (box) {
      box.querySelector('.words-state').textContent = showing ? 'Translated' : 'Original'
      box.querySelector('button').textContent = showing ? 'Show original' : 'Show in ' + LANGS[lang]
    })
  }

  window.mirgWords = {
    lang: lang,
    /** What to add to a public_games select for this visitor's language: ",tr:translations->ru", or nothing. */
    select: lang ? ',tr:translations->' + lang : '',
    /** A game's title and description as this visitor sees them (from its `tr`, if it was asked for). */
    of: function (game) {
      var tr = !original() && game && game.tr && typeof game.tr === 'object' ? game.tr : {}
      return {
        title: (typeof tr.title === 'string' && tr.title) || (game && game.title) || '',
        description: (typeof tr.description === 'string' && tr.description) || (game && game.description) || ''
      }
    },
    /** Whether a game has a translation for this visitor. */
    has: function (game) {
      var tr = game && game.tr
      return Boolean(tr && typeof tr === 'object' && (tr.title || tr.description))
    },
    /** Shows `text` in `el`, or its translation (from `tr`) while translations are on. */
    put: function (el, text, translated) {
      el.mirgWords = { original: String(text || ''), translated: typeof translated === 'string' ? translated.trim() : '' }
      if (el.mirgWords.translated) shown.push(el)
      apply(el)
      return el
    },
    original: original,
    /** "Translated · Show original": one switch for every translation on the page. */
    toggle: function () {
      var box = document.createElement('span')
      box.className = 'words-toggle'
      var state = document.createElement('span')
      state.className = 'words-state'
      var b = document.createElement('button')
      b.type = 'button'
      b.addEventListener('click', function () {
        try {
          if (original()) localStorage.removeItem(KEY)
          else localStorage.setItem(KEY, '1')
        } catch (e) {}
        shown.forEach(apply)
        sayToggles()
        document.dispatchEvent(new CustomEvent('mirg-words'))
      })
      box.appendChild(state)
      box.appendChild(document.createTextNode(' · '))
      box.appendChild(b)
      setTimeout(sayToggles)
      state.textContent = original() ? 'Original' : 'Translated'
      b.textContent = original() ? 'Show in ' + LANGS[lang] : 'Show original'
      return box
    }
  }
})()
