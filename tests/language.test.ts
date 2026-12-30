import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { formatMessage } from "../src/i18n/format.ts";
import { direction, languages, languageNameTag, preference, resolve } from "../src/i18n/locale.ts";

const expectedLanguages = ["en", "ru", "uk", "be", "fr", "es", "hi", "zh-CN", "ja", "ar"] as const;
const catalogs = languages.filter(([code]) => code !== "en").map(([code]) => [
  code, JSON.parse(readFileSync(`src/i18n/${code}.json`, "utf8")) as Record<string, string>,
] as const);

test("system resolves all supported languages and explicit preferences take precedence", () => {
  assert.deepEqual(languages.map(([code]) => code), expectedLanguages);
  for (const lang of ["zh", "zh_CN", "zh-SG", "zh-Hans-HK"]) assert.equal(resolve("system", lang), "zh-CN");
  for (const lang of ["zh-TW", "zh-Hant", "zh-HK", "en", "", "bad language"]) assert.equal(resolve("system", lang), "en");
  for (const [locale, code] of [
    ["ru_RU", "ru"], ["uk-UA", "uk"], ["be-BY", "be"], ["fr-CA", "fr"], ["es-MX", "es"],
    ["hi-IN", "hi"], ["ja-JP", "ja"], ["ar-EG", "ar"],
  ]) assert.equal(resolve("system", locale), code);
  for (const code of expectedLanguages) {
    assert.equal(preference(code), code);
    assert.equal(resolve(code, "de-DE"), code);
    assert.equal(direction(code), code === "ar" ? "rtl" : "ltr");
  }
  for (const value of [null, undefined, "xx", "__proto__", false]) assert.equal(preference(value), "en");
});

test("all literal translation keys and native menu labels appear in every catalog", () => {
  for (const file of readdirSync("src", { recursive: true }).filter(f => /\.tsx?$/.test(f))) {
    const source = readFileSync("src/" + file, "utf8");
    for (const m of source.matchAll(/\bt\(("(?:[^"\\]|\\.)*")(?=[,)])/g)) {
      const key = JSON.parse(m[1]);
      for (const [code, catalog] of catalogs) {
        assert.ok(Object.hasOwn(catalog, key) && catalog[key].trim(), `${code}: ${file}: ${key}`);
      }
    }
  }
  for (const file of ["tray.rs", "tray/native_menu.rs", "app_menu.rs"]) {
    const source = readFileSync("src-tauri/src/" + file, "utf8");
    for (const m of source.matchAll(/crate::language::label\(("[^"]+")\)/g)) {
      const key = JSON.parse(m[1]);
      for (const [code, catalog] of catalogs) {
        assert.ok(Object.hasOwn(catalog, key) && catalog[key].trim(), `${code}: ${file}: ${key}`);
      }
    }
  }
});

test("language options identify languages and scripts without regions", () => {
  for (const [code, name] of languages) {
    const tag = new Intl.Locale(languageNameTag(code));
    assert.equal(tag.region, undefined);
    assert.doesNotMatch(name, /[()（）]/);
  }
  assert.equal(languageNameTag("zh-CN"), "zh-Hans");
});

test("catalogs share a key set and preserve every interpolation placeholder", () => {
  const keys = Object.keys(catalogs[0][1]).sort();
  const slots = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort();
  for (const [code, catalog] of catalogs) {
    assert.deepEqual(Object.keys(catalog).sort(), keys, code);
    for (const [key, value] of Object.entries(catalog)) {
      assert.ok(value.length, `${code}: ${key}`);
      assert.deepEqual(slots(value), slots(key), `${code}: ${key}`);
    }
  }
});

test("messages can reorder arguments without interpreting user data", () => {
  const catalog = { "{0} / {1}": "{1} / {0}" };
  assert.equal(formatMessage("{0} / {1}", ["{1} $&", 0], catalog), "0 / {1} $&");
});

test("missing and empty translations fall back to the original message", () => {
  assert.equal(formatMessage("Hello {0}", ["Demo"], {}), "Hello Demo");
  assert.equal(formatMessage("Switch", [], { Switch: "" }), "Switch");
  assert.equal(formatMessage("constructor", [], {}), "constructor");
  assert.equal(formatMessage("Account {0}", [1]), "Account 1");
});
