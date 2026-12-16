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
const shorter = (text) =>
  text.length <= 4000
    ? text
    : text.slice(0, 1990) + "\n[…]\n" + text.slice(-1990);

class SuperAgent {
  // Speech is transcribed by Viato at this rate.
  static rate = 16000;

  constructor(key, callbacks, request = fetch) {
    Object.assign(this, callbacks);
    this.shortcuts ??= new LocalCommands();
    this.key = key;
    this.request = request;
    this.origin = callbacks.origin || viatoOrigin();
    this.history = [];
    this.rate = SuperAgent.rate;
    this.speech = new Speech(
      () => {
        this.interrupt();
        this.status("Listening…");
      },
      (audio, resumed) => this.ask(null, audio, resumed),
      this.prepare,
      this.rate,
    );
    this.speech.watch = () => this.arm();
    this.speech.tooLong = () =>
      this.paused?.(
        "That was longer than 30 seconds. Make it shorter, or type it.",
      );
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
  async ask(text, audio, resumed = false) {
    this.note();
    this.turn?.abort();
    const turn = new AbortController();
    this.turn = turn;
    // Marked once something was really done: from then on a task is under way.
    const job = (this.task = { under: false, text });
    let stopped = false;
    try {
      if (audio) {
        // Typing, or coming back to the bar, pauses while speech is read too.
        this.arm();
        const heard = (await this.heard?.()) ?? true;
        if (turn.signal.aborted) return;
        this.status("Listening…");
        text = await this.transcribe(audio, turn.signal);
        job.text = text;
        if (turn.signal.aborted) return;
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
      const messages = [...this.history];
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
              messages,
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
          this.history = [
            ...this.history,
            { role: "user", content: text },
            { role: "assistant", content: shorter(whole) },
          ].slice(-8);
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
  // A task called off partway is kept in mind, at once: what comes next may be
  // about it ("no, the other one").
  note(task = this.task) {
    if (task === this.task) this.task = null;
    if (!task?.under || !task.text || task.noted) return;
    task.noted = true;
    this.history = [
      ...this.history,
      { role: "user", content: task.text },
      {
        role: "assistant",
        content: "(The user stopped this before it was finished.)",
      },
    ].slice(-8);
  }
  interrupt() {
    this.note();
    this.turn?.abort();
    this.speech.drop();
    this.cancel();
  }
  // Something is really being done now: what is said next is a new request.
  begun() {
    if (this.task) this.task.under = true;
    this.speech.settle();
  }
  close() {
    this.turn?.abort();
    this.speech.reset();
    this.history = [];
  }
  fail(message, action) {
    this.close();
    this.error(message, action);
  }
}
module.exports = { SuperAgent, AccountError, failure, keyHeader };
