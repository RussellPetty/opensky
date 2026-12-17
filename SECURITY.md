# Security and privacy

Report a vulnerability privately to **privacy@viato.ai**. Include the version, your desktop setup, steps to reproduce with sample data and the likely impact. Keep keys, recordings and personal screenshots out of public issues.

## Before you let it act

Viato Desktop can click and type in apps with your desktop permissions. A model can misread a request, pick the wrong window or follow instructions planted on a page. The agent is told to treat everything on screen as untrusted, to follow only you, and to ask before a step that cannot be undone and that you did not ask for. It is also told to do everything you did ask for without asking again: that includes typing passwords you gave it, agreeing to terms, sending and buying. Those are instructions to a model, not guarantees. The app adds its own checks:

- Every action is checked before it runs: only the listed kinds of action, positions inside the screenshot, known apps, single keyboard shortcuts.
- The agent acts without asking unless you turn on “Ask before it acts”. When the app recognizes a question in its reply, nothing in that reply is carried out. It knows the usual ways of asking, not all of them.
- With **Ask before it acts** on (Settings → Preferences), every set of clicks, keystrokes, app launches, screen recordings and clipboard changes the agent wants to make waits for your OK, with the full text it would type. Built-in commands you give yourself run right away, except a text of several lines, Enter pressed with another key, or spoken input to a Mac app that does not say which of its windows is in front. This setting belongs to the computer and stays on when someone else signs in.
- Clicks and typing go to the window the agent saw in its screenshot. If another window has come to the front, nothing is sent and the agent looks again. A few Mac apps do not say which of their windows is in front; for those only the app is checked. A window that comes up in the instant between the check and the click cannot be caught.
- Turning on Fast mode by voice asks you first, because it doubles what requests cost.

Keep private windows closed and watch each action. For anything that matters, turn **Ask before it acts** on.

**Stop is in the bar and in the tray menu.** Pressing Esc or using the bar pauses the agent at any time. Only a click on the face you drag the bar by can be missed, in the instant the bar is handing the keyboard back. Moving the mouse pauses it while it acts, not while it is only thinking. While it records the screen you can use the computer as usual. Typing pauses it on macOS and Windows; Linux does not report keys. While it works the bar is a small strip (hidden on Linux), and Esc is unavailable if another app has claimed it; the tray menu always has Stop. Stop cancels pending work; it cannot undo a click or keystroke that already reached an app, and on Linux a piece of text already handed to the system (up to 60 characters) finishes typing. On Omarchy, set up the [stop shortcut](docs/linux.md) first.

**Voice.** While listening is on, anything the microphone picks up that sounds like speech is treated as a request, including a voice on a call or a video. Speech that matches a built-in command runs it, unless more was heard before it ran: then all of it goes to the agent. Use voice where that is acceptable, and press Stop when it is not.

## What leaves your computer

Everything the app itself sends goes to Viato (`https://viato.ai`) over HTTPS. The only other request the app makes is the update check described below. An installed app cannot be pointed at another server; only a copy run from source can, and only at a server on the same computer. A sign-in is tied to the server that issued it and is never sent anywhere else.

Opening things in your browser is separate: `open browser` opens your browser's start page (Google on Windows and Linux), and help links open viato.ai or this project's pages. Your sign-in is never part of those.

| When                                                                                            | What is sent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A typed built-in command (`scroll down`, `open downloads`, `label …`, `screenshot`, `record 3`) | Nothing. It runs on this computer.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| A typed request                                                                                 | Your words, your custom instructions, what you asked earlier in this session and what came of it (kept until you sign out or quit, also through Stop; text the agent typed and keys that type a character are not kept (named keys and shortcuts such as Enter or Cmd+V are), but your own words and the agent’s answers are, so a password in a request or in an answer is sent again with later ones), the result of each action, and a screenshot of your primary screen taken for that step. |
| A spoken request or command                                                                     | The audio of what you said, when you pause, to be turned into text. If more is heard before anything was done, the audio so far is sent again with the new part and up to a second of what the microphone heard just before it. A built-in command said in one go runs on this computer, unless more speech is noticed before it ran; anything else is sent like a typed request, with a screenshot.                                                                                             |
| While listening                                                                                 | The microphone is open. Audio is sent only when speech is detected, one request at a time. The screen is not captured until a request needs it, and capture stops when the request ends.                                                                                                                                                                                                                                                                                                         |
| Opening Settings or the bar                                                                     | Your account line (name, Super Agent name, token balance) is refreshed.                                                                                                                                                                                                                                                                                                                                                                                                                          |

Screenshots are scaled to at most 1440 pixels on the long side and sent as JPEG. Only the newest screenshot is included with each step.

**Voice check.** Settings → About → Copy voice check puts a short text on your clipboard: how loud each tenth of a second of the last minute was while voice was on, as numbers, and what the app made of it (sound noticed, sent, read). It holds no sound and no words, is kept only in memory, and goes nowhere unless you paste it somewhere yourself.

## Sign-in

You sign in on viato.ai in your browser; the app never sees your password.

1. The app creates a random secret and sends only its SHA-256 hash to the Viato page it opens.
2. After you choose **Connect**, Viato sends your browser to an address on this computer (`127.0.0.1`) with a code that expires in three minutes. The code alone opens nothing.
3. The app exchanges the code plus its secret for a key for this one computer.

The key is kept in the app's preferences file, encrypted by the operating system for your user account (Keychain on Mac, DPAPI on Windows, Secret Service or KWallet on Linux). The app refuses to sign in if that is unavailable. This keeps the key from other users of the computer; it does not keep it from other software running under your account. Viato stores only a hash of the key.

**Sign out** in the app removes the key from this computer and tells Viato to revoke it. If Viato cannot be reached, the app says so, and you can sign the computer out from the Connect page on viato.ai. Signing out also clears your custom instructions and setup. An account keeps at most five computers signed in, and an approval code works once.

Only choose **Connect** if you just started sign-in from the app on that computer.

## Updates

**Check for Updates** asks GitHub for this project's public releases. The request contains no account details, commands or screenshots; GitHub receives your IP address. Daily checks are opt-in. The app asks before downloading and before restarting, and checks each download against the SHA-512 in the release metadata. Only a signed Mac or Windows build installs an update itself, so the system can check who published it; an unsigned build opens the release page instead. On Linux the AppImage and its checksum come from the same release, so the check cannot protect against a compromised release account.

## Dependencies

Run `npm ci` and `npm run audit:deps` from a clean checkout. CI runs the same checks on macOS, Windows and Linux: registry and SHA-512 integrity fields in the lockfile, the installed tree, `npm audit` including build tools, and registry signatures. A moderate or higher advisory fails the check. The app itself ships two runtime dependencies: `koffi` (native input on Mac and Windows) and `electron-updater`.
