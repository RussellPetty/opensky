// The renderer sends 20 ms mono PCM16 blocks at the provider’s native rate.
function wave(data, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write("RIFF");
  h.writeUInt32LE(data.length + 36, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return "data:audio/wav;base64," + Buffer.concat([h, data]).toString("base64");
}
function level(data) {
  let power = 0;
  for (let i = 0; i < data.length; i += 2) power += data.readInt16LE(i) ** 2;
  return Math.sqrt(power / (data.length / 2));
}
// What counts as sound to act on.
//
// A fan or a hum is steady: only what stands out from the quietest moment of
// the last seconds counts (`floor`).
//
// A room has sounds of its own, and a microphone turns itself up when nobody is
// speaking. What is heard while nobody speaks is kept as the background, and
// speech has to stand out from the loudest of it (`around`). Only sound that
// stays much the same is taken for background: a voice rises and falls within
// half a second, and is never learned as the room, heard or not.
//
// Next to the voice itself, what remains when it stops is quiet, whatever its
// level, and so is sound that has stopped rising and falling: both end what
// was said (see `push`). The quiet end of that pause is the room, at once.
const isLoud = (data, floor = 0, around = 0) =>
  level(data) > Math.max(380, floor * 1.6, around * 1.3);
// The loudest the background gets, but for the odd moment.
function loudest(levels) {
  if (levels.length < 5) return 0;
  const sorted = [...levels].sort((a, b) => b - a);
  return sorted[Math.floor(sorted.length / 10)];
}
// Rising and falling the way a voice does: the loud moments of the last half
// second are several times its quiet ones.
function voiced(levels) {
  const sorted = levels.slice(-25).sort((a, b) => a - b);
  if (sorted.length < 5) return false;
  const high = sorted[Math.floor(sorted.length * 0.9)];
  const low = sorted[Math.floor(sorted.length * 0.1)];
  return high > 380 && high > 3 * Math.max(low, 20);
}
// Blocks are 20 ms. This much quiet ends what was said.
const PAUSE = 15;
// The last moments before speech is noticed, so its first sound is not lost.
const LEAD = 40;
// After a request that is still kept: what follows it, softly or not.
const LATELY = 250;
// The longest request: 30 seconds, and the quiet around it.
const LONGEST = 1500 + LEAD + PAUSE;
// Speaking always cancels what is under way, at once. But until the request has
// led to anything, it is not lost: what comes next is added to it, and all of
// it is read again as one. So a breath in the middle of a sentence, a cough or
// a correction never leaves half a request behind.
class Speech {
  constructor(start, submit, prepare, rate = 24000) {
    this.rate = rate;
    this.prepare = prepare;
    this.start = start;
    this.submit = submit;
    // How loud the last five seconds were, block by block.
    this.levels = [];
    // How loud it has been lately while nobody was speaking: a second and a half.
    this.room = [];
    // Blocks to listen to the room before anything is taken for speech.
    this.warm = 0;
    // Blocks since anything was last said.
    this.silence = Infinity;
    this.reset();
  }
  // The request is about to do something, or is over. Nothing is added to it.
  settle() {
    this.said = null;
    // What was kept for it goes too, but for the last moments.
    if (!this.active) this.parts = this.parts.slice(-LEAD);
  }
  reset() {
    this.said = null;
    this.parts = [];
    this.loud = 0;
    this.quiet = 0;
    this.active = false;
    this.resumed = false;
    this.full = false;
    // The loudest moments of what is being said.
    this.top = [];
  }
  // Called off. In the middle of a sentence the rest of it is not a new request,
  // so it is ignored until there has been a second of quiet.
  drop() {
    if (this.full) return;
    // This very sound is what calls the rest off.
    if (this.starting) return this.reset();
    // Right after the last words more may follow, as in "Do not … press Enter".
    const since = this.active ? 0 : this.silence;
    this.reset();
    this.full = since < 50;
    this.quiet = this.full ? since : 0;
  }
  refuse() {
    this.reset();
    this.full = true;
    this.tooLong?.();
  }
  push(bytes) {
    const data = Buffer.from(bytes);
    if (data.length !== this.rate / 25) return;
    this.levels.push(level(data));
    if (this.levels.length > 250) this.levels.shift();
    const floor = this.levels.length < 50 ? 0 : Math.min(...this.levels);
    const now = this.levels.at(-1);
    // Stands out from the room. While someone is speaking the room is not
    // listened to, so it is still what it was before they began.
    let loud = isLoud(data, floor, loudest(this.room.map(([level]) => level)));
    const like = voiced(this.levels);
    this.count = (this.count || 0) + 1;
    if (this.active) {
      // Next to the voice, what is left when it stops is quiet. The voice is
      // taken from its loudest moments, not from one click.
      this.top.push(now);
      this.top.sort((a, b) => b - a).splice(5);
      if (this.top.length === 5 && now < this.top[4] * 0.35) loud = false;
      // And so is sound that has stopped rising and falling: that is a room.
      if (!like) loud = false;
    } else if ((this.warm > 0 || !loud) && (!like || now <= 380)) {
      // Never what stands out from it: that may be the first sound of a word.
      this.room.push([now, this.count]);
    }
    // What the room was three seconds ago, it may not be now.
    while (this.room.length && this.room[0][1] < this.count - 150)
      this.room.shift();
    // The room first: in a noisy one, the noise is not the first request.
    if (this.warm > 0) {
      this.warm--;
      return;
    }
    this.silence = loud && this.active ? 0 : this.silence + 1;
    // What is left of a sentence that was called off or was too long.
    if (this.full) {
      this.quiet = loud ? 0 : this.quiet + 1;
      // A soft first word may already be under way when the second is over.
      this.parts = [...this.parts, data].slice(-LEAD);
      // Only a second of quiet ends it: anything shorter can be a breath in
      // the middle of the sentence that was called off.
      if (this.quiet < 50) return;
      const lead = this.parts;
      this.reset();
      this.parts = lead;
      return;
    }
    this.parts.push(data);
    if (!this.active) {
      // After a request that is still kept, a little more: a soft "no" may not
      // be loud enough to be noticed, but it belongs to what follows.
      if (this.parts.length > (this.said ? LATELY : LEAD)) this.parts.shift();
      this.loud = loud ? this.loud + 1 : 0;
      if (this.loud >= 4) {
        // The sound that was noticed is part of the voice it is measured by.
        const first = this.levels.slice(-4);
        const prefix = this.parts;
        const said = this.said;
        // The request itself goes on: only what it led to so far is called off.
        this.said = null;
        this.silence = 0;
        this.starting = true;
        this.start();
        this.starting = false;
        if (said && said.length + prefix.length > 1500) return this.refuse();
        this.parts = said ? [...said, ...prefix] : prefix;
        this.resumed = !!said;
        this.active = true;
        this.top = first.sort((a, b) => b - a);
        // Typing calls off what is kept, just as it does while it is read.
        if (said) this.watch?.();
      }
    } else {
      this.quiet = loud ? 0 : this.quiet + 1;
      // Hide the bar while waiting for the end of speech. The screenshot itself
      // is still acquired at submission so a resumed sentence gets a fresh view.
      if (this.quiet === PAUSE - 7) this.prepare?.();
      const full = this.parts.length >= LONGEST;
      // It must be heard to its end: the last words may change all of it.
      if (full && this.quiet < PAUSE) return this.refuse();
      if (this.quiet >= PAUSE || full) {
        const { parts, resumed } = this;
        this.reset();
        // The quiet end of the pause that ended it is what the room sounds like
        // now. The rest of it may be a word trailing off.
        this.room = this.levels
          .slice(-PAUSE)
          .sort((a, b) => a - b)
          .slice(0, 7)
          .map((level) => [level, this.count]);
        this.said = parts;
        this.submit(wave(Buffer.concat(parts), this.rate), resumed);
      }
    }
  }
}
module.exports = { Speech, wave, isLoud };
