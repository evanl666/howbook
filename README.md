# HowBook

**Your coding agent built it. HowBook shows you how.**

Type `/howbook` in Claude Code, Codex or Copilot CLI when the agent is done. A minute later you get a diagram of what it actually did, playing step by step: the plan, the forks it took, the tests that failed and how it fixed them. Every claim links to the session step or the code line it came from. Then grow it into a book you can question line by line.

**[See example books →](https://evanl666.github.io/howbook/)** (Claude Code, Codex and Copilot sessions, micrograd, nanoGPT, HTTPS…, all playable in the browser) · [中文说明](#中文)

![/howbook in Claude Code: the session becomes a playable diagram, each step linked to the session and the code](docs/hero.gif)

Your agent just wrote a rate limiter in four minutes. The tests pass. Could you explain how the burst limit works? Asking the agent gets you nine paragraphs. HowBook reads the session instead and draws it, one arrow at a time.

### Add `/howbook` to your agent

```bash
# Claude Code
/plugin marketplace add evanl666/howbook
/plugin install howbook@howbook

# Codex
codex plugin marketplace add evanl666/howbook && codex plugin add howbook@howbook

# GitHub Copilot CLI
copilot plugin install evanl666/howbook:plugin

# or all three at once
npx howbook skill install
```

Then, in the agent: `/howbook` (Codex: `$howbook`), or `/howbook how the retry logic works` to focus on one part. The agent answers with a link and goes back to work; HowBook runs in the background.

### Or use it on its own

```bash
npx howbook                                  # open the app: your library and recent agent sessions
npx howbook session latest                   # how your last agent session built it
npx howbook "how does a database index make queries fast"
npx howbook github.com/sindresorhus/p-limit  # or a link, a PDF, a folder, notes
```

Uses the Claude Code, Codex or GitHub Copilot CLI you are already signed in to, or an API key. Everything stays on your machine.

## What you get

### One box, any way you learn

Paste or drop anything; HowBook works out what it is.

| You give it | You get |
|---|---|
| **A coding-agent session** (Claude Code, Codex, Copilot CLI; pick one from the list or paste its `.jsonl`) | What the agent did and why: the plan, the forks, the bugs and fixes. Every step links to the session step (`#14`) or the code line. |
| **A question** | It researches the web, then explains with diagrams and cited sources. |
| **A repo** (GitHub URL or a local folder) | How it works: request flows and architecture, each diagram step tied to real lines. |
| **An article, link, PDF or notes** | An explained, diagrammed lesson, with sources. |
| **A Mermaid diagram or a HAR / OpenTelemetry trace** | It plays, no AI needed. |

### A diagram first, a book when you want it

- **Steps that move.** A packet travels from actor to actor; the narration says what it carries and why. Space to play, ← → to step.
- **What if.** Branches like *wrong password* or *token expired* replay from the fork.
- **Predict mode.** Press `P`: it stops before each hop and you guess who gets the message next.
- **Grow it into a book, in place.** One click adds chapters with more diagrams, key ideas, real code and a short quiz, under the diagram you just watched.
- **Share as a GIF or one HTML file.** The GIF drops into a README, a Slack thread or a tweet; the HTML plays offline.

### Yours to keep and change

- **Ask about any line.** Select a sentence or a diagram step and press *Ask*. Answers can draw, and you can keep following up. The AI knows your notes and earlier questions.
- **Change any part.** Hover a paragraph, diagram or step and press the wand: *Expand*, *Simpler*, *Add example*, *Add diagram*, *It's wrong*, or say what you want. Only that part changes; the rest stays word for word. *Keep* a part and later rewrites leave it alone. Or edit the text yourself.
- **Nothing is lost.** Every change is in *History*, with *Undo*. Undo is itself undoable.
- **Notes that stay.** Highlights, margin notes and read-later marks stay attached through rewrites; when the text under a note changed, the note says so.
- **Cards that come back.** Turn any line into a recall card; *Review* brings it back with spaced repetition.
- **A library you can search.** Books, notes and changes save as you go and are there after a restart. Search finds a line, a note or a question across everything.
- **Folders, as deep as you like.** Drag books into folders and folders into folders, or use *Move to…* on a phone. Delete a book or a folder and *Undo* brings it back; deleted things are cleared out after 30 days.

### Share a book

*Share* in a book's menu opens one small dialog. Chapters, diagrams and sources always go in; your notes and highlights, tags, questions and agent-session excerpts stay out unless you tick them. Local file paths and anything that looks like a key are always taken out.

- **HTML file.** One file with the whole book: chapters, playable diagrams, sources, light and dark. It opens in any browser with no network and nothing to install.
- **Link.** A *secret gist* on your own GitHub, made with your signed-in `gh`. The link opens a read-only viewer at `evanl666.github.io/howbook`, a static page that fetches the gist in the reader's browser; the gist id stays after `#`, so it never reaches a server of ours (there isn't one). A secret gist is unlisted and not searchable, but anyone with the link can read it. *Update* publishes your latest edits to the same link; *Unpublish* deletes the gist and the link stops working.
- **Keep your own copy.** A HowBook user drops the shared file (or pastes the link) into the home box and gets an editable copy in their Library: ask, change, note and tag it like any other book. Nothing in a shared file can point at their computer.

<table>
<tr><td><img src="docs/agent-walkthrough.png" alt="A walkthrough of a Claude Code session, each claim linked to its session step"></td><td><img src="docs/refine.png" alt="Changing one paragraph: expand, simpler, add example, add diagram, it's wrong"></td></tr>
<tr><td align="center">How Claude Code built it, linked to each session step</td><td align="center">Change any part; the rest stays as it was</td></tr>
</table>

## Install

Needs Node 20 or newer and one model:

| Provider | Setup |
|---|---|
| Claude Code CLI | `npm i -g @anthropic-ai/claude-code`, then `claude` once to sign in |
| Codex CLI | `npm i -g @openai/codex`, then `codex login` |
| GitHub Copilot CLI | `npm i -g @github/copilot`, then `copilot` once and `/login` |
| Anthropic API | `export ANTHROPIC_API_KEY=…` |
| OpenAI API (or compatible) | `export OPENAI_API_KEY=…` (and `OPENAI_BASE_URL` for others) |

```bash
npx howbook                                      # or: npm i -g howbook && howbook
```

It opens `http://localhost:4477`. Mermaid diagrams and trace replays work with no model at all. Agent sessions are read from `~/.claude`, `~/.codex` and `~/.copilot` on your machine and never leave it, except as context for the model you picked.

## Command line

```text
howbook                                  open the app (library)
howbook <anything>                       a question, a GitHub URL or folder, a link, a PDF, notes or a session .jsonl
howbook session [file|latest|current] ["focus"]
                                         how a Claude Code, Codex or Copilot session built it
                                         (current = the session you are typing in, when run by an agent)
howbook skill install|remove [agent]     add /howbook to Claude Code, Codex and Copilot CLI
howbook repo [path] ["focus"]            a code repository and how it was built
howbook text notes.md ["focus"]          your own text
howbook flow --mermaid diagram.mmd       animate a Mermaid diagram
howbook flow --trace session.har         replay a real request (HAR / OpenTelemetry / Jaeger)
howbook export <id> [-o file]            save a book or diagram as one HTML file to share (nothing personal in it)

--full (write the whole book now)    --level beginner|intermediate|expert    --lang auto|English|中文|…
--length short|standard|deep    --provider claude-cli|codex-cli|copilot-cli|anthropic|openai
--no-web    --port <n>    --no-open (or HOWBOOK_NO_OPEN=1)    --wait
--detach (leave the server running in the background and return)
```

| Variable | What it does |
|---|---|
| `HOWBOOK_HOME` | Where books and flows are kept (default `~/.howbook`) |
| `HOWBOOK_PROVIDER` | Default provider |
| `HOWBOOK_CLAUDE_MODEL`, `HOWBOOK_CODEX_MODEL`, `HOWBOOK_COPILOT_MODEL`, `HOWBOOK_ANTHROPIC_MODEL`, `HOWBOOK_OPENAI_MODEL` | Model per provider |
| `HOWBOOK_CLAUDE_BIN`, `HOWBOOK_CODEX_BIN`, `HOWBOOK_COPILOT_BIN` | Path to the CLI if it is not on `PATH` |
| `HOWBOOK_VIEWER_URL` | Where share links open (default `https://evanl666.github.io/howbook/`); point it at your own copy of the viewer |
| `HOWBOOK_GH` | Path to the GitHub CLI used for share links (default `gh`) |

## How it works

Whatever you give it becomes the same thing: a book whose first chapter is one playable diagram with a short explanation. For an agent session, HowBook parses the log into numbered steps (what you asked, what the agent said, each tool call, each file written, each failure) and the model explains the run citing those steps; GitHub repos are shallow-cloned, links and PDFs are read as text. *Grow into a book* then plans the remaining chapters and writes them in parallel as typed blocks: prose, scenes, key ideas, code, quizzes. Every scene is checked (actors exist, steps connect, branches fork from real steps, code references point at real lines) and repaired once if it fails.

A change to one part sends the model only that part plus its neighbours, your notes on it and what you asked; the new blocks replace it and the old version goes into *History*. Your books, notes, questions and versions are plain JSON files in `~/.howbook`.

A scene is a small JSON format: actors, steps (`from`, `to`, `kind`, `label`, `narration`, optional payload and code refs), and branches that fork and rejoin. Mermaid and traces are converted into the same format, so everything plays, exports and shares the same way.

## Develop

```bash
npm install
npm run dev        # API on :4478 with reload, web app on Vite
npm test
npm run build      # web app, single-file viewer, CLI
```

MIT license. Icons from [Lucide](https://lucide.dev) (ISC).

---

<a id="中文"></a>

# HowBook（中文）

**AI 写完了，你看懂了吗？** 在 Claude Code、Codex 或 Copilot CLI 里干完活后输入 `/howbook`，一分钟后你会看到一张会动的图：agent 怎么规划、在哪儿做了取舍、哪些测试挂了、怎么修好的，一步一步播放，每个说法都链接到对应的会话步骤或代码行。想深入，就让它原地长成一本书，每一句都能追问、能改，最后成为你自己的知识库。

你的 agent 四分钟写完了一个限流器，测试全过。但令牌桶的突发上限到底怎么实现的，你讲得清吗？去问它，它回你九段话。HowBook 直接读会话记录，一个箭头一个箭头画出来。

**[看示例书 →](https://evanl666.github.io/howbook/)**：Claude Code / Codex / Copilot 会话、micrograd、nanoGPT、HTTPS、数据库索引……打开浏览器就能播放。

### 给 agent 加上 `/howbook`

```bash
# Claude Code
/plugin marketplace add evanl666/howbook
/plugin install howbook@howbook

# Codex
codex plugin marketplace add evanl666/howbook && codex plugin add howbook@howbook

# GitHub Copilot CLI
copilot plugin install evanl666/howbook:plugin

# 或者一次装好三个
npx howbook skill install
```

然后在 agent 里输入 `/howbook`（Codex 是 `$howbook`），或者 `/howbook 重试逻辑是怎么做的` 只看某一部分。agent 回你一个链接就继续干活，HowBook 在后台生成。

### 也可以单独用

```bash
npx howbook                                  # 打开应用：你的书库和最近的 agent 会话
npx howbook session latest                   # 讲解你最近一次 agent 会话
npx howbook "数据库索引为什么能让查询变快"
npx howbook github.com/sindresorhus/p-limit  # 也可以是链接、PDF、文件夹、笔记
```

用你已经登录的 Claude Code、Codex 或 GitHub Copilot CLI，或者 API key。所有内容都存在你自己的电脑上。

## 功能

**一个输入框，多种学法**（自动识别，不用选模式）
- **coding agent 会话**（Claude Code / Codex / Copilot CLI）：讲清 agent 做了什么、为什么，每一步链接到会话步骤（`#14`）或代码行。
- **一个问题**：先上网研究，再用图和带来源的讲解回答。
- **一个仓库**（GitHub 链接或本地文件夹）：讲清请求怎么流转、架构怎么搭，图里每一步对应真实代码行。
- **文章、链接、PDF、笔记**：变成带图、带来源的一课。
- **Mermaid 图或 HAR / OpenTelemetry trace**：直接播放，不需要 AI。

**先看图，想深入再长成书**
- 数据包在角色之间移动，旁白讲它带了什么、为什么；What if 分支从分叉处重播；按 `P` 进入预测模式。
- 一键 *Grow into a book*：在原地往下长出更多章节，带图、要点、真实代码和小测验。
- 单张图可导出 GIF 或单个 HTML 文件，方便分享。

**你的知识库，可以一直改**
- 选中任意一句或图里的一步点 *Ask* 追问；AI 知道你的笔记和之前问过的问题。
- 任意部分都能改：*Expand*、*Simpler*、*Add example*、*Add diagram*、*It's wrong*，或者直接说想怎么改。只改这一部分，其余一字不动。*Keep* 住的部分以后重写也不会动。也可以自己直接编辑。
- 每次改动都进 *History*，可以 *Undo*，撤销本身也能撤销。
- 高亮、页边笔记、"稍后再读"标记在改写后依然挂在原处；底下的文字变了，笔记会提示你。
- 任何一句都能变成复习卡片，按间隔重复回来考你。
- 自动保存，重启后都在；可以搜索所有书里的句子、笔记和问题。

**分享一本书**
- 书的菜单里点 *Share*，一个小窗口。章节、图和来源一定会带上；你的笔记和高亮、标签、提问、agent 会话片段默认都不带，勾上才带。本地文件路径和看起来像密钥的内容一律去掉。
- **HTML 文件**：整本书一个文件，章节、可播放的图、来源、深浅色都在，任何浏览器离线就能打开。
- **链接**：用你已登录的 `gh` 在你自己的 GitHub 上建一个 *secret gist*。链接打开 `evanl666.github.io/howbook` 上的只读阅读页，由读者的浏览器去取 gist；gist id 在 `#` 后面，不会发到任何服务器。secret gist 不会被列出或搜到，但拿到链接的人都能看。*Update* 把最新修改发到同一个链接，*Unpublish* 删除 gist，链接随即失效。
- **存一份自己的**：HowBook 用户把分享的文件拖进首页输入框（或粘贴链接），就得到一份可编辑的副本，可以继续问、改、记笔记、打标签。

## 安装

需要 Node 20+，以及一个模型（Claude Code CLI、Codex CLI、GitHub Copilot CLI、Anthropic API 或 OpenAI API，任选其一）。

```bash
npx howbook
```

打开 `http://localhost:4477`。Mermaid 和 trace 回放不需要任何模型。agent 会话从本机的 `~/.claude`、`~/.codex`、`~/.copilot` 读取，只会作为上下文发给你选的模型。

MIT 许可。
