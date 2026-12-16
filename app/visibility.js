// Only restore a window we parked ourselves. User-initiated hides take priority.
class Visibility {
  // `shrink` is given when the window is left out of pictures of the screen.
  // Then it stays while the agent works, made small, and only steps aside for
  // a click that lands underneath it.
  constructor(win, shrink) {
    this.win = win;
    this.shrink = shrink;
  }
  park(point) {
    if (this.shrink && !point) {
      if (this.win.isFocused()) return false;
      if (this.parked) {
        this.parked = false;
        if (!this.win.isVisible()) this.win.showInactive();
      }
      if (!this.win.isVisible() || this.small) return false;
      this.small = true;
      this.shrink(true);
      return true;
    }
    if (!this.win.isVisible() || this.win.isFocused()) return false;
    if (point) {
      const b = this.win.getBounds();
      if (
        point.x < b.x ||
        point.y < b.y ||
        point.x >= b.x + b.width ||
        point.y >= b.y + b.height
      )
        return false;
    }
    this.parked = true;
    this.win.hide();
    return true;
  }
  // Back in sight after stepping aside for a click.
  back() {
    if (!this.shrink || !this.parked) return;
    this.parked = false;
    if (!this.win.isDestroyed() && !this.win.isVisible())
      this.win.showInactive();
  }
  restore() {
    if (this.small) {
      this.small = false;
      if (!this.win.isDestroyed()) this.shrink(false);
    }
    if (!this.parked) return;
    this.parked = false;
    if (!this.win.isDestroyed() && !this.win.isVisible())
      this.win.showInactive();
  }
}
module.exports = { Visibility };
