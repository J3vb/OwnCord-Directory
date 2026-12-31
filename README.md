# OwnCord Directory

The public list of [OwnCord](https://github.com/J3vb/OwnCord) servers that asked to be found. The OwnCord apps read [`servers.json`](servers.json) and show it under **Discover**.

A server is only in this list when its owner asks for it.

## List your server

1. In your server's admin panel, open **Settings** and find the **Discovery** card.
2. Turn it on, write a description, pick tags and save.
3. Press **Apply on GitHub** and send the form that opens. You need a GitHub account.

The form is checked within a few minutes, and the answer appears in your issue. After that the maintainer reads it and approves it. The [rules](RULES.md) say what can be listed.

Being listed makes your server's address public.

## Leave the list

Turn Discovery off in the admin panel. The list drops your server at the next check, usually within a few hours.

## For the maintainer

| Label you add | On | What happens |
| --- | --- | --- |
| `approved` | an application that has `checks-passed` | The server is read once more and listed. If its text changed since the check, the label comes off and you see the new text first. |
| `approved` | an issue named "Changed listing" | The new name, description and tags go into the list. |
| `removed` | any issue that holds the server's address | The server leaves the list. |

Only the owner of this repository can do this; the same labels from anyone else do nothing.

Every six hours a check reads all listed servers. It marks servers that do not answer as `offline` and removes them after 14 days. It marks servers that take no new members as `hidden`. It removes servers that turned Discovery off. When a name, a description or tags changed, the list keeps the approved text and an issue asks you to look.

`servers.json` is written by the workflows. [`schema/servers.schema.json`](schema/servers.schema.json) describes it.

## Work on the scripts

There is nothing to install. You need Node 24 or newer.

```
npm test
npm run validate
```

The code has the same license as OwnCord, [AGPL-3.0](LICENSE).
