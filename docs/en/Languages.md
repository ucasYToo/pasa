# Add a language to the Web console

[简体中文](../Languages.md) · **English**

Pasa includes English and Simplified Chinese. New browsers start in English. To add a language, import a UTF-8 JSON file. The browser reads plain text. You can do this without writing JavaScript, registering a [Kernel plugin](Plugins.md) or restarting Pasa.

## Try the French sample

1. Save the [French sample](../../examples/languages/fr.json) as `fr.json`. Save any unfinished edits in the console because switching languages reloads the page.
2. Open the arrow next to the language switch in the top bar, choose **Import language pack**, then select the file. The page reloads in **Français**.
3. Look for **Vue d’ensemble**, **Tâches** and **Réglages** in the top bar. The sample covers part of the console. Missing or blank translations fall back to English.
4. You can switch back to English or 简体中文 in the same menu. Choose **Remove** (**Supprimer** in the French example) to delete the imported pack.

The console stores the pack and your selection in the browser’s `localStorage`. It keeps the file on your device. A different browser, hostname, protocol or port requires a separate import. Keep the original file because clearing site data removes the pack.

## Make your own pack

Start small. This file translates one navigation label and one character counter.

```json
{
  "version": 1,
  "locale": "fr",
  "name": "Français",
  "messages": {
    "Overview": "Vue d’ensemble",
    "{0} / 12000 characters": "{0} / 12000 caractères"
  }
}
```

- Keep `version` at the number `1`. Set `locale` to a language tag your browser supports, such as `fr` or `pt-BR`. Pasa reserves `en` and `zh` for the built-in languages. The browser uses `Intl` to format dates and times for the selected locale.
- Set `name` to the label you want in the menu. In `messages`, keep each English key exactly as written, including case, spaces and punctuation. Translate only the value on the right.
- Numbered placeholders stand for values supplied at runtime. You can reorder `{0}` and `{1}` to fit your language. Keep each number and its occurrence count intact.

For a larger vocabulary, run these commands from a source checkout. Choose a new output filename to preserve your translations.

```sh
npm ci
node scripts/language-template.mjs > fr-template.json
```

The template collects English keys from Web components that call `t(Chinese, English, ...values)`, the initial page and predefined diagnostics. English keys may change between releases. After upgrading, generate a fresh template and merge your translations before importing it.

Language packs affect interface text. User messages, model replies, memory and existing settings stay in their original language. Some example prompts fill the composer. Review the draft before sending it.
