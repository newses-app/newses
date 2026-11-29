# 0105. Plugins localize their own text

- Status: Accepted
- Date: 2026-11-29

## Context
Plugins wrote Settings text per language in `messages`, but what they said while running (test and action results, the errors Settings shows after failures, settings issues) was English only: only `digest.compose` knew the reader's language, and settings issues came from schemas with no language at all. Plugins take the plugin API from the server, so they could not localize that text without it. Translating a plugin should take a plugin release, never a server one; the server translates only its own interface around plugins.

## Decision
- Plugin API 0.1.4 gives every hook's context `language` and `message(key, params)`: the plugin's message in that language, else the language without its region, else English, else the key, `{name}` placeholders filled. `pluginMessage` is that lookup, shared by the server, the test kit, and Settings' plugin names.
- The language is the reader's: whoever pressed a test or action, the digest's for `digest.compose`, the user's preference for an event, else the server's default.
- A settings issue whose message is a key of the plugin's messages is shown in the saver's language, with the issue's string and number `params`; other messages show as written.
- Keys besides those Settings reads are the plugin's own, by convention `text.<name>`.

## Consequences
- Plugins ship every language of all their text in their own releases.
- Plugins using `context.message` or `context.language` need `apiVersion: '^0.1.4'`; older servers refuse them, naming the version. Older plugins are unaffected.
- An error a hook throws is in the language of the run that failed, which for an instance-wide plugin is the last user's.
- Plain-text messages only: no plural forms, so counts take separate keys.
