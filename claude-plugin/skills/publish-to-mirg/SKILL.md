---
name: publish-to-mirg
description: Publish the web game or web app in the current project to Mirg (mirg.ai), a free gallery with no ads, and get a link anyone can open on a phone or computer. Use when the user asks to publish, share or update their game or app on Mirg.
argument-hint: "[folder]"
---

# Publish to Mirg

Publishing puts the project's web files on a public link, where anyone can open them and read the code. Do it only when the user has asked for it.

## Steps

1. Find what to publish. It has to run in a browser: a folder with an `index.html`, or a project that builds one. If it needs a build, run the project's own build first, so the published version is the current one.

2. From the project's folder, run:

   ```
   node "${CLAUDE_SKILL_DIR}/scripts/publish.mjs"
   ```

   Useful options (all of them: `--help`):
   - `--title "Fox Run"`, `--description "One or two plain sentences."`, `--tags fox,arcade`. Take these from the project. Left out, Mirg uses the page's title and writes a description.
   - `--picture shot.jpg` for its picture in the gallery. If you can take a screenshot of it running, save it as a JPG outside the project and use that.
   - `--app` if it is a tool rather than a game.
   - `--unlisted` if the user wants only people with the link to find it.
   - `--remix` only if the user says others may copy it.
   - `--include notes.txt` to send a file or folder it left out.

   It prints every file it will send, and what it left out: documents, text files and archives that the code does not mention by name. For a page not called `index.html`, or one in the home, Desktop, Documents or Downloads folder, it sends only that page and the files it mentions. After publishing, compare the list with what the game loads: a file whose name the code puts together while running (`level${n}.txt`) needs `--include`. Tell the user if something private is in the list.

3. Read the exit code:
   - **2: waiting for the user.** The first time on a computer, it prints an address and a code. Give the user both, and ask them to open the address, sign in, check that the code matches, and press Allow. When they say they have, run the same command again. Only the user can approve this, so don't do it for them.
   - **1: something to fix.** It says what and how. It looks for common kinds of secret keys and stops if it finds one; it cannot know them all, so say so if you know of another one in the files. Don't work around a key it found: tell the user which file has it, move the key out of the code, and suggest they make a new one. If it says this looks like another game, ask the user whether it is a new game (`--new`) or replaces the one it names (`--update <link>`).
   - **0: published.** The last line is the link.

4. Give the user the link and pass on any notes it printed. If it says Mirg is still checking it, or that a person has to look at it first, say that rather than saying it is live.

Running it again updates the same link (kept in `.mirg/publish.json` in the project). `--new` makes a separate one. A game that was published on the website, not from a terminal, can only be updated at mirg.ai/publish.
