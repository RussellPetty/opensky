const { Speech } = require("./speech");
const { instructions } = require("./prompt");
const {
  pixelTool: tool,
  validate,
  fromPixels,
  jpegSize,
  LocalCommands,
} = require("./commands");
const { viatoOrigin } = require("./origin");

// The device key travels in its own header. Viato's sign-in layer claims
// Authorization: Bearer for its own session tokens.
const keyHeader = "X-Viato-Desktop-Key";
const pcm = "data:audio/wav;base64,";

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
      "agent",
    );
  if (status === 429)
    return Error("Your Super Agent is busy. Try again in a moment.");
  return Error("Your Super Agent couldn’t answer. Try again.");
}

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
      (audio, pending) => this.ask(null, audio, pending),
      this.prepare,
      this.rate,
    );
    this.speech.useLocalTranscription((audio, signal) =>
      this.transcribe(audio, signal),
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
  async ask(text, audio, pending) {
    this.turn?.abort();
    const turn = pending?.controller ?? new AbortController();
    this.turn = turn;
    try {
      if (audio) {
        this.arm();
        this.status("Listening…");
        text = await this.speech.transcript(audio, turn.signal, pending);
        if (turn.signal.aborted) return;
        if (!text) return this.done("Listening…");
        const step = this.shortcuts.match(text, this.language);
        if (step) {
          const result = await this.act(validate([step]), true);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(step);
          this.done(result || "Done · " + text);
          return;
        }
      }
      const messages = [
        {
          role: "system",
          content: [instructions, this.preferences].filter(Boolean).join("\n"),
        },
        ...this.history,
      ];
      // One id per request, so the server can bill and cap the whole task.
      const task = crypto.randomUUID();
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
              messages,
              tools: [
                {
                  type: "function",
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  },
                },
              ],
            }),
          },
        );
        if (!res.ok)
          throw failure(res.status, await res.json().catch(() => null));
        const message = (await res.json()).choices?.[0]?.message;
        if (turn.signal.aborted) return;
        if (!message) throw Error("Your Super Agent didn’t answer. Try again.");
        if (!message.tool_calls?.length) {
          if (typeof message.content !== "string" || !message.content.trim())
            throw Error("Your Super Agent didn’t answer. Try again.");
          this.history = [
            ...this.history,
            { role: "user", content: text },
            { role: "assistant", content: message.content },
          ].slice(-8);
          this.done(message.content);
          return;
        }
        if (
          message.tool_calls.length !== 1 ||
          !message.tool_calls[0]?.id ||
          message.tool_calls[0].function?.name !== tool.name
        )
          throw Error("Unsupported tool request.");
        const call = message.tool_calls[0];
        const result = await this.act(
          validate(fromPixels(JSON.parse(call.function.arguments).steps, size)),
        );
        if (turn.signal.aborted) return;
        // Keep the conversation small: only the newest screenshot is sent.
        content.pop();
        messages.push(
          {
            role: "assistant",
            content: message.content || "",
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
      throw Error("Paused after 20 steps.");
    } catch (e) {
      if (!turn.signal.aborted) this.fail(e.message, e.action);
    }
  }
  interrupt() {
    this.turn?.abort();
    this.speech.reset();
    this.cancel();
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
