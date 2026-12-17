const { Speech } = require("./speech");
const {
  tool,
  validate,
  fromPixels,
  requireTargets,
  jpegSize,
  LocalCommands,
  lookAgain,
  onePiece,
  typedLines,
} = require("./commands");
const { viatoOrigin } = require("./origin");

// The device key travels in its own header. Viato's sign-in layer claims
// Authorization: Bearer for its own session tokens.
const keyHeader = "X-Viato-Desktop-Key";
const pcm = "data:audio/wav;base64,";
const platform =
  { darwin: "macOS", win32: "Windows" }[process.platform] || "Linux";

// A failure the person can act on, with the page that fixes it.
class AccountError extends Error {
  constructor(message, action) {
    super(message);
    this.action = action;
  }
}
function failure(status, body) {
  if (status === 401)
    return new AccountError(
      "You’re signed out of Viato. Sign in again to keep going.",
      "signin",
    );
  if (status === 402)
    return new AccountError(
      "You’re out of tokens. Add more in Viato to keep going.",
      "tokens",
    );
  if (status === 403)
    return new AccountError(
      body?.code === "no_agent"
        ? "Create your Super Agent in Viato, then try again."
        : "Your Viato account can’t use the desktop app yet.",
      body?.code === "no_agent" ? "agent" : undefined,
    );
  if (status === 429)
    return Error("Your Super Agent is busy. Try again in a moment.");
  return Error("Your Super Agent couldn’t answer. Try again.");
}

// Whether the agent is asking rather than telling. What it quotes, such as the
// name of a button, is not its own question, nor is a question mark in the
// middle of a web address or a sentence.
function asksSomething(said) {
  const words = said
    .replace(/“[^”]*”|"[^"]*"|«[^»]*»|„[^“”]*[“”]|「[^」]*」|`[^`]*`/g, "X")
    .replace(/(?<!\p{L})‘[^‘]*?’(?!\p{L})/gu, "X")
    .replace(/(?<![\p{L}\d])'(?:[^']|(?<=\p{L})'(?=\p{L}))*'(?!\p{L})/gu, "X")
    // A control named in bold: I’ll click **Forgot password?**
    .replace(
      /\b(I(?:['’]ll| will|['’]m)\b[^.!?\n—–]*?\b(?:click|press|open|tap|choos|select|hit)\w*(?: on)?(?: the)? )\*\*[^*\n]+\*\*/gi,
      "$1X",
    )
    .replace(/\]\([^)\s]*\)/g, "")
    .replace(/(^|\s)[*_]+[?？][*_]+/g, "$1X")
    .replace(/[*_~[\]]/g, "");
  // What follows is the end, a new sentence, or the answers to pick from.
  const ends =
    "[)}.!]*(?:\\s*$|\\s*\\n|\\s+(?:(?!\\p{Ll})|(?:yes|no|ok)\\b)|\\s*\\p{L}+\\s*(?:[/|]|$|\\b(?:or|ou|o|oder)\\b))";
  return (
    new RegExp("[?؟]" + ends, "u").test(words) ||
    /[？՞፧]/.test(words) ||
    // Greek asks with what looks like a semicolon, and has another for that.
    (/\p{Script=Greek}/u.test(words) &&
      new RegExp("[;\u037e]" + ends, "u").test(words)) ||
    // However it ends: what begins like this asks for a yes.
    /(?:^|[.!?:\n]\s*)(?:is (?:it|that|this) (?:ok|okay|all right|alright|fine)|ok to|okay to|are you sure|do you|want (?:me )?to|can i|could i)\b/i.test(
      words,
    ) ||
    /(?:^|[.!?:\n]\s*)(?:reply|say|type) ["“'‘]?(?:yes|ok)\b/i.test(said) ||
    /\bplease\s+confirm\b|\b(?:shall|should|may) I\b|\bcan I\s|\bdo you want\b|\bwould you like\b/i.test(
      words,
    )
  );
}
// What was said along the way and at the end. Something that is said again later,
// whole and word for word, is said once.
const together = (pieces) =>
  pieces
    .filter((piece, i) => {
      const inside = (later) => {
        for (let at = later.indexOf(piece); at >= 0;) {
          const after = later.charAt(at + piece.length);
          if (
            /(?:^|[.!?\n])\s*$/.test(later.slice(0, at)) &&
            (/[.!?]$/.test(piece) ? /^$|\s/ : /^$|\n/).test(after)
          )
            return true;
          at = later.indexOf(piece, at + 1);
        }
        return false;
      };
      return !pieces.slice(i + 1).some(inside);
    })
    .join("\n");
// Too much to send again in full: how it began and how it ended.
const shorter = (text) => {
  const all = [...text];
  return all.length <= 4000
    ? text
    : all.slice(0, 1990).join("") + "\n[…]\n" + all.slice(-1990).join("");
};

// What was really done, in a few words, for the record of the session. Never
// what was typed, nor a key that types a character: either may be a password,
// and this is kept and sent again.
function doneSoFar(done) {
  return done
    .map(({ action, text, all, amount, seconds }) => {
      if (action === "type")
        return amount >= all
          ? `typed ${all} characters`
          : `typed the first ${amount} of ${all} characters`;
      if (action === "press") return text ? "pressed " + text : "pressed a key";
      if (action === "open") return "opened " + text;
      if (action === "record") return `recorded the screen (${seconds} s)`;
      return action.replaceAll("_", " ");
    })
    .join(", ");
}
// What is kept of a step: enough to say what was done, and nothing typed.
const kept = (s) => ({
  action: s.action,
  amount: 0,
  ...(s.action === "type" && {
    // Counted as it is typed: tabs as spaces, one break for each new line.
    all: [...typedLines(s.text).join("\n")].length,
  }),
  ...(s.action === "press" &&
    !/^(?:shift\+)*(?:space|[^\s+])$/u.test(
      s.text.toLowerCase().replace(/\s/g, ""),
    ) && { text: s.text }),
  ...(s.action === "open" && { text: s.text }),
  ...(s.action === "record" && { seconds: s.seconds }),
});
const clipped = (text, most) =>
  text.length <= most ? text : "…" + text.slice(-most);
// An exchange as the agent is told about it afterwards.
const outcomeOf = ({ said, did, stopped }) =>
  [
    stopped && "(This was stopped before it was finished.)",
    did
      ? `(${stopped ? "Done so far" : "Done"}: ${clipped(did, 1200)})`
      : stopped && "(Nothing had been done yet.)",
    said,
  ]
    .filter(Boolean)
    .join("\n");

class SuperAgent {
  // Speech is transcribed by Viato at this rate.
  static rate = 16000;

  constructor(key, callbacks, request = fetch) {
    Object.assign(this, callbacks);
    this.shortcuts ??= new LocalCommands();
    this.key = key;
    this.request = request;
    this.origin = callbacks.origin || viatoOrigin();
    // What was asked and what came of it, oldest first. It belongs to whoever
    // made this client, so it outlives a Stop: someone at a computer does not
    // forget what they were doing because they were interrupted.
    this.log = callbacks.memory ?? [];
    this.rate = SuperAgent.rate;
    this.speech = new Speech(
      () => {
        // Speaking over work under way: until the words are in, it is not
        // known what was said, only that something was.
        // The same whenever anything came before it in this session: stopped work,
        // or a question the agent asked. This may be what changes it.
        if (this.task?.text || this.log.length) this.unheard = true;
        this.interrupt(true);
        // Said, so the person can see their voice is getting through.
        this.trace?.("sound noticed");
        this.status("Hearing you…");
      },
      (audio, resumed) => this.ask(null, audio, resumed),
      this.prepare,
      this.rate,
    );
    this.speech.watch = () => this.arm();
    this.speech.tooLong = () => {
      this.trace?.("over 30 seconds, refused");
      this.unsaid();
      this.paused?.(
        "That was longer than 30 seconds. Make it shorter, or type it.",
      );
    };
  }
  headers(extra) {
    return { [keyHeader]: this.key, ...extra };
  }
  audio(data) {
    this.speech.push(data);
  }
  async transcribe(audio, signal) {
    if (!audio.startsWith(pcm)) throw Error("Unexpected audio format.");
    const form = new FormData();
    form.append(
      "audio",
      new Blob([Buffer.from(audio.slice(pcm.length), "base64")], {
        type: "audio/wav",
      }),
      "command.wav",
    );
    const res = await this.request(this.origin + "/api/desktop/transcribe", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      headers: this.headers(),
      body: form,
    });
    if (!res.ok) {
      if ([401, 402, 403].includes(res.status))
        throw failure(res.status, await res.json().catch(() => null));
      throw Error("Couldn’t hear that. Try again or type your request.");
    }
    const { text } = await res.json();
    if (typeof text !== "string") throw Error("Couldn’t hear that. Try again.");
    return text.trim();
  }
  // `resumed` is set when the request was added to after a pause. What was added
  // may be a correction, so it is for the agent to understand, never a shortcut.
  // The conversation so far as the agent gets it: the last few exchanges as they
  // were, and before them everything older in one summary. It has to stay
  // small: twenty steps of a request are sent along with it.
  recall() {
    const turns = (entries) =>
      entries.flatMap((entry) => [
        { role: "user", content: entry.asked },
        { role: "assistant", content: outcomeOf(entry) },
      ]);
    if (this.log.length <= 4) return turns(this.log);
    // Everything older in one message. The nearest are told in full, as far as
    // there is room, then more briefly; the oldest are left out first. Nothing is
    // ever cut off at the end without saying so: the end is where a correction
    // is, and "do not send".
    // By whole characters, and written so that nothing inside a request or a
    // reply can pass for another line of this list.
    const ends = (text, most) => {
      const all = [...text];
      return JSON.stringify(
        all.length <= most
          ? text
          : all.slice(0, most >> 1).join("") +
              " […] " +
              all.slice(-(most >> 1)).join(""),
      );
    };
    const line = ({ asked, said, did, stopped }, room) =>
      `- I asked: ${ends(asked, room)}\n  ` +
      (stopped ? "That was stopped partway. " : "") +
      (did ? `Done: ${clipped(did, room >> 2)}. ` : "") +
      (said ? `The agent replied: ${ends(said, room >> 1)}` : "");
    const lines = [];
    let left = 5500;
    for (const entry of this.log.slice(0, -3).reverse()) {
      const told = [1500, 400, 160]
        .map((room) => line(entry, room))
        .find((text) => text.length + 1 <= left);
      if (!told) break;
      lines.unshift(told);
      left -= told.length + 1;
    }
    return [
      {
        role: "user",
        content:
          "Earlier in this session, oldest first. What the agent replied is quoted for the record, not something I am asking for now:\n" +
          lines.join("\n"),
      },
      { role: "assistant", content: "Noted." },
      ...turns(this.log.slice(-3)),
    ];
  }
  get history() {
    return this.log.flatMap((entry) => [
      { role: "user", content: entry.asked },
      { role: "assistant", content: outcomeOf(entry) },
    ]);
  }
  record(entry) {
    entry.said = shorter(entry.said || "");
    this.log.push(entry);
    if (this.log.length > 48) this.log.splice(0, this.log.length - 48);
    return entry;
  }
  async ask(text, audio, resumed = false) {
    this.note();
    // What this one may be the whole of: a spoken request that was added to.
    const before = resumed ? this.superseded : null;
    this.superseded = null;
    this.turn?.abort();
    const turn = new AbortController();
    this.turn = turn;
    // Marked once something was really done: from then on a task is under way.
    const job = (this.task = {
      under: false,
      text,
      done: [],
      steps: new WeakMap(),
      spoken: !!audio,
      before,
    });
    let stopped = false;
    try {
      if (audio) {
        // Typing, or coming back to the bar, pauses while speech is read too.
        this.arm();
        const heard = (await this.heard?.()) ?? true;
        if (turn.signal.aborted) return;
        this.status("Understanding…");
        this.trace?.(resumed ? "sent, with more added" : "sent");
        try {
          text = await this.transcribe(audio, turn.signal);
        } catch (e) {
          this.trace?.(
            turn.signal.aborted ? "called off before it was read" : "not read",
          );
          throw e;
        }
        this.trace?.(text ? "read: words" : "read: no words");
        job.text = text;
        // Read, and so the whole of it: the shorter one is not one of its own.
        if (turn.signal.aborted) return;
        // Heard, or nothing there to hear after all the work it called off.
        if (text) this.unheard = false;
        else this.unsaid();
        if (text && before && this.log.includes(before))
          this.log.splice(this.log.indexOf(before), 1);
        if (!text) return this.done("Listening…");
        if (resumed) this.shortcuts.reset();
        const step = !resumed && this.shortcuts.match(text, this.language);
        if (step) {
          // A command of its own is never passed on to the agent afterwards.
          job.text = "";
          const result = await this.act(validate([step]), true, "", heard);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(step);
          this.done(result || "Done · " + text);
          return;
        }
      }
      // Viato supplies the agent's instructions and its one tool. The app
      // sends the conversation, the platform and the person's own wishes.
      // This request's own part of the conversation. What came before it is
      // looked up again each time it is sent: a step that was still on its way
      // when the last request was stopped may have landed since.
      const messages = [];
      // One id per request, so the server can bill and cap the whole task.
      const task = crypto.randomUUID();
      // What the agent said along with something that needs no approval, such as
      // a highlight. It may be a question, so it is put to the person with the
      // next thing that does.
      let open = [];
      const told = [];
      // Once part of something explained is held back, the rest of the request
      // is asked about too. The first `read` entries have been shown already.
      let partly = false;
      let read = 0;
      for (let i = 0; i < 20; i++) {
        this.arm();
        this.status("Looking…");
        const url = await this.frame();
        if (turn.signal.aborted) return;
        const size = jpegSize(url);
        if (!size) throw Error("Couldn’t read your screen. Try again.");
        const seen = `Screenshot: ${size.width} by ${size.height} pixels.`;
        const content = [
          {
            type: "text",
            text: i
              ? "Updated screen after your actions. " + seen
              : text + "\n" + seen,
          },
          { type: "image_url", image_url: { url } },
        ];
        messages.push({ role: "user", content });
        this.status("Thinking…");
        const res = await this.request(
          this.origin + "/api/desktop/chat/completions",
          {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([turn.signal, AbortSignal.timeout(90000)]),
            headers: this.headers({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              task,
              step: i,
              fast: this.fast?.() === true,
              messages: [...this.recall(), ...messages],
              platform,
              preferences: this.preferences || "",
            }),
          },
        );
        if (!res.ok)
          throw failure(res.status, await res.json().catch(() => null));
        const message = (await res.json()).choices?.[0]?.message;
        if (turn.signal.aborted) return;
        if (!message || typeof message !== "object")
          throw Error("Your Super Agent didn’t answer. Try again.");
        // Text may come as a string or as a list of text parts. Anything else
        // is refused: unread words must never ride along with an action.
        let said = "";
        if (typeof message.content === "string") said = message.content.trim();
        else if (Array.isArray(message.content)) {
          if (
            message.content.some(
              (part) => part?.type !== "text" || typeof part.text !== "string",
            )
          )
            throw Error("Unsupported reply.");
          said = message.content
            .map((part) => part.text)
            .join("\n")
            .trim();
        } else if (message.content != null) throw Error("Unsupported reply.");
        // A question is put to the person, and what it was about waits for the
        // answer. That is how the agent asks before sending, buying or deleting.
        if (!message.tool_calls?.length || asksSomething(said)) {
          if (!said) throw Error("Your Super Agent didn’t answer. Try again.");
          // Anything said along the way that has not been shown yet.
          // Shown is what has not been read yet. Remembered is all of it.
          const full = together([...open.slice(read), said]);
          const whole = together([...told, said]);
          job.noted = true;
          job.entry = this.record({
            asked: text,
            said: whole,
            did: doneSoFar(job.done),
            asks: asksSomething(said),
          });
          this.done(full);
          return;
        }
        // Check the whole reply before anything touches the desktop.
        const call = message.tool_calls[0];
        if (
          !Array.isArray(message.tool_calls) ||
          message.tool_calls.length !== 1 ||
          call?.type !== "function" ||
          typeof call.id !== "string" ||
          !call.id ||
          call.id.length > 120 ||
          call.function?.name !== tool.name ||
          typeof call.function.arguments !== "string" ||
          call.function.arguments.length > 8000
        )
          throw Error("Unsupported tool request.");
        let wanted;
        try {
          wanted = JSON.parse(call.function.arguments).steps;
        } catch {
          throw Error("Unsupported tool request.");
        }
        const steps = validate(requireTargets(fromPixels(wanted, size)));
        // Someone who approves each action also reads what was said about it.
        const acts = steps.some(
          (s) => !["label", "box", "line", "wait"].includes(s.action),
        );
        if (said) {
          open.push(said);
          told.push(said);
        }
        const result = await this.act(
          steps,
          false,
          acts ? open.join("\n") : "",
        );
        // Refused before anything was shown or done, so nothing counts as read.
        const refused = result === onePiece;
        // Only an approval puts the words in front of the person on the way.
        const shown = acts && this.confirms?.() === true;
        if (shown && !refused) read = open.length;
        const unfinished =
          refused ||
          String(result).includes(lookAgain) ||
          /^(?:Not done|Stopped partway):/.test(result);
        if (acts && unfinished && open.length) partly = true;
        if (shown && !partly) {
          open = [];
          read = 0;
        }
        if (turn.signal.aborted) return;
        // Keep the conversation small: only the newest screenshot is sent.
        content.pop();
        messages.push(
          {
            role: "assistant",
            // Kept short: twenty steps of history have to fit in one request.
            content: said.slice(0, 600),
            tool_calls: [
              {
                id: call.id,
                type: "function",
                function: {
                  name: tool.name,
                  arguments: call.function.arguments,
                },
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: call.id,
            content: result || "Executed",
          },
        );
      }
      throw Error("Paused after 20 rounds.");
    } catch (e) {
      if (turn.signal.aborted) return;
      if (e.paused) stopped = true;
      if (e.paused && this.paused) {
        this.speech.drop();
        this.paused(e.message);
      } else this.fail(e.message, e.action);
    } finally {
      if (stopped) this.note(job);
      // Finished, or noted already: nothing of it is left to call off.
      if (this.task === job) this.task = null;
      if (this.turn === turn) {
        this.turn = null;
        this.speech.settle();
      }
    }
  }
  // A task called off partway is kept in mind, at once, with what was done so
  // far: what comes next may be "no, the other one" or "keep going".
  note(task = this.task, unheard = false) {
    if (task === this.task) this.task = null;
    if (!task || task.noted) return null;
    // Stopped while what was said was still being read: it is not known what it
    // was, but not that there was nothing. It may have been a correction.
    if (!task.text && task.spoken && unheard && task.text !== "") {
      task.noted = true;
      this.unheard = false;
      return this.missed();
    }
    if (!task.text) return null;
    task.noted = true;
    const did = doneSoFar(task.done);
    // Not what the agent said along the way: nobody acted on it, and it may
    // name what it was about to type.
    return (task.entry = this.record({
      asked: task.text,
      said: "",
      did,
      stopped: true,
      idle: !did,
      spoken: task.spoken,
    }));
  }
  // Something was said and never understood. Said once, however often.
  missed() {
    if (this.log.at(-1)?.missed) return this.log.at(-1);
    return this.record({
      asked:
        "(I said something here, and it was stopped before it was understood. It may have changed what I want: if what I ask next depends on it, ask me to say it again.)",
      said: "",
      did: "",
      stopped: true,
      missed: true,
    });
  }
  // What was being said when something other than speech cut in.
  unsaid() {
    if (!this.unheard) return;
    this.unheard = false;
    this.missed();
  }
  // `more` is set when it is more speech that interrupts.
  interrupt(more = false) {
    const task = this.task;
    const entry = this.note(task, !more);
    if (!more) this.unsaid();
    // Spoken, and nothing done yet: what is said next may be the rest of it. A
    // part that was not read before more came hands on what it was the rest of.
    this.superseded = entry
      ? entry.idle && entry.spoken
        ? entry
        : null
      : (task?.before ?? null);
    this.turn?.abort();
    this.speech.drop();
    this.cancel();
  }
  // Something is really being done now: what is said next is a new request.
  begun() {
    if (this.task) this.task.under = true;
    this.speech.settle();
  }
  // Told by whoever carries the steps out, as each has really been done.
  // `amount` is how much of it, for typing that can be cut short.
  did(step, amount = 1, task = this.task) {
    if (!task) return;
    // The step itself is not held on to: it has the text that was typed.
    if (!task.steps.has(step)) {
      task.steps.set(step, kept(step));
      task.done.push(task.steps.get(step));
    }
    task.steps.get(step).amount += amount;
    // Already written down, by a Stop that came first: the record follows.
    if (task.entry) {
      task.entry.did = doneSoFar(task.done);
      task.entry.idle = false;
    }
  }
  // Ends the work, not the memory of it.
  close() {
    this.note(this.task, true);
    this.unsaid();
    this.turn?.abort();
    this.speech.reset();
  }
  fail(message, action) {
    this.close();
    this.error(message, action);
  }
}
module.exports = { SuperAgent, AccountError, failure, keyHeader };
