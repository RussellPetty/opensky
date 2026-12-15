# Contributing to Viato Desktop

If a click lands a few pixels off on your display, or the agent cuts you off mid-sentence, a [bug report](https://github.com/RussellPetty/opensky/issues/new?template=bug.yml) with a command we can try is the best place to start.

## Working on the app

Use Node.js 24.

```sh
npm ci
npm test          # unit tests
npm run smoke     # the real app against a stand-in Viato server (needs a display; use xvfb-run on a headless Linux box)
npm run check     # formatting and tests
```

You don't need a Viato account to develop. `npm run mock` starts a stand-in server that signs you in, answers requests from a script and keeps a fake token balance. Start the app with `VIATO_ORIGIN=http://127.0.0.1:8787 npm start`.

## Ground rules

- **One connection.** The app talks to Viato and nothing else. [A test](test/super-agent.test.js) fails if another model provider appears in the app.
- **Nothing acts without validation.** Every action from the agent goes through `validate` in [commands.js](app/commands.js) before it reaches the desktop. Add new actions there, with a test for the malformed case.
- **The person always wins.** Pointer movement, typing and Esc must interrupt work. Don't add an action that can't be interrupted.
- **Built-in commands stay exact.** Never fuzzy-match a phrase to an action; an unrecognized request goes to the agent.
- **Say what's sent.** If a change sends anything new off the computer, update [SECURITY.md](SECURITY.md) in the same change.

The Viato side (the approval page and the `/api/desktop/*` routes) lives in the Viato CRM repository. A change to the request or sign-in format needs both sides, and [the stand-in server](scripts/mock-viato.js) updated to match.

## Releases

Pushing a tag like `v1.0.1` runs the [release workflow](.github/workflows/release.yml), which builds the Mac, Windows and Linux installers and attaches them to a draft GitHub release. Publish the draft when you're happy with it; in-app updates read the latest published release.

Builds are unsigned until you add your own certificates as repository secrets:

| Platform | Secrets |
| --- | --- |
| macOS signing and notarization | `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` |
| Windows signing | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` |

Without certificates the Mac build is only sealed with an ad-hoc signature: the first time, macOS blocks it and people have to allow it under System Settings → Privacy & Security → Open Anyway, and they grant permissions again after each new version. Windows shows a SmartScreen warning. Also, neither Mac nor Windows will install an update from inside the app: it opens the release page instead. That is deliberate, because without a signature the system cannot check who published an update.
