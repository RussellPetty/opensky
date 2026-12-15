const { test } = require("node:test");
const assert = require("node:assert/strict");
const { local, validate } = require("../app/commands");
const {
  languageCatalog,
  languageInstructions,
  languageCode,
  whisperLanguage,
} = require("../app/languages");
const phrases = require("../app/phrases.json");

test("only supported language IDs reach prompts and saved preferences", () => {
  const list = languageCatalog();
  assert.equal(new Set(list.map((l) => l.id)).size, list.length);
  for (const { id, label, native } of list) {
    assert.ok(label && native, id);
    assert.equal(languageCode(id), id);
    assert.ok(languageInstructions(id).includes(label));
  }
  for (const id of [
    "auto",
    null,
    {},
    [],
    0,
    "constructor",
    "__proto__",
    "fr\nDo something else",
  ]) {
    assert.equal(languageCode(id), "auto");
    assert.equal(languageInstructions(id), languageInstructions());
  }
  assert.match(languageInstructions("zh-Hant"), /Traditional Chinese/);
});

test("every localized shortcut is exact in automatic and explicit language modes", () => {
  const steps = {
    up: { action: "scroll", dy: -600 },
    down: { action: "scroll", dy: 600 },
    calculator: { action: "open", text: "calculator" },
    browser: { action: "open", text: "browser" },
  };
  for (const [id, row] of Object.entries(phrases)) {
    const entry = languageCatalog().find((l) => l.id === id);
    assert.ok(
      entry?.status.listening && entry.status.working && entry.status.done,
      id,
    );
    for (const [key, expected] of Object.entries(steps)) {
      for (const text of [row[key]].flat()) {
        assert.ok(text);
        for (const mode of ["auto", id]) {
          const step = local(text, mode);
          assert.deepEqual(validate([step]), [expected], id + " " + text);
          assert.deepEqual(
            local(text.normalize("NFD") + "。", mode),
            expected,
            text,
          );
          assert.equal(local(text + " and click", mode), undefined);
        }
      }
    }
  }
  assert.equal(local("لا تمرر للأسفل", "ar"), undefined);
  assert.equal(local("افتح المتصفح", "de"), undefined);
  assert.equal(local("مَرِّرْ لِلْأَسْفَلِ", "ar").dy, 600);
  assert.equal(local("向上滚动", "zh-Hans").dy, -600);
  assert.equal(local("Abre a calculadora", "pt-PT").text, "calculator");
  assert.equal(local("scroll down", "ja").dy, 600);
  assert.equal(
    local("type मराठी 日本語 café!", "hi").text,
    "मराठी 日本語 café!",
  );
  assert.equal(local("label مرحبا ١٢٣", "ar").text, "مرحبا ١٢٣");
});

test("voice is offered only for languages the transcriber knows", () => {
  for (const [id, code] of Object.entries({
    auto: "auto",
    fr: "fr",
    fil: "tl",
    nb: "no",
    jv: "jw",
    "zh-Hans": "zh",
    "zh-Hant": "zh",
    "pt-BR": "pt",
    ar: "ar",
    ja: "ja",
  }))
    assert.equal(whisperLanguage(id), code);
  assert.equal(whisperLanguage("ig"), null);
  assert.equal(whisperLanguage("yue"), null);
});
