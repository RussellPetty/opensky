# Viato Desktop

**Your Viato Super Agent, on your desktop.** Press <kbd>Ctrl</kbd> + <kbd>Space</kbd> in any app, ask out loud or type, and your Super Agent looks at the screen and clicks and types for you. It runs on macOS, Windows and Linux.

<p align="center"><img src="docs/welcome.png" width="720" alt="Viato Desktop welcome screen with the Sign in with Viato button"></p>

Viato Desktop works with one thing only: your own Super Agent. There are no API keys to paste and no other models to choose. You sign in with your Viato account, and requests use your Super Agent's tokens at the same rate as its messages.

## Get started

1. **Install** the build for your computer from [Releases](https://github.com/RussellPetty/opensky/releases), or [build it from source](#build-from-source).
2. **Sign in.** Choose **Sign in with Viato**. Your browser opens viato.ai, where you choose **Connect**. Your password never touches the app.
3. **Allow access.** The app walks you through the permissions it needs: controlling the desktop, seeing the screen and, for voice, the microphone.
4. **Ask.** Press <kbd>Ctrl</kbd> + <kbd>Space</kbd> and try “Open my downloads” or “Point to the mute button”.

You need a Viato account with a Super Agent. If you don't have one yet, the app sends you to Viato to create it.

<p align="center"><img src="docs/bar.png" width="460" alt="The command bar showing an answer from the Super Agent"></p>

## Staying in control

- Move the mouse, type, or press <kbd>Esc</kbd> and the agent pauses at once. Press <kbd>Esc</kbd> twice to hide the bar.
- **Stop** is always in the bar and in the tray menu.
- The agent is told to describe and confirm before it sends, buys, deletes or publishes anything. Your operating system does not enforce that, so watch what it does and keep private windows closed. [More in SECURITY.md](SECURITY.md).

## Commands that never leave your computer

These run instantly, use no tokens and send nothing to Viato:

| Type or say | What happens |
| --- | --- |
| `open calculator` · `open downloads` · `open browser` | Opens an app or folder. |
| `scroll down` · `scroll up 400` · `a little more` | Scrolls under the pointer. |
| `next tab` · `zoom in` · `bold the selection` | Sends the matching shortcut. |
| `type Hello` | Types `Hello` into the active app. |
| `press primary+a` | Sends Command+A on Mac, Ctrl+A elsewhere. |
| `label Look here` | Shows a temporary label on screen. |
| `screenshot` | Copies the screen to the clipboard. |
| `record 3` | Saves a short silent video. |

Short commands work in many languages. Pick yours in **Settings → Preferences → Language**, or leave it on Automatic.

## What it costs

The app is free. A request uses your Super Agent's tokens at the same per-token rates as its messages, and a typical step (one screenshot in, one action out) costs a small fraction of a token. Your balance is shown in the bar and under **Settings → Account**, with a link to add more.

## Settings

<p align="center"><img src="docs/settings.png" width="720" alt="Settings showing the connected Super Agent and token balance"></p>

- **Account**: your Super Agent, token balance, sign out. You can also sign a computer out from the Connect page on viato.ai.
- **Permissions**: check or fix access, and choose whether to start listening when the app opens.
- **Preferences**: language, custom instructions, how far the pointer moves before the agent pauses, slower mouse movement.
- **About**: version and updates. The app asks before downloading an update and again before restarting.

## Platform notes

| Desktop | Notes |
| --- | --- |
| macOS (Apple Silicon) | Allow **Accessibility** and **Screen Recording** when asked, then reopen the app. |
| Windows (x64) | Works with standard apps. Windows protects elevated windows, so the agent can't control those. |
| Linux (x64) | X11 with `xdotool`, or Omarchy with Hyprland (experimental, one display). [Linux setup](docs/linux.md). |

Sign-in is kept in your system key store (Keychain, Windows Credential Manager, or Secret Service/KWallet on Linux), so on Linux the key store must be unlocked.

## Build from source

Use Node.js 24. On Linux, install the [desktop tools](docs/linux.md) first.

```sh
git clone https://github.com/RussellPetty/opensky.git viato-desktop
cd viato-desktop
npm ci
npm start
```

| Command | Purpose |
| --- | --- |
| `npm start` | Run the app. |
| `npm test` | Unit tests. |
| `npm run smoke` | Launch the real app against a stand-in Viato server and walk through setup, a request and sign-out. |
| `npm run mock` | Run the stand-in server on its own. Start the app with `VIATO_ORIGIN=http://127.0.0.1:8787` to use it. No real account or tokens are involved. |
| `npm run check` | Formatting and tests. |
| `npm run dist` | Build installers for the current platform. |

Installers for all three platforms are built by the [release workflow](.github/workflows/release.yml) when a version tag is pushed. Signing and notarization need your own Apple and Windows certificates; see [CONTRIBUTING.md](CONTRIBUTING.md#releases).

## How it works

The app captures a screenshot only when a request needs one, sends it with your words to Viato, and receives either an answer or a short list of actions (click, type, scroll, press a shortcut, highlight). It checks each action, carries it out, and sends the new screen back, for at most 20 steps per request. Voice is recorded only while listening is on and is transcribed by Viato.

The Viato side lives in the Viato CRM: `/desktop/connect` (the approval page) and `/api/desktop/*` (sign-in exchange, account, one request step, transcription).

## Credits

Viato Desktop is built on [Opensky](https://github.com/saadkamal/opensky) by Saad Kamal and contributors, used under the [MIT License](LICENSE). The interface uses the [Outfit](https://fonts.google.com/specimen/Outfit) typeface (SIL Open Font License).
