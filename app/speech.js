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
// What a command is about is what was in front when its last word ended, not
// what is there once the pause is over.
const ENDED = 15;
// The longest request, with everything added to it: 30 seconds.
const LONGEST = 1500;
// The last moments before speech is noticed, so its first sound is not lost.
const LEAD = 14;
// Without a block for this long the microphone has stopped.
const SILENT = 3000;
// Said on its own after a request, this takes the request back.
const takenBack =
  /^(?=.*\b(?:no|not|wait|stop|cancel|never|don['’]?t)\b)(?:(?:no|not|wait|stop|cancel|never ?mind|don['’]?t|do|that|it|please)\b[\s,.!]*)+$/i;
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
  // has no words and adds nothing. `single` is set when all the words were said
  // in one go, and `target` is what was in front when they were.
  async transcript(audio, signal) {
    const reading = this.reading;
    const said = [];
    let next = { audio, target: reading?.target };
    while (next) {
      const text = await this.recognize(next.audio, signal);
      signal.throwIfAborted();
      if (text) said.push({ text, target: next.target });
      next = await this.more(reading, signal);
    }
    signal.throwIfAborted();
    if (this.reading === reading) this.reading = null;
    if (said.length > 1 && takenBack.test(said.at(-1).text))
      return { text: "", single: false };
    return {
      text: said.map((piece) => piece.text).join(" "),
      single: said.length === 1,
      target: await said[0]?.target,
    };
  }
  // What was said since, once the person has finished saying it. A sound that
  // is only just starting may be a word, so that is waited for as well.
  async more(reading, signal) {
    if (!reading || reading !== this.reading) return;
    while (
      !reading.queue.length &&
      (this.active || this.sounds.slice(-4).some(Boolean))
    ) {
      if (Date.now() - this.last > SILENT)
        throw Error("The microphone stopped. Try again.");
      await new Promise((resolve) => setTimeout(resolve, 20));
      signal.throwIfAborted();
    }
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
    this.target = null;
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
    this.last = Date.now();
    this.parts.push(data);
    if (!this.active) {
      this.sounds.push(loud);
      if (this.parts.length > LEAD) this.parts.shift();
      if (this.sounds.length > LEAD) this.sounds.shift();
      if (!this.noticed()) return;
      const lead = this.parts;
      // With no room left to add to it, speaking starts over, so nothing that
      // was said is ever ignored.
      if (!this.reading || this.reading.blocks + PAUSE + LEAD > LONGEST)
        this.start();
      this.parts = lead;
      this.quiet = 0;
      this.active = true;
      return;
    }
    this.quiet = loud ? 0 : this.quiet + 1;
    if (loud) this.target = null;
    if (this.quiet === ENDED) this.target = this.look();
    // Hide the bar while waiting for the end of speech. The screenshot itself
    // is still acquired at submission so a resumed sentence gets a fresh view.
    if (this.quiet === PAUSE - 7) this.prepare?.();
    const before = this.reading?.blocks ?? 0;
    if (this.quiet < PAUSE && before + this.parts.length < LONGEST) return;
    const blocks = this.parts.length;
    const audio = wave(Buffer.concat(this.parts), this.rate);
    const target = this.target ?? this.look();
    this.clear();
    if (this.reading) {
      this.reading.blocks += blocks;
      this.reading.queue.push({ audio, target });
    } else {
      this.reading = { blocks, target, queue: [] };
      this.submit(audio);
    }
  }
  // Never rejects: without an answer the command is not run on its own.
  look() {
    return Promise.resolve(this.heard?.()).catch(() => null);
  }
}
module.exports = { Speech, wave, isLoud };
