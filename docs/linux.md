# Linux and Omarchy

The Linux x64 build works with **X11** and has experimental support for **Omarchy with Hyprland** (one active display). It can't control other Wayland desktops yet. Run it as your regular user. Don't grant root or raw input device access.

## 1. Install the desktop tools

**On X11**, install `xdotool`.

**On Omarchy**, check the [wlrctl AUR package](https://aur.archlinux.org/packages/wlrctl) before installing it. You may already have some of these.

```sh
sudo pacman -S --needed grim wtype xorg-xwayland
yay -S --needed wlrctl
```

For the tray icon, your desktop needs a status notifier host. To stay signed in, unlock Secret Service (GNOME Keyring) or KWallet: Viato Desktop keeps your sign-in there and won't sign in without it.

## 2. Install Viato Desktop

Download the AppImage or the tar.gz archive from [Releases](https://github.com/RussellPetty/opensky/releases).

### AppImage, with in-app updates

Keep the AppImage in a folder you can write to.

```sh
chmod +x Viato-Desktop-*-linux-x64.AppImage
./Viato-Desktop-*-linux-x64.AppImage
```

### tar.gz, with manual updates

```sh
mkdir -p ~/.local/opt ~/.local/bin
tar -xzf Viato-Desktop-*-linux-x64.tar.gz -C ~/.local/opt
ln -s ~/.local/opt/Viato-Desktop-*-linux-x64/viato-desktop ~/.local/bin/viato-desktop
viato-desktop
```

To build from source, run `npm ci && npm run dist:linux` in the repository.

## 3. Shortcuts on Omarchy

Hyprland can intercept Ctrl + Space and Esc. Run `omarchy menu keybindings --print` to check for conflicts, then copy the [shortcuts and window rules](../packaging/omarchy/viato.lua) into `~/.config/hypr/bindings.lua`.

| Shortcut | Terminal command | What it does |
| --- | --- | --- |
| Super + Alt + O | `viato-desktop` | Open Viato Desktop or bring the bar back. |
| Super + Alt + Esc | `viato-desktop --stop` | End the session and hide the bar. |

If `viato-desktop` is outside your `PATH`, use the absolute path in both bindings. Try the stop shortcut before asking the agent to control your desktop.

## 4. Check your setup

Close private windows and open a blank document, then try these in the bar.

| Type in the bar | What to check |
| --- | --- |
| `label Hello` | A temporary label appears on the desktop. |
| `screenshot` | Paste the captured image into an image editor. |
| `type Hello` | The text appears in the focused document. |
| `scroll down` | The window under the pointer scrolls. |

If a check fails, open **Settings → Permissions**. It names any missing tool.
