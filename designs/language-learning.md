# Exercises a teaching agent sets (`wf-learn`)

The mockups are the canvas "Sarah: Portuguese learning widgets + video fix". The names in it are stand-ins.

An agent with `learning = true` in its `[rich]` table can set the person exercises in a chat: flashcards, a quiz, fill the gap, match the pairs, put it in order (words, or letters for an anagram), conjugation, dictation, saying it aloud, an open question and its correction, a video with subtitles, a crossword, today's plan and progress.

## How it works

Desk's CSP allows no script or frame from an agent, so an agent can't send a game of its own. Each exercise is a `wf-learn` fenced block: JSON with a `kind`, validated and drawn by `@workforce/rich` (the hub's `packages/rich`). The hub teaches the block (`LEARNING` in `crates/common/src/rich.rs`) only to an agent with `learning` on, talking to a client that says it draws it. Desk says so in `RICH_KINDS` (`src/chat/conversation.ts`).

A finished exercise goes back once, through the host's `submitForm`, as the person's next turn: a summary a person would write, then its results as JSON. The agent keeps track of what's hard and what to review. Desk stores nothing new. A message's exercise locks once it has been answered, so it's one exercise per message.

## What Desk gives an exercise (`src/rooms/learnHost.ts`)

| Member | Desk's | Without it |
| --- | --- | --- |
| `speak(text, lang)` | The agent's own voice (else Desk's default) through `voice_try`, so Talk mode's echo handling knows it's Desk talking. Never the page's own speech, which an open mic would hear as the person. Kokoro speaks English only, so it's refused. | No "Hear it", and dictation can't be set |
| `mediaUrl(id)` | The conversation's file through `deskfile://` | The video says it can't play here |
| `fetchFile(id)` | The file through the paired hub, at most 2 MB (subtitles) | The video plays without subtitles |
| `listen(lang)`, `stopListening()` | `voice_listen_start` / `voice_listen_stop` from the voice work (multilingual hearing): it takes the mic from a talk, records until Stop, and nothing heard reaches the agent. Plain text only, so a score is a word match, and a generous one. | Speaking says to use a voice chat; an open question is typed |

## Video

A video is either a file in the conversation, with a WebVTT file whose cues have the line in the language learnt and then its translation, or an https link opened in the browser. YouTube isn't embedded, since that would need `frame-src` in the CSP.

## Order

1. Hub: `learning` flag, `LEARNING` teaching, `wf-learn` in `packages/rich`.
2. Desk: `"learning"` in `RICH_KINDS`, the host members, and `hub.ref` pinned to the hub's merge.
3. On the person's hub: `learning = true` under the teaching agent's `[rich]`.
