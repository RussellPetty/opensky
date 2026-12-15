# Security and privacy

Report a vulnerability privately to **privacy@viato.ai**. Include the version, your desktop setup, steps to reproduce with sample data and the likely impact. Keep keys, recordings and personal screenshots out of public issues.

## Before you let it act

Viato Desktop can click and type in apps with your desktop permissions. A model can misread a request, pick the wrong window or follow instructions planted on a page. The agent is told to treat everything on screen as untrusted and to confirm before sending, buying, deleting or publishing, but your operating system does not enforce that. Keep private windows closed and watch each action.

**Stop is in the bar and in the tray menu.** Moving the mouse, typing, or pressing Esc pauses the agent. Stop cancels pending work; it cannot undo a click or keystroke that already reached an app. On Omarchy, set up the [stop shortcut](docs/linux.md) first.

## What leaves your computer

Everything the app sends goes to Viato (`https://viato.ai`) over HTTPS, and nowhere else. The only other network request is the update check described below.

| When | What is sent |
| --- | --- |
| Built-in commands (`scroll down`, `open downloads`, `label …`, `screenshot`, `record 3`) | Nothing. They run on this computer. |
| A typed request | Your words, your custom instructions, the last few exchanges, the result of each action, and a screenshot of your primary screen taken for that step. |
| A spoken request | The audio of that request, to be transcribed. If the words are a built-in command it runs locally; otherwise the transcript is sent like a typed request. |
| While listening | The microphone is on, but audio is sent only when speech is detected, one request at a time. The screen is not streamed. |
| Opening Settings or the bar | Your account line (name, Super Agent name, token balance) is refreshed. |

Screenshots are scaled to at most 1440 pixels on the long side and sent as JPEG. Only the newest screenshot is included with each step.

## Sign-in

You sign in on viato.ai in your browser; the app never sees your password.

1. The app creates a random secret and sends only its SHA-256 hash to the Viato page it opens.
2. After you choose **Connect**, Viato sends your browser to an address on this computer (`127.0.0.1`) with a code that expires in three minutes. The code alone opens nothing.
3. The app exchanges the code plus its secret for a key for this one computer.

The key is stored encrypted with your system key store (Keychain, Windows Credential Manager, Secret Service or KWallet). The app refuses to sign in if no key store is available. Viato stores only a hash of the key. **Sign out** in the app, or on the Connect page on viato.ai, revokes it; an account keeps at most five computers signed in.

Only choose **Connect** if you just started sign-in from the app on that computer.

## Updates

**Check for Updates** asks GitHub for this project's public releases. The request contains no account details, commands or screenshots; GitHub receives your IP address. Daily checks are opt-in. The app asks before downloading and before restarting, and checks each download against the SHA-512 in the release metadata. Mac updates also require a valid signature.

## Dependencies

Run `npm ci` and `npm run audit:deps` from a clean checkout. CI runs the same checks on macOS, Windows and Linux: registry and SHA-512 integrity fields in the lockfile, the installed tree, `npm audit` including build tools, and registry signatures. A moderate or higher advisory fails the check. The app itself ships two runtime dependencies: `koffi` (native input on Mac and Windows) and `electron-updater`.
