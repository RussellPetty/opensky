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

- Press <kbd>Esc</kbd> or click the bar (anywhere but the face you drag it by) at any time and the agent pauses. Moving the mouse also pauses it while it is clicking and typing, but not while it is only thinking. Typing yourself pauses it on macOS and Windows; Linux does not tell apps about keys, so use <kbd>Esc</kbd> there.
- If you switch to another window while it is thinking, it looks again before it clicks or types anything. A few Mac apps do not say which of their windows is in front; there it can only tell the apps apart. Press <kbd>Esc</kbd> twice to hide the bar. If another app has claimed <kbd>Esc</kbd>, use **Stop** in the tray menu.
- **Stop** is in the bar and in the tray menu. While the agent works the bar shrinks to a small strip that says what it is doing; click it to pause and get the whole bar back, with Stop. On Mac and Windows it is left out of the pictures the agent takes of your screen, and of your own screen recordings and screen sharing. On Linux it hides instead, and the tray is always there.
- Turn on **Settings → Preferences → Ask before it acts** to see each set of clicks, keystrokes, recordings and clipboard changes the agent wants to make and approve it first. Most built-in commands you give yourself still run right away. On Windows and Linux X11, if a different window has come to the front, the agent looks again instead of acting on it.
- With that setting off, the agent simply does the work. It is told to do what you asked without asking again, including signing in with details you gave it and sending or buying when that is what you asked for, and to ask only before something that cannot be undone and that you did not ask for. When the app sees that it is asking something, nothing happens until you answer. That is not a guarantee: for anything that matters, turn the setting on.
- A model can still misread a screen or be misled by what is on it, so watch what it does and keep private windows closed. [More in SECURITY.md](SECURITY.md).

## It remembers what you are doing

Within a session the agent keeps a record of what you asked and what it did, so you can stop it and say “keep going”, or “no, the other one”. Stop, Esc and pauses do not clear it. Signing out or quitting the app does. The record holds your own words, the agent’s answers and a short list of what was done (never the text it typed or a key that types a character; named keys and shortcuts such as Enter or Cmd+V are), stays in memory on your computer, and is sent to Viato with each later request, like the rest of the conversation. So a password you put into a request is sent again with the requests after it: sign out or quit to clear it.

## Built-in commands

Typed, these run instantly on your computer, use no tokens and send nothing to Viato. Spoken, the audio is first sent to Viato to be turned into text, and a command said in one go then runs on your computer without involving the agent. If more is heard before it runs, it goes to the agent instead.

| Command                                               | What happens                              |
| ----------------------------------------------------- | ----------------------------------------- |
| `open calculator` · `open downloads` · `open browser` | Opens an app or folder.                   |
| `scroll down` · `scroll up 400` · `a little more`     | Scrolls under the pointer.                |
| `next tab` · `zoom in` · `bold the selection`         | Sends the matching shortcut.              |
| `type Hello`                                          | Types `Hello` into the active app.        |
| `press primary+a`                                     | Sends Command+A on Mac, Ctrl+A elsewhere. |
| `label Look here`                                     | Shows a temporary label on screen.        |
| `screenshot`                                          | Copies the screen to the clipboard.       |
| `record 3`                                            | Saves a short silent video.               |
| `go faster` · `normal speed`                          | Turns Fast mode on or off.                |

`a little more` only repeats a scroll made in the last 15 seconds. At any other time it is sent to the agent like any other request.

Short commands work in many languages. Pick yours in **Settings → Preferences → Language**, or leave it on Automatic.

## What it costs

The app is free. A request uses your Super Agent's tokens at the same per-token rates as its messages, and a typical step (one screenshot in, one action out) costs a small fraction of a token. Small amounts add up in the background and appear on your Viato usage as one “Super Agent desktop use” line at a time. Your balance is shown in the bar and under **Settings → Account**, with a link to add more.

**Fast mode** answers about twice as fast and uses tokens at twice the rate, the same as Fast mode for your Super Agent in Viato. Type or say “go faster” to turn it on and “normal speed” to turn it off, or use **Settings → Preferences**. When you turn it on out loud the app asks you to confirm first, because it changes what requests cost.

## Settings

<p align="center"><img src="docs/settings.png" width="720" alt="Settings showing the connected Super Agent and token balance"></p>

- **Account**: your Super Agent, token balance, sign out. You can also sign a computer out from the Connect page on viato.ai.
- **Permissions**: check or fix access, and choose whether to start listening when the app opens.
- **Preferences**: language, custom instructions, Fast mode, asking before it acts, how far the pointer moves before the agent pauses, slower mouse movement.
- **About**: version and updates. The app asks before downloading an update and again before restarting. A build that is not signed opens the release page instead of installing an update itself.

Signing out clears your custom instructions and setup from this computer, so the next person to sign in starts fresh.

## Platform notes

| Desktop               | Notes                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| macOS (Apple Silicon) | Allow **Accessibility** and **Screen Recording** when asked, then reopen the app.                       |
| Windows (x64)         | Works with standard apps. Windows protects elevated windows, so the agent can't control those.          |
| Linux (x64)           | X11 with `xdotool`, or Omarchy with Hyprland (experimental, one display). [Linux setup](docs/linux.md). |

Your sign-in is kept in the app's preferences file, encrypted by your operating system for your user account (Keychain on Mac, DPAPI on Windows, Secret Service or KWallet on Linux). On Linux that key store must be unlocked. This protects the key from other users of the computer, not from other software running as you.

## Build from source

Use Node.js 24. On Linux, install the [desktop tools](docs/linux.md) first.

```sh
git clone https://github.com/RussellPetty/opensky.git viato-desktop
cd viato-desktop
npm ci
npm start
```

| Command         | Purpose                                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm start`     | Run the app.                                                                                                                                   |
| `npm test`      | Unit tests.                                                                                                                                    |
| `npm run smoke` | Launch the real app against a stand-in Viato server and walk through setup, a request and sign-out.                                            |
| `npm run mock`  | Run the stand-in server on its own. Start the app with `VIATO_ORIGIN=http://127.0.0.1:8787` to use it. No real account or tokens are involved. |
| `npm run check` | Formatting and tests.                                                                                                                          |
| `npm run dist`  | Build installers for the current platform.                                                                                                     |

Installers for all three platforms are built by the [release workflow](.github/workflows/release.yml) when a version tag is pushed. Signing and notarization need your own Apple and Windows certificates; see [CONTRIBUTING.md](CONTRIBUTING.md#releases).

## How it works

The app captures the screen only while a request needs it, sends a screenshot with your words to Viato, and receives either an answer or a short list of actions (click, type, scroll, press a shortcut, highlight). It checks each action, carries it out, and sends the new screen back, for at most 20 rounds per request. While listening is on, the microphone is open and each thing you say is sent to Viato when you pause, to be turned into text. A spoken request can be up to 30 seconds long. If more is heard before anything was done, it is sent again with the new part.

The Viato side lives in the Viato CRM: `/desktop/connect` (the approval page) and `/api/desktop/*` (sign-in exchange, account, one request step, transcription).

## Credits

Viato Desktop is built on [Opensky](https://github.com/saadkamal/opensky) by Saad Kamal and contributors, used under the [MIT License](LICENSE). The interface uses the [Outfit](https://fonts.google.com/specimen/Outfit) typeface (SIL Open Font License).
