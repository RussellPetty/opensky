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
function isLoud(data) {
  let power = 0;
  for (let i = 0; i < data.length; i += 2) power += data.readInt16LE(i) ** 2;
  return power > (data.length / 2) * 380 ** 2;
}
// Blocks are 20 ms. A breath between words is shorter than this; someone who has
// finished speaking is quiet for longer.
const PAUSE = 40;
// The longest request, with everything added to it: 30 seconds.
const LONGEST = 1500;
// The last moments before speech is noticed, so its first sound is not lost.
const LEAD = 14;
class Speech {
  constructor(start, submit, prepare, rate = 24000) {
    this.rate = rate;
    this.prepare = prepare;
    this.start = start;
    this.submit = submit;
    this.reset();
  }
  // Speech is sent to be transcribed once, when the person has finished.
  // Nothing is uploaded early during a pause in the middle of a sentence.
  useTranscription(recognize) {
    this.recognize = recognize;
  }
  // The words of a request. While they are being read nothing has happened yet,
  // so a sound made meanwhile cancels nothing: it is read too and added. Noise
  // has no words and adds nothing.
  async transcript(audio, signal) {
    const reading = this.reading;
    const words = [];
    for (let next = audio; next; next = await this.more(reading, signal)) {
      const text = await this.recognize(next, signal);
      signal.throwIfAborted();
      if (text) words.push(text);
    }
    signal.throwIfAborted();
    if (this.reading === reading) this.reading = null;
    return words.join(" ");
  }
  // What was said since, once the person has finished saying it.
  async more(reading, signal) {
    if (!reading || reading !== this.reading) return;
    if (!reading.queue.length && this.active)
      await new Promise((resolve) => {
        reading.wake = resolve;
        signal.addEventListener("abort", resolve, { once: true });
      });
    signal.throwIfAborted();
    return reading.queue.shift();
  }
  reset() {
    this.reading = null;
    this.clear();
  }
  clear() {
    this.parts = [];
    this.sounds = [];
    this.quiet = 0;
    this.active = false;
  }
  // Cancelling a request that is under way takes a spoken word. A click, a key
  // or a knock on the desk is too short.
  noticed() {
    if (this.working?.() && !this.reading)
      return this.sounds.filter(Boolean).length >= 10;
    return this.sounds.length >= 4 && this.sounds.slice(-4).every(Boolean);
  }
  push(bytes) {
    const data = Buffer.from(bytes);
    if (data.length !== this.rate / 25) return;
    const loud = isLoud(data);
    this.parts.push(data);
    const before = this.reading?.blocks ?? 0;
    if (!this.active) {
      this.sounds.push(loud);
      if (this.parts.length > LEAD) this.parts.shift();
      if (this.sounds.length > LEAD) this.sounds.shift();
      if (before + LEAD >= LONGEST || !this.noticed()) return;
      const lead = this.parts;
      if (!this.reading) this.start();
      this.parts = lead;
      this.quiet = 0;
      this.active = true;
      return;
    }
    this.quiet = loud ? 0 : this.quiet + 1;
    // Hide the bar while waiting for the end of speech. The screenshot itself
    // is still acquired at submission so a resumed sentence gets a fresh view.
    if (this.quiet === PAUSE - 7) this.prepare?.();
    if (this.quiet < PAUSE && before + this.parts.length < LONGEST) return;
    const blocks = this.parts.length;
    const audio = wave(Buffer.concat(this.parts), this.rate);
    this.clear();
    if (this.reading) {
      this.reading.blocks += blocks;
      this.reading.queue.push(audio);
      this.reading.wake?.();
    } else {
      this.reading = { blocks, queue: [], wake: null };
      this.submit(audio);
    }
  }
}
module.exports = { Speech, wave, isLoud };
